// Recomputes FairRank for every server (see rank.ts for the rules).

import type { D1Database } from "@cloudflare/workers-types/index";
import { runBatches } from "./ingest";
import { ownerAuthority, quality } from "./rank";

interface Row {
  id: string;
  owner: string;
  uptime: number | null;
  tool_count: number;
  prompt_count: number;
  resource_count: number;
  auth_required: number;
  has_card: number;
  card_same_origin: number;
  provider_fields: number;
  described: number;
  params: number;
  described_params: number;
  authority: number;
  quality: number;
}

export async function recomputeRank(db: D1Database): Promise<number> {
  const { results: servers } = await db
    .prepare(
      `SELECT s.id, s.owner, s.uptime, s.tool_count, s.prompt_count, s.resource_count,
         s.auth_required, s.has_card, s.card_same_origin, s.authority, s.quality,
         (s.website_url IS NOT NULL) + (s.documentation_url IS NOT NULL) +
           (s.privacy_policy_url IS NOT NULL) + (s.terms_of_service_url IS NOT NULL) +
           (s.support_url IS NOT NULL) AS provider_fields,
         (SELECT COUNT(*) FROM tools t WHERE t.server_id = s.id
            AND length(coalesce(t.description, '')) >= 15) AS described,
         (SELECT COUNT(*) FROM params p WHERE p.server_id = s.id) AS params,
         (SELECT COUNT(*) FROM params p WHERE p.server_id = s.id
            AND length(coalesce(p.description, '')) >= 5) AS described_params
       FROM servers s WHERE s.status != 'removed'`,
    )
    .all<Row>();
  const { results: votes } = await db
    .prepare(
      `SELECT DISTINCT s.owner AS src, m.owner AS dst
       FROM mentions m JOIN servers s ON s.id = m.server_id
       WHERE s.status != 'removed' AND m.owner != s.owner`,
    )
    .all<{ src: string; dst: string }>();
  const authority = ownerAuthority(
    servers.map((s) => s.owner),
    votes.map((v) => [v.src, v.dst] as const),
  );
  const updates = [];
  for (const s of servers) {
    const a = Math.round((authority.get(s.owner) ?? 0) * 1000) / 1000;
    const tools =
      s.tool_count > 0
        ? {
            count: s.tool_count,
            described: s.described,
            params: s.params,
            describedParams: s.described_params,
          }
        : // Unknown (sign-in required, or a prompts-only server) is neutral;
          // only a server that answered with nothing at all scores low.
          s.auth_required || s.prompt_count + s.resource_count > 0
          ? null
          : { count: 0, described: 0, params: 0, describedParams: 0 };
    const q = quality({
      uptime: s.uptime,
      tools,
      providerFields: s.provider_fields,
      card: s.has_card ? (s.card_same_origin ? "same-origin" : "elsewhere") : "none",
      authority: a,
    });
    if (a !== s.authority || q !== s.quality) {
      updates.push(
        db.prepare("UPDATE servers SET authority = ?, quality = ? WHERE id = ?").bind(a, q, s.id),
      );
    }
  }
  await runBatches(db, updates);
  return updates.length;
}
