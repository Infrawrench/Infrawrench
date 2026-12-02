// Runs a query. Free text goes to AI Search (hybrid: BM25 keyword plus
// vector, so `create_issue` matches exactly and "file a bug" matches by
// meaning); operators (`tool:`, `param:`, `site:`, ...) are exact filters
// in D1. AI Search's scores sit close together for anything vaguely
// related, so the query's words appearing literally in a server's name,
// title, address or description (from D1) weigh more than its score: a
// server named for the query comes first. When AI Search is unavailable or
// finds nothing, a plain D1 text match answers instead, so search never
// goes dark. FairRank then orders the matches (rank.ts).

import type { D1Database } from "@cloudflare/workers-types/index";
import type { Env } from "./env";
import { displayName, searchInstance } from "./index-sync";
import { hasFilters, type Query } from "./query";
import { newSince } from "./details";
import { isNew as isNewAt, order } from "./rank";

export const PAGE_SIZE = 10;
export const MAX_RESULTS = 100;
/** How much of a match's relevance is the query's words appearing literally (the rest is AI Search's score). */
export const LITERAL_WEIGHT = 0.6;

export interface MatchedTool {
  name: string;
  description: string | null;
  params: string[];
}

export interface Hit {
  id: string;
  url: string;
  host: string;
  owner: string;
  name: string;
  description: string | null;
  status: string;
  transport: string | null;
  authRequired: boolean;
  toolCount: number;
  firstSeenAt: number;
  quality: number;
  checkStatus: string | null;
  relevance: number;
  isNew: boolean;
  down: boolean;
  tools: MatchedTool[];
}

export interface Results {
  hits: Hit[];
  total: number;
  engine: "ai-search" | "d1" | "filters";
}

interface ServerRow {
  id: string;
  url: string;
  host: string;
  owner: string;
  name: string | null;
  title: string | null;
  description: string | null;
  status: string;
  transport: string | null;
  auth_required: number;
  tool_count: number;
  first_seen_at: number;
  quality: number;
  check_status: string | null;
}

const likeEscape = (v: string) => `%${v.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Ids of the servers that satisfy every operator, or null when there are none. */
async function filterCandidates(
  db: D1Database,
  q: Query,
  newCutoff: number,
): Promise<Set<string> | null> {
  if (!hasFilters(q) && q.exclude.length === 0) return null;
  const where: string[] = ["s.status NOT IN ('removed', 'unknown')"];
  const binds: unknown[] = [];
  for (const t of q.tools) {
    where.push(
      "EXISTS (SELECT 1 FROM tools t WHERE t.server_id = s.id AND t.name LIKE ? ESCAPE '\\')",
    );
    binds.push(likeEscape(t));
  }
  for (const p of q.params) {
    where.push(
      "EXISTS (SELECT 1 FROM params p WHERE p.server_id = s.id AND (p.name LIKE ? ESCAPE '\\' OR p.path LIKE ? ESCAPE '\\'))",
    );
    binds.push(likeEscape(p), likeEscape(p));
  }
  if (q.sites.length) {
    where.push(
      `(${q.sites.map(() => "(s.host = ? OR s.host LIKE ? ESCAPE '\\' OR s.owner = ?)").join(" OR ")})`,
    );
    for (const site of q.sites)
      binds.push(site, `%.${site.replace(/[\\%_]/g, (c) => `\\${c}`)}`, site);
  }
  if (q.transport) {
    where.push("s.transport = ?");
    binds.push(q.transport);
  }
  if (q.auth !== null) {
    where.push("s.auth_required = ?");
    binds.push(q.auth ? 1 : 0);
  }
  if (q.isNew) {
    where.push("s.first_seen_at > ?");
    binds.push(newCutoff);
  }
  if (q.isUp)
    where.push("s.status != 'unreachable' AND coalesce(s.check_status, 'up') IN ('up', 'auth')");
  for (const word of q.exclude) {
    where.push("s.search_text NOT LIKE ? ESCAPE '\\'");
    binds.push(likeEscape(word));
  }
  const { results } = await db
    .prepare(`SELECT s.id FROM servers s WHERE ${where.join(" AND ")} LIMIT 1000`)
    .bind(...binds)
    .all<{ id: string }>();
  return new Set(results.map((r) => r.id));
}

interface Scored {
  relevance: number;
  tools: Set<string>;
}

async function aiSearch(
  env: Env,
  q: Query,
  candidates: Set<string> | null,
): Promise<Map<string, Scored> | null> {
  if (!env.AI_SEARCH || !q.text) return null;
  try {
    const instance = await searchInstance(env.AI_SEARCH);
    // A short candidate list goes to AI Search as a filter; a long one is
    // applied afterwards.
    const filters =
      candidates && candidates.size > 0 && candidates.size <= 20
        ? { server: { $in: [...candidates] } }
        : undefined;
    const response = await instance.search({
      query: q.text,
      ai_search_options: {
        retrieval: {
          retrieval_type: "hybrid",
          max_num_results: 50,
          match_threshold: 0.2,
          ...(filters ? { filters } : {}),
        },
      },
    });
    const scored = new Map<string, Scored>();
    for (const chunk of response.chunks) {
      const meta = chunk.item.metadata ?? {};
      const server = typeof meta.server === "string" ? meta.server : null;
      if (!server) continue;
      const entry = scored.get(server) ?? { relevance: 0, tools: new Set<string>() };
      entry.relevance = Math.max(entry.relevance, chunk.score);
      if (meta.kind === "tool" && typeof meta.tool === "string" && meta.tool)
        entry.tools.add(meta.tool);
      scored.set(server, entry);
    }
    return scored;
  } catch (error) {
    console.log(
      JSON.stringify({ aiSearchError: error instanceof Error ? error.message : String(error) }),
    );
    return null;
  }
}

/** The fallback: every word must appear somewhere in what the server says. */
async function d1Search(db: D1Database, q: Query): Promise<Map<string, Scored>> {
  const words = q.terms.filter((t) => t.length > 1).slice(0, 8);
  if (words.length === 0) return new Map();
  const { results } = await db
    .prepare(
      `SELECT id, lower(coalesce(title, '') || ' ' || coalesce(name, '') || ' ' || coalesce(description, '') || ' ' || host) AS head
       FROM servers WHERE status NOT IN ('removed', 'unknown') AND ${words
         .map(() => "search_text LIKE ? ESCAPE '\\'")
         .join(" AND ")} LIMIT ?`,
    )
    .bind(...words.map(likeEscape), MAX_RESULTS)
    .all<{ id: string; head: string }>();
  const scored = new Map<string, Scored>();
  for (const r of results) {
    // Matching in the name or description counts for more than in a tool.
    const inHead = words.filter((w) => r.head.includes(w)).length / words.length;
    scored.set(r.id, { relevance: 0.5 + 0.5 * inHead, tools: new Set() });
  }
  return scored;
}

/**
 * How literally the query's words appear in each server, 0..1: a word in the
 * name, title, address or description counts whole, one only in its tools or
 * parameters counts half. Servers with none of the words are left out.
 */
async function literalScores(db: D1Database, q: Query): Promise<Map<string, number>> {
  const words = [...new Set(q.terms.filter((t) => t.length > 1))].slice(0, 8);
  if (words.length === 0) return new Map();
  const { results } = await db
    .prepare(
      `SELECT id, lower(coalesce(title, '') || ' ' || coalesce(name, '') || ' ' || coalesce(description, '') || ' ' || url) AS head,
         lower(search_text) AS body
       FROM servers WHERE status NOT IN ('removed', 'unknown') AND (${words
         .map(() => "search_text LIKE ? ESCAPE '\\' OR url LIKE ? ESCAPE '\\'")
         .join(" OR ")}) LIMIT 500`,
    )
    .bind(...words.flatMap((w) => [likeEscape(w), likeEscape(w)]))
    .all<{ id: string; head: string; body: string }>();
  const scores = new Map<string, number>();
  for (const r of results) {
    const sum = words.reduce(
      (total, w) => total + (r.head.includes(w) ? 1 : r.body.includes(w) ? 0.5 : 0),
      0,
    );
    if (sum > 0) scores.set(r.id, sum / words.length);
  }
  return scores;
}

/** AI Search's scores (scaled to the best) blended with the literal ones. */
function blend(fromAi: Map<string, Scored>, literal: Map<string, number>): Map<string, Scored> {
  const maxAi = Math.max(0.0001, ...[...fromAi.values()].map((s) => s.relevance));
  const out = new Map<string, Scored>();
  for (const id of new Set([...fromAi.keys(), ...literal.keys()])) {
    const ai = (fromAi.get(id)?.relevance ?? 0) / maxAi;
    out.set(id, {
      relevance: (1 - LITERAL_WEIGHT) * ai + LITERAL_WEIGHT * (literal.get(id) ?? 0),
      tools: fromAi.get(id)?.tools ?? new Set(),
    });
  }
  return out;
}

async function loadServers(db: D1Database, ids: string[]): Promise<ServerRow[]> {
  const rows: ServerRow[] = [];
  for (let i = 0; i < ids.length; i += 90) {
    const slice = ids.slice(i, i + 90);
    const { results } = await db
      .prepare(
        `SELECT id, url, host, owner, name, title, description, status, transport, auth_required,
           tool_count, first_seen_at, quality, check_status
         FROM servers WHERE id IN (${slice.map(() => "?").join(",")})
           AND status NOT IN ('removed', 'unknown')`,
      )
      .bind(...slice)
      .all<ServerRow>();
    rows.push(...results);
  }
  return rows;
}

/** Up to three tools per hit that explain why it matched. */
async function matchedTools(
  db: D1Database,
  hit: Hit,
  q: Query,
  fromIndex: Set<string>,
): Promise<MatchedTool[]> {
  const conditions: string[] = [];
  const binds: unknown[] = [hit.id];
  for (const t of q.tools) {
    conditions.push("t.name LIKE ? ESCAPE '\\'");
    binds.push(likeEscape(t));
  }
  for (const p of q.params) {
    conditions.push(
      "EXISTS (SELECT 1 FROM params p WHERE p.server_id = t.server_id AND p.tool = t.name AND (p.name LIKE ? ESCAPE '\\' OR p.path LIKE ? ESCAPE '\\'))",
    );
    binds.push(likeEscape(p), likeEscape(p));
  }
  const named = [...fromIndex].slice(0, 10);
  if (named.length) {
    conditions.push(`t.name IN (${named.map(() => "?").join(",")})`);
    binds.push(...named);
  }
  for (const term of q.terms.slice(0, 4)) {
    conditions.push("(t.name LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\')");
    binds.push(likeEscape(term), likeEscape(term));
  }
  if (conditions.length === 0) return [];
  const { results: tools } = await db
    .prepare(
      `SELECT t.name, t.description FROM tools t WHERE t.server_id = ? AND (${conditions.join(" OR ")})
       ORDER BY t.position LIMIT 3`,
    )
    .bind(...binds)
    .all<{ name: string; description: string | null }>();
  const out: MatchedTool[] = [];
  for (const tool of tools) {
    const { results: params } = await db
      .prepare(
        "SELECT path FROM params WHERE server_id = ? AND tool = ? ORDER BY position LIMIT 12",
      )
      .bind(hit.id, tool.name)
      .all<{ path: string }>();
    out.push({ name: tool.name, description: tool.description, params: params.map((p) => p.path) });
  }
  return out;
}

export async function search(
  env: Env,
  q: Query,
  options: { page?: number; pageSize?: number; now?: number } = {},
): Promise<Results> {
  const now = options.now ?? Date.now();
  const pageSize = options.pageSize ?? PAGE_SIZE;
  const page = Math.max(0, Math.min(options.page ?? 0, Math.ceil(MAX_RESULTS / pageSize) - 1));
  const cutoff = await newSince(env.DB, now);
  const candidates = await filterCandidates(env.DB, q, cutoff);

  let scored: Map<string, Scored>;
  let engine: Results["engine"];
  if (q.text) {
    const [fromAi, literal] = await Promise.all([
      aiSearch(env, q, candidates),
      literalScores(env.DB, q),
    ]);
    if (fromAi && fromAi.size > 0) {
      scored = blend(fromAi, literal);
      engine = "ai-search";
    } else {
      scored = await d1Search(env.DB, q);
      engine = "d1";
    }
  } else {
    scored = new Map(
      [...(candidates ?? [])].map((id) => [id, { relevance: 1, tools: new Set<string>() }]),
    );
    engine = "filters";
  }
  if (candidates) for (const id of [...scored.keys()]) if (!candidates.has(id)) scored.delete(id);

  const rows = await loadServers(env.DB, [...scored.keys()]);
  const maxRelevance = Math.max(0.0001, ...[...scored.values()].map((s) => s.relevance));
  const hits: Hit[] = rows.map((row) => ({
    id: row.id,
    url: row.url,
    host: row.host,
    owner: row.owner,
    name: displayName(row),
    description: row.description,
    status: row.status,
    transport: row.transport,
    authRequired: row.auth_required === 1,
    toolCount: row.tool_count,
    firstSeenAt: row.first_seen_at,
    quality: row.quality,
    checkStatus: row.check_status,
    relevance: (scored.get(row.id)?.relevance ?? 0) / maxRelevance,
    isNew: isNewAt(row.first_seen_at, cutoff),
    down:
      row.status === "unreachable" || row.check_status === "down" || row.check_status === "gone",
    tools: [],
  }));
  const ordered = order(hits, pageSize).slice(0, MAX_RESULTS);
  const pageHits = ordered.slice(page * pageSize, page * pageSize + pageSize);
  for (const hit of pageHits) {
    hit.tools = await matchedTools(env.DB, hit, q, scored.get(hit.id)?.tools ?? new Set());
  }
  return { hits: pageHits, total: ordered.length, engine };
}

/** I'm Feeling Lucky: the first result, if any. */
export async function lucky(env: Env, q: Query): Promise<Hit | null> {
  const { hits } = await search(env, q, { pageSize: 1 });
  return hits[0] ?? null;
}

/**
 * The newest servers, for the home page's What's New box: one per owner, so
 * a host that adds dozens of servers at once does not fill it.
 */
export async function newest(db: D1Database, limit = 6) {
  const { results } = await db
    .prepare(
      `SELECT id, host, owner, name, title, first_seen_at FROM servers
       WHERE status NOT IN ('removed', 'unknown') ORDER BY first_seen_at DESC LIMIT ?`,
    )
    .bind(limit * 50)
    .all<{
      id: string;
      host: string;
      owner: string;
      name: string | null;
      title: string | null;
      first_seen_at: number;
    }>();
  const owners = new Set<string>();
  const picked = [];
  for (const r of results) {
    if (owners.has(r.owner)) continue;
    owners.add(r.owner);
    picked.push({ id: r.id, name: displayName(r), host: r.host, firstSeenAt: r.first_seen_at });
    if (picked.length === limit) break;
  }
  return picked;
}
