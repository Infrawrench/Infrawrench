// Turns what MCPNow says about a server into rows: the server, its tools,
// their parameters, its prompts and resources, and the other owners it
// names. Every write marks the server for re-indexing in AI Search.

import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types/index";
import { LIMITS, type ProbeResult } from "./mcpnow/types";
import { hostOf, ownerOf } from "./owner";
import { extractParams } from "./params";

export async function serverId(url: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url));
  return [...new Uint8Array(digest).slice(0, 8)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** D1 takes a batch atomically; keep each one a reasonable size. */
export async function runBatches(db: D1Database, statements: D1PreparedStatement[], size = 200) {
  for (let i = 0; i < statements.length; i += size) {
    await db.batch(statements.slice(i, i + size));
  }
}

interface ExistingRow {
  id: string;
  last_seq: number;
  probed_at: number | null;
  first_seen_at: number;
}

/**
 * Inserts URLs we have only heard of, so the refresh rotation reads them. For
 * one we have, MCPNow's earlier first sighting replaces ours: a server first
 * met in an event took that event's time, which can be later. One D1 batch
 * per 100 URLs. Returns how many were new.
 */
export async function ensureServers(
  db: D1Database,
  entries: { url: string; firstSeenAt: number }[],
): Promise<number> {
  let created = 0;
  for (let i = 0; i < entries.length; i += 100) {
    const statements: D1PreparedStatement[] = [];
    for (const { url, firstSeenAt } of entries.slice(i, i + 100)) {
      const id = await serverId(url);
      const host = hostOf(url);
      statements.push(
        db
          .prepare(
            `INSERT INTO servers (id, url, host, owner, first_seen_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (id) DO NOTHING`,
          )
          .bind(id, url, host, ownerOf(host), firstSeenAt),
        db
          .prepare("UPDATE servers SET first_seen_at = ? WHERE id = ? AND first_seen_at > ?")
          .bind(firstSeenAt, id, firstSeenAt),
      );
    }
    const results = await db.batch(statements);
    for (let j = 0; j < results.length; j += 2) {
      if ((results[j]?.meta.changes ?? 0) > 0) created++;
    }
  }
  return created;
}

/** `ensureServers` for one URL. */
export async function ensureServer(
  db: D1Database,
  url: string,
  firstSeenAt: number,
): Promise<{ id: string; created: boolean }> {
  const created = (await ensureServers(db, [{ url, firstSeenAt }])) > 0;
  return { id: await serverId(url), created };
}

const DOMAIN_IN_TEXT =
  /\b(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})\b/gi;

/** Owners named in a server's prose, minus its own and what describes itself. */
export function mentionedOwners(probe: ProbeResult, ownOwner: string): string[] {
  const self = new Set([ownOwner]);
  for (const u of [
    probe.provider.websiteUrl,
    probe.provider.documentationUrl,
    probe.provider.supportUrl,
    ...(probe.card?.urls ?? []),
  ]) {
    if (u) self.add(ownerOf(hostOf(u)));
  }
  const prose = [
    probe.instructions,
    probe.card?.description,
    probe.provider.description,
    ...(probe.tools ?? []).map((t) => t.description),
  ]
    .filter((t): t is string => !!t)
    .join("\n")
    .slice(0, 100_000);
  const owners = new Set<string>();
  for (const match of prose.matchAll(DOMAIN_IN_TEXT)) {
    const domain = match[1]?.toLowerCase();
    // A file name ("config.json", "README.md") looks like a domain; a real
    // mention has a plausible top-level label.
    if (!domain || /\.(json|md|ts|js|py|txt|yaml|yml|toml|csv|html|png|svg|sh)$/.test(domain))
      continue;
    const owner = ownerOf(domain);
    if (!self.has(owner)) owners.add(owner);
    if (owners.size >= LIMITS.urls) break;
  }
  return [...owners].sort();
}

function searchText(probe: ProbeResult, host: string): string {
  const parts: string[] = [
    host,
    probe.provider.title ?? "",
    probe.provider.name ?? "",
    probe.serverName ?? "",
    probe.provider.description ?? "",
    probe.card?.description ?? "",
  ];
  for (const tool of probe.tools ?? []) {
    parts.push(tool.name, tool.title ?? "", tool.description ?? "");
    for (const p of extractParams(tool.inputSchema)) parts.push(p.path);
  }
  for (const p of probe.prompts ?? []) parts.push(p.name, p.description ?? "");
  for (const r of probe.resources ?? []) parts.push(r.name ?? "", r.uri);
  return parts.join(" ").toLowerCase().replace(/\s+/g, " ").slice(0, 60_000);
}

export interface ApplyOptions {
  /** The event's seq; null for a /server read, which has none. */
  seq: number | null;
  firstSeenAt?: number | null;
  now: number;
}

/**
 * Applies a probe result unless something newer was already applied: a
 * lower seq than the server's, or (for a /server read) an older probe.
 * Returns whether it was applied.
 */
export async function applyProbe(db: D1Database, probe: ProbeResult, options: ApplyOptions) {
  const id = await serverId(probe.url);
  const existing = await db
    .prepare("SELECT id, last_seq, probed_at, first_seen_at FROM servers WHERE id = ?")
    .bind(id)
    .first<ExistingRow>();
  if (existing) {
    if (options.seq !== null && options.seq <= existing.last_seq) return false;
    if (
      options.seq === null &&
      existing.probed_at !== null &&
      probe.probedAt !== null &&
      probe.probedAt < existing.probed_at
    ) {
      await db
        .prepare("UPDATE servers SET refreshed_at = ? WHERE id = ?")
        .bind(options.now, id)
        .run();
      return false;
    }
  }

  const host = hostOf(probe.url);
  const owner = ownerOf(host);
  const firstSeen = Math.min(
    existing?.first_seen_at ?? Infinity,
    options.firstSeenAt ?? options.now,
    options.now,
  );
  const p = probe.provider;
  const statements: D1PreparedStatement[] = [];
  statements.push(
    db
      .prepare(
        `INSERT INTO servers (id, url, host, owner, first_seen_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO NOTHING`,
      )
      .bind(id, probe.url, host, owner, firstSeen),
    db
      .prepare(
        `UPDATE servers SET
           host = ?, owner = ?, name = ?, title = ?, description = ?, version = ?, instructions = ?,
           website_url = ?, documentation_url = ?, privacy_policy_url = ?, terms_of_service_url = ?,
           support_url = ?, icon_url = ?, status = ?, transport = ?, era = ?, protocol_version = ?,
           auth_required = ?, truncated = ?, has_card = ?, card_same_origin = ?,
           first_seen_at = ?, probed_at = ?, last_seq = MAX(last_seq, ?), refreshed_at = ?,
           search_text = ?, index_dirty = index_dirty + 1
         WHERE id = ?`,
      )
      .bind(
        host,
        owner,
        p.name ?? probe.serverName,
        p.title ?? probe.serverTitle,
        p.description ?? probe.card?.description ?? null,
        p.version ?? probe.serverVersion,
        probe.instructions,
        p.websiteUrl,
        p.documentationUrl,
        p.privacyPolicyUrl,
        p.termsOfServiceUrl,
        p.supportUrl,
        p.iconUrl,
        probe.status,
        probe.transport,
        probe.era,
        probe.protocolVersion,
        probe.authRequired ? 1 : 0,
        probe.truncated ? 1 : 0,
        probe.card ? 1 : 0,
        probe.card?.sameOrigin ? 1 : 0,
        firstSeen,
        probe.probedAt ?? options.now,
        options.seq ?? 0,
        options.now,
        searchText(probe, host),
        id,
      ),
  );

  // A list that could not be read (null) keeps what we had: a server that
  // now asks for sign-in still has the tools it showed before.
  if (probe.tools !== null) {
    statements.push(db.prepare("DELETE FROM tools WHERE server_id = ?").bind(id));
    statements.push(db.prepare("DELETE FROM params WHERE server_id = ?").bind(id));
    const seen = new Set<string>();
    probe.tools.forEach((tool, position) => {
      if (seen.has(tool.name)) return;
      seen.add(tool.name);
      statements.push(
        db
          .prepare(
            `INSERT INTO tools (server_id, name, title, description, read_only, destructive, position)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            id,
            tool.name,
            tool.title,
            tool.description,
            tool.readOnly === null ? null : tool.readOnly ? 1 : 0,
            tool.destructive === null ? null : tool.destructive ? 1 : 0,
            position,
          ),
      );
      extractParams(tool.inputSchema).forEach((param, i) => {
        statements.push(
          db
            .prepare(
              `INSERT OR IGNORE INTO params (server_id, tool, path, name, type, required, description, position)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(
              id,
              tool.name,
              param.path,
              param.name,
              param.type,
              param.required ? 1 : 0,
              param.description,
              i,
            ),
        );
      });
    });
  }
  if (probe.prompts !== null) {
    statements.push(db.prepare("DELETE FROM prompts WHERE server_id = ?").bind(id));
    for (const prompt of probe.prompts) {
      statements.push(
        db
          .prepare("INSERT OR IGNORE INTO prompts (server_id, name, description) VALUES (?, ?, ?)")
          .bind(id, prompt.name, prompt.description),
      );
    }
  }
  if (probe.resources !== null) {
    statements.push(db.prepare("DELETE FROM resources WHERE server_id = ?").bind(id));
    for (const r of probe.resources) {
      statements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO resources (server_id, uri, name, description, mime_type, template)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .bind(id, r.uri, r.name, r.description, r.mimeType, r.template ? 1 : 0),
      );
    }
  }
  statements.push(db.prepare("DELETE FROM mentions WHERE server_id = ?").bind(id));
  for (const mentioned of mentionedOwners(probe, owner)) {
    statements.push(
      db
        .prepare("INSERT OR IGNORE INTO mentions (server_id, owner) VALUES (?, ?)")
        .bind(id, mentioned),
    );
  }
  statements.push(
    db
      .prepare(
        `UPDATE servers SET
           tool_count = (SELECT COUNT(*) FROM tools WHERE server_id = ?1),
           prompt_count = (SELECT COUNT(*) FROM prompts WHERE server_id = ?1),
           resource_count = (SELECT COUNT(*) FROM resources WHERE server_id = ?1)
         WHERE id = ?1`,
      )
      .bind(id),
  );
  // The server row first and the counts last, each in its own batch when
  // the lists are long: a crash in between leaves stale counts, which the
  // next event or refresh rewrites.
  await runBatches(db, statements);
  return true;
}

/** `mcp.server.unreachable` / `mcp.server.removed`, under the same seq rule. */
export async function applyStatus(
  db: D1Database,
  url: string,
  status: "unreachable" | "removed",
  seq: number | null,
  now: number,
): Promise<boolean> {
  const { id } = await ensureServer(db, url, now);
  const result = await db
    .prepare(
      `UPDATE servers SET status = ?, last_seq = MAX(last_seq, ?), index_dirty = index_dirty + 1
       WHERE id = ? AND (? IS NULL OR last_seq < ?)`,
    )
    .bind(status, seq ?? 0, id, seq, seq)
    .run();
  return (result.meta.changes ?? 0) > 0;
}
