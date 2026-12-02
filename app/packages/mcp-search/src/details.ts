// Everything known about one server, for its page and the MCP tool that
// describes it.

import type { D1Database } from "@cloudflare/workers-types/index";
import { displayName } from "./index-sync";
import { serverId } from "./ingest";
import { newCutoff } from "./rank";

export interface ServerDetails {
  id: string;
  url: string;
  host: string;
  owner: string;
  name: string;
  serverName: string | null;
  description: string | null;
  version: string | null;
  instructions: string | null;
  links: { label: string; url: string }[];
  status: string;
  transport: string | null;
  protocolVersion: string | null;
  authRequired: boolean;
  truncated: boolean;
  firstSeenAt: number;
  probedAt: number | null;
  checkedAt: number | null;
  checkStatus: string | null;
  latencyMs: number | null;
  uptime: number | null;
  quality: number;
  authority: number;
  tools: {
    name: string;
    title: string | null;
    description: string | null;
    readOnly: boolean | null;
    destructive: boolean | null;
    params: { path: string; type: string | null; required: boolean; description: string | null }[];
  }[];
  prompts: { name: string; description: string | null }[];
  resources: { uri: string; name: string | null; description: string | null; template: boolean }[];
}

interface Row {
  id: string;
  url: string;
  host: string;
  owner: string;
  name: string | null;
  title: string | null;
  description: string | null;
  version: string | null;
  instructions: string | null;
  website_url: string | null;
  documentation_url: string | null;
  privacy_policy_url: string | null;
  terms_of_service_url: string | null;
  support_url: string | null;
  status: string;
  transport: string | null;
  protocol_version: string | null;
  auth_required: number;
  truncated: number;
  first_seen_at: number;
  probed_at: number | null;
  checked_at: number | null;
  check_status: string | null;
  latency_ms: number | null;
  uptime: number | null;
  quality: number;
  authority: number;
}

/** By id, or by the endpoint URL itself. */
export async function getServer(db: D1Database, idOrUrl: string): Promise<ServerDetails | null> {
  const id = /^[0-9a-f]{16}$/.test(idOrUrl) ? idOrUrl : await serverId(idOrUrl.trim());
  const row = await db
    .prepare("SELECT * FROM servers WHERE id = ? AND status NOT IN ('removed', 'unknown')")
    .bind(id)
    .first<Row>();
  if (!row) return null;
  const [tools, params, prompts, resources] = await Promise.all([
    db
      .prepare(
        "SELECT name, title, description, read_only, destructive FROM tools WHERE server_id = ? ORDER BY position",
      )
      .bind(id)
      .all<{
        name: string;
        title: string | null;
        description: string | null;
        read_only: number | null;
        destructive: number | null;
      }>(),
    db
      .prepare(
        "SELECT tool, path, type, required, description FROM params WHERE server_id = ? ORDER BY tool, position",
      )
      .bind(id)
      .all<{
        tool: string;
        path: string;
        type: string | null;
        required: number;
        description: string | null;
      }>(),
    db
      .prepare("SELECT name, description FROM prompts WHERE server_id = ? ORDER BY name")
      .bind(id)
      .all<{ name: string; description: string | null }>(),
    db
      .prepare(
        "SELECT uri, name, description, template FROM resources WHERE server_id = ? ORDER BY template, uri LIMIT 200",
      )
      .bind(id)
      .all<{ uri: string; name: string | null; description: string | null; template: number }>(),
  ]);
  const byTool = new Map<string, ServerDetails["tools"][number]["params"]>();
  for (const p of params.results) {
    const list = byTool.get(p.tool) ?? [];
    list.push({
      path: p.path,
      type: p.type,
      required: p.required === 1,
      description: p.description,
    });
    byTool.set(p.tool, list);
  }
  const links: { label: string; url: string }[] = [];
  for (const [label, url] of [
    ["Website", row.website_url],
    ["Documentation", row.documentation_url],
    ["Support", row.support_url],
    ["Privacy policy", row.privacy_policy_url],
    ["Terms of service", row.terms_of_service_url],
  ] as const) {
    if (url) links.push({ label, url });
  }
  const flag = (v: number | null) => (v === null ? null : v === 1);
  return {
    id: row.id,
    url: row.url,
    host: row.host,
    owner: row.owner,
    name: displayName(row),
    serverName: row.name,
    description: row.description,
    version: row.version,
    instructions: row.instructions,
    links,
    status: row.status,
    transport: row.transport,
    protocolVersion: row.protocol_version,
    authRequired: row.auth_required === 1,
    truncated: row.truncated === 1,
    firstSeenAt: row.first_seen_at,
    probedAt: row.probed_at,
    checkedAt: row.checked_at,
    checkStatus: row.check_status,
    latencyMs: row.latency_ms,
    uptime: row.uptime,
    quality: row.quality,
    authority: row.authority,
    tools: tools.results.map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      readOnly: flag(t.read_only),
      destructive: flag(t.destructive),
      params: byTool.get(t.name) ?? [],
    })),
    prompts: prompts.results,
    resources: resources.results.map((r) => ({ ...r, template: r.template === 1 })),
  };
}

const catalogueStarts = new WeakMap<D1Database, { value: number; readAt: number }>();

/** The cutoff for "new" (`newCutoff`), reading the catalogue's start at most every ten minutes. */
export async function newSince(db: D1Database, now: number): Promise<number> {
  const cached = catalogueStarts.get(db);
  let start = cached && now - cached.readAt < 10 * 60_000 ? cached.value : null;
  if (start === null) {
    const row = await db
      .prepare("SELECT MIN(first_seen_at) AS start FROM servers")
      .first<{ start: number | null }>();
    start = row?.start ?? now;
    catalogueStarts.set(db, { value: start, readAt: now });
  }
  return newCutoff(now, start);
}

export async function counts(db: D1Database) {
  const row = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM servers WHERE status NOT IN ('removed', 'unknown')) AS servers,
         (SELECT COUNT(*) FROM tools t JOIN servers s ON s.id = t.server_id
            WHERE s.status NOT IN ('removed', 'unknown')) AS tools`,
    )
    .first<{ servers: number; tools: number }>();
  return { servers: row?.servers ?? 0, tools: row?.tools ?? 0 };
}

/** A name for `claude mcp add`: lower-case letters, digits and dashes. */
export function slug(name: string, host: string): string {
  const base = (name || host)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return (base || "mcp-server").slice(0, 40);
}
