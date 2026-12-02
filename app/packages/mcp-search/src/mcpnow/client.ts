// Reads from MCPNow (https://mcpnow.app). Its documented limits shape every
// call here:
//
// - /events keeps 30 days and pages at most 500; older history is only
//   reachable through /servers (first-seen order, at most 1000 a page) and
//   /server?url= (the latest state of one URL).
// - Submissions: 120 requests a minute per IP, 100 URLs a request, and the
//   same URL is taken once per 600 s.
// - Index registration: 10 requests a minute per IP.
//
// MCPNow documents no read limit, so reads stay well under the submission
// limit anyway: the scheduler makes a bounded number per minute.

import {
  decodeEvent,
  decodeProbe,
  decodeServerListEntry,
  isRecord,
  type McpNowEvent,
  type ProbeResult,
  type ServerListEntry,
} from "./types";

export const USER_AGENT = "infrawrench-mcp-search/0.1 (+https://mcp-search.infrawrench.com/about)";
export const EVENTS_PAGE = 500;
export const SERVERS_PAGE = 1000;
export const SUBMIT_BATCH = 100;
export const RESUBMIT_AFTER_MS = 600 * 1000;
/** MCPNow keeps events for 30 days; a cursor older than this has gaps. */
export const EVENT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export class McpNowError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface McpNowClient {
  events(
    after: number,
    limit?: number,
  ): Promise<{ events: McpNowEvent[]; nextAfter: number; hasMore: boolean }>;
  servers(
    after: string | null,
  ): Promise<{ servers: ServerListEntry[]; nextAfter: string | null; hasMore: boolean }>;
  server(url: string): Promise<{
    status: string | null;
    firstSeenAt: number | null;
    probe: ProbeResult | null;
  } | null>;
  submit(urls: string[]): Promise<void>;
  indexStatus(domain: string, key: string): Promise<{ active: boolean; detail: string }>;
  register(domain: string, key: string): Promise<{ ok: boolean; detail: string }>;
}

export function mcpnowClient(origin: string, fetcher: typeof fetch = fetch): McpNowClient {
  async function get(path: string, timeoutMs = 15_000): Promise<unknown> {
    const res = await fetcher(`${origin}${path}`, {
      headers: { accept: "application/json", "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) throw new McpNowError(`${path.split("?")[0]} answered ${res.status}`, res.status);
    try {
      return JSON.parse(text);
    } catch {
      throw new McpNowError(
        `${path.split("?")[0]} answered something that is not JSON`,
        res.status,
      );
    }
  }

  return {
    async events(after, limit = EVENTS_PAGE) {
      const body = await get(`/events?after=${after}&limit=${limit}`, 30_000);
      if (!isRecord(body) || !Array.isArray(body.events)) throw new McpNowError("bad /events", 200);
      const events = body.events.map(decodeEvent).filter((e): e is McpNowEvent => e !== null);
      const nextAfter = typeof body.next_after === "number" ? body.next_after : after;
      return { events, nextAfter, hasMore: body.has_more === true && nextAfter > after };
    },

    async servers(after) {
      const query = new URLSearchParams({ limit: String(SERVERS_PAGE), include: "all" });
      if (after) query.set("after", after);
      const body = await get(`/servers?${query}`, 30_000);
      if (!isRecord(body) || !Array.isArray(body.servers))
        throw new McpNowError("bad /servers", 200);
      const servers = body.servers
        .map(decodeServerListEntry)
        .filter((s): s is ServerListEntry => s !== null);
      const next =
        typeof body.next_after === "string" || typeof body.next_after === "number"
          ? String(body.next_after)
          : null;
      return { servers, nextAfter: next, hasMore: body.has_more === true && next !== null };
    },

    async server(url) {
      try {
        const body = await get(`/server?url=${encodeURIComponent(url)}`);
        if (!isRecord(body)) return null;
        return {
          status: typeof body.last_status === "string" ? body.last_status : null,
          firstSeenAt:
            typeof body.first_seen_at === "string" ? Date.parse(body.first_seen_at) || null : null,
          probe: decodeProbe(body.info),
        };
      } catch (error) {
        if (error instanceof McpNowError && error.status === 404) return null;
        throw error;
      }
    },

    async submit(urls) {
      if (urls.length === 0) return;
      const res = await fetcher(`${origin}/index`, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": USER_AGENT },
        body: JSON.stringify({ urls: urls.slice(0, SUBMIT_BATCH) }),
        signal: AbortSignal.timeout(15_000),
      });
      await res.body?.cancel();
      // 422 means every URL was refused (no longer public, say); nothing to retry.
      if (!res.ok && res.status !== 422)
        throw new McpNowError(`/index answered ${res.status}`, res.status);
    },

    async indexStatus(domain, key) {
      const query = new URLSearchParams({ domain, key });
      try {
        const body = await get(`/index_status?${query}`);
        // `{index: {status: "active" | "suspended" | ..., last_error, ...}}`
        const index = isRecord(body) && isRecord(body.index) ? body.index : {};
        const status = typeof index.status === "string" ? index.status : "unknown";
        return { active: status === "active", detail: JSON.stringify(index).slice(0, 500) };
      } catch (error) {
        return { active: false, detail: error instanceof Error ? error.message : "failed" };
      }
    },

    async register(domain, key) {
      const query = new URLSearchParams({ domain, key });
      const res = await fetcher(`${origin}/register_index?${query}`, {
        headers: { accept: "application/json", "user-agent": USER_AGENT },
        signal: AbortSignal.timeout(30_000),
      });
      const text = (await res.text()).slice(0, 500);
      return { ok: res.ok, detail: text };
    },
  };
}
