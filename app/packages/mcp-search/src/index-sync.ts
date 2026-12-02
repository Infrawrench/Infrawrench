// Keeps the AI Search instance in step with D1. Each server is one document
// (`servers/<id>.md`: what it is and every tool it has) and each tool is
// another (`tools/<id>/<tool hash>.md`: its description and parameters), so
// a query can match a whole server or a single tool. Documents are only
// uploaded when their text or metadata changed (by hash), so a refresh that
// finds nothing new costs nothing, and a server too big for one tick
// finishes over the next ones.

import type {
  AiSearchInstance,
  AiSearchNamespace,
  D1Database,
} from "@cloudflare/workers-types/index";
import { SEARCH_INSTANCE, type Env } from "./env";

/** AI Search allows five custom metadata fields per instance; four are used. */
export const METADATA_FIELDS = [
  { field_name: "kind", data_type: "text" },
  { field_name: "server", data_type: "text" },
  { field_name: "tool", data_type: "text" },
  { field_name: "owner", data_type: "text" },
] as const;

export interface DocMetadata {
  kind: "server" | "tool";
  server: string;
  tool: string;
  owner: string;
}

export interface Doc {
  key: string;
  text: string;
  metadata: DocMetadata;
}

/** Uploads per tick, across servers; the rest wait for the next minute. */
export const UPLOADS_PER_TICK = 120;
const MAX_DOC_CHARS = 60_000;

interface ServerRow {
  id: string;
  url: string;
  host: string;
  owner: string;
  name: string | null;
  title: string | null;
  description: string | null;
  instructions: string | null;
  status: string;
  transport: string | null;
  auth_required: number;
}
interface ToolRow {
  name: string;
  title: string | null;
  description: string | null;
}
interface ParamRow {
  tool: string;
  path: string;
  type: string | null;
  required: number;
  description: string | null;
}

async function shortHash(text: string, bytes = 6): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest).slice(0, bytes)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export const displayName = (s: { title: string | null; name: string | null; host: string }) =>
  s.title ?? s.name ?? s.host;

function line(text: string | null | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

/** The documents a server should have in the index right now. */
/** The distinct words inside hosts and names, split at dots, slashes, dashes and the like. */
export function nameWords(names: readonly string[]): string {
  const words = names
    .flatMap((n) => n.toLowerCase().split(/[^a-z0-9]+/))
    .filter((w) => w.length > 1 && !["www", "mcp", "api", "com", "io", "ai", "app"].includes(w));
  return [...new Set(words)].join(" ");
}

export async function buildDocs(db: D1Database, serverId: string): Promise<Doc[] | null> {
  const server = await db
    .prepare("SELECT * FROM servers WHERE id = ?")
    .bind(serverId)
    .first<ServerRow>();
  if (!server || server.status === "removed") return null;
  const [{ results: tools }, { results: params }, { results: prompts }] = await Promise.all([
    db
      .prepare("SELECT name, title, description FROM tools WHERE server_id = ? ORDER BY position")
      .bind(serverId)
      .all<ToolRow>(),
    db
      .prepare(
        "SELECT tool, path, type, required, description FROM params WHERE server_id = ? ORDER BY tool, position",
      )
      .bind(serverId)
      .all<ParamRow>(),
    db
      .prepare("SELECT name, description FROM prompts WHERE server_id = ? ORDER BY name")
      .bind(serverId)
      .all<{ name: string; description: string | null }>(),
  ]);
  const byTool = new Map<string, ParamRow[]>();
  for (const p of params) {
    const list = byTool.get(p.tool) ?? [];
    list.push(p);
    byTool.set(p.tool, list);
  }
  const name = displayName(server);
  const base = { server: server.id, owner: server.owner };

  const names = nameWords([server.host, server.name ?? "", server.title ?? ""]);
  const serverText = [
    `# ${name}`,
    `MCP server at ${server.url} (${server.host}).`,
    server.name && server.name !== name ? `Also known as ${server.name}.` : "",
    // Addresses and reverse-DNS names are one token to the keyword index, so
    // their parts are spelled out: "app.infrawrench.com" also matches "infrawrench".
    names ? `Names: ${names}.` : "",
    line(server.description),
    line(server.instructions).slice(0, 2000),
    tools.length ? "## Tools" : "",
    ...tools.map((t) => {
      const ps = (byTool.get(t.name) ?? []).map((p) => p.path).join(", ");
      return `- ${t.name}${t.title ? ` (${line(t.title)})` : ""}: ${line(t.description).slice(0, 300)}${ps ? ` Parameters: ${ps}.` : ""}`;
    }),
    prompts.length ? "## Prompts" : "",
    ...prompts.map((p) => `- ${p.name}: ${line(p.description).slice(0, 200)}`),
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, MAX_DOC_CHARS);

  const docs: Doc[] = [
    {
      key: `servers/${server.id}.md`,
      text: serverText,
      metadata: { ...base, kind: "server", tool: "" },
    },
  ];
  for (const t of tools) {
    const ps = byTool.get(t.name) ?? [];
    const text = [
      `# ${t.name}${t.title ? `: ${line(t.title)}` : ""}`,
      `A tool of the MCP server ${name} (${server.host}).`,
      line(t.description),
      ps.length ? "## Parameters" : "This tool takes no parameters.",
      ...ps.map(
        (p) =>
          `- ${p.path}${p.type ? ` (${p.type}${p.required ? ", required" : ""})` : p.required ? " (required)" : ""}: ${line(p.description).slice(0, 300)}`,
      ),
    ]
      .filter(Boolean)
      .join("\n")
      .slice(0, MAX_DOC_CHARS);
    docs.push({
      key: `tools/${server.id}/${await shortHash(t.name)}.md`,
      text,
      metadata: { ...base, kind: "tool", tool: t.name },
    });
  }
  return docs;
}

/** Gets the instance, creating it (built-in storage, hybrid search) on first use. */
export async function searchInstance(ns: AiSearchNamespace): Promise<AiSearchInstance> {
  const instance = ns.get(SEARCH_INSTANCE);
  try {
    await instance.info();
    return instance;
  } catch {
    return await ns.create({
      id: SEARCH_INSTANCE,
      // Keyword (BM25) and vector: exact tool and parameter names match by
      // keyword, descriptions by meaning.
      index_method: { vector: true, keyword: true },
      fusion_method: "rrf",
      indexing_options: { keyword_tokenizer: "porter" },
      retrieval_options: { keyword_match_mode: "or" },
      custom_metadata: METADATA_FIELDS.map((f) => ({ ...f })),
      max_num_results: 50,
    });
  }
}

/**
 * Writes the documents of up to `budget` changed items, oldest dirty server
 * first, and deletes documents that no longer exist. Returns uploads made.
 */
export async function syncIndex(env: Env, budget = UPLOADS_PER_TICK): Promise<number> {
  if (!env.AI_SEARCH) return 0;
  const { results: dirty } = await env.DB.prepare(
    "SELECT id, index_dirty FROM servers WHERE index_dirty > 0 ORDER BY refreshed_at LIMIT 25",
  ).all<{ id: string; index_dirty: number }>();
  if (dirty.length === 0) return 0;
  const instance = await searchInstance(env.AI_SEARCH);
  let used = 0;
  for (const { id, index_dirty: generation } of dirty) {
    if (used >= budget) break;
    const docs = (await buildDocs(env.DB, id)) ?? [];
    const { results: existing } = await env.DB.prepare(
      "SELECT key, item_id, hash FROM index_items WHERE server_id = ?",
    )
      .bind(id)
      .all<{ key: string; item_id: string | null; hash: string }>();
    const known = new Map(existing.map((e) => [e.key, e]));
    const wanted = new Set(docs.map((d) => d.key));
    let finished = true;
    for (const doc of docs) {
      const hash = await shortHash(`${doc.text}\n${JSON.stringify(doc.metadata)}`, 12);
      if (known.get(doc.key)?.hash === hash) continue;
      if (used >= budget) {
        finished = false;
        break;
      }
      const item = await instance.items.upload(doc.key, doc.text, {
        metadata: { ...doc.metadata },
      });
      used++;
      await env.DB.prepare(
        `INSERT INTO index_items (key, server_id, item_id, hash) VALUES (?, ?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET item_id = excluded.item_id, hash = excluded.hash`,
      )
        .bind(doc.key, id, item.id ?? null, hash)
        .run();
    }
    for (const old of existing) {
      if (wanted.has(old.key)) continue;
      if (old.item_id) {
        try {
          await instance.items.delete(old.item_id);
        } catch {
          // Already gone is as good as deleted.
        }
      }
      await env.DB.prepare("DELETE FROM index_items WHERE key = ?").bind(old.key).run();
    }
    if (finished) {
      // Only if nothing changed it meanwhile: every write bumps the counter.
      await env.DB.prepare("UPDATE servers SET index_dirty = 0 WHERE id = ? AND index_dirty = ?")
        .bind(id, generation)
        .run();
    }
  }
  return used;
}
