// Our own periodic check of every server: is it answering as an MCP server
// right now, and how fast. MCPNow re-probes known servers daily and only
// says something when a probe changes what it knows, so between its probes
// this is what tells a working server from one that went quiet, and it is
// FairRank's uptime signal.
//
// It is one `initialize` request and nothing else (no tool calls, ever),
// with a session DELETE if the server opened one. It never follows a
// redirect, only talks https to a public name, reads at most 64 KiB and
// gives up after 10 seconds.

import { USER_AGENT } from "./mcpnow/client";

export type CheckStatus = "up" | "auth" | "down" | "gone";

export interface CheckResult {
  status: CheckStatus;
  latencyMs: number | null;
  detail: string;
}

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 64 * 1024;
export const PROTOCOL_VERSION = "2025-11-25";

/** Refuses anything that is not https to a public DNS name. */
export function checkable(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (!host.includes(".") || host.startsWith("[") || /^[\d.]+$/.test(host)) return null;
  if (/(^|\.)(localhost|local|internal|intranet|lan|home\.arpa|invalid|test|example)$/.test(host)) {
    return null;
  }
  if (url.port && url.port !== "443") return null;
  return url;
}

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (text.length < MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      text += decoder.decode(value, { stream: true });
      // An SSE stream stays open; its first complete event is all we need.
      if (text.includes("data:") && /\r?\n\r?\n/.test(text)) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return text.slice(0, MAX_BYTES);
}

/** Whether a body is a JSON-RPC answer (plain JSON or inside an SSE `data:`). */
export function looksLikeJsonRpc(body: string): boolean {
  const candidates = [
    body,
    ...body
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5)),
  ];
  for (const c of candidates) {
    try {
      const parsed: unknown = JSON.parse(c.trim());
      const items = Array.isArray(parsed) ? parsed : [parsed];
      if (
        items.some(
          (i) =>
            typeof i === "object" && i !== null && (i as { jsonrpc?: unknown }).jsonrpc === "2.0",
        )
      ) {
        return true;
      }
    } catch {
      // not this one
    }
  }
  return false;
}

export async function checkServer(
  raw: string,
  fetcher: typeof fetch = fetch,
): Promise<CheckResult> {
  const url = checkable(raw);
  if (!url) return { status: "gone", latencyMs: null, detail: "not a public https URL" };
  const started = Date.now();
  let res: Response;
  try {
    res = await fetcher(url.toString(), {
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": PROTOCOL_VERSION,
        "user-agent": USER_AGENT,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "infrawrench-mcp-search", version: "0.1.0" },
        },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut =
      error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return {
      status: "down",
      latencyMs: null,
      detail: timedOut ? "timed out" : "connection failed",
    };
  }
  const latencyMs = Date.now() - started;
  const body = await readCapped(res);
  const session = res.headers.get("mcp-session-id");
  if (session && session.length < 200) {
    // Politeness: close what we opened. Its answer does not matter.
    void fetcher(url.toString(), {
      method: "DELETE",
      redirect: "manual",
      headers: { "mcp-session-id": session, "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(5000),
    })
      .then((r) => r.body?.cancel())
      .catch(() => {});
  }
  if (res.status === 401 || res.status === 403) {
    return { status: "auth", latencyMs, detail: `HTTP ${res.status}` };
  }
  if (res.status === 404 || res.status === 410) {
    return { status: "gone", latencyMs, detail: `HTTP ${res.status}` };
  }
  if (res.status >= 300 && res.status < 400) {
    return { status: "down", latencyMs, detail: `redirects (HTTP ${res.status})` };
  }
  if (res.status >= 500 || res.status === 429) {
    return { status: "down", latencyMs, detail: `HTTP ${res.status}` };
  }
  // A JSON-RPC answer, even an error ("no session", "unsupported version"),
  // means an MCP server is there and talking.
  if (looksLikeJsonRpc(body)) return { status: "up", latencyMs, detail: `HTTP ${res.status}` };
  // An old HTTP+SSE server refuses POST to its SSE URL; it is still there.
  if (res.status === 405 || res.status === 406 || res.status === 400) {
    return { status: "up", latencyMs, detail: `HTTP ${res.status}` };
  }
  return { status: "down", latencyMs, detail: `HTTP ${res.status}, not an MCP answer` };
}
