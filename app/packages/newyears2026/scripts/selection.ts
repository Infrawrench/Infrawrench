import { createHash, createHmac, randomBytes } from "node:crypto";
import { campaign } from "../src/campaign.ts";

export type Draw = {
  drawn_at: number;
  pool_size: number;
  pool_hash: string;
  selection: string;
};

export type Query = (statement: string) => Record<string, unknown>[];

// The entry route, email, time and feedback have no bearing on the order.
// Persisting a single random seed also fixes the reserves. Anyone with the
// receipt list and seed can reproduce the result without entrant identities.
export function select(query: Query, now: number) {
  if (now < campaign.draw)
    throw new Error("Draw opens at " + new Date(campaign.draw).toISOString());
  if (now >= campaign.erase) throw new Error("The giveaway has ended.");
  const pool: string[] = [];
  let after = "";
  for (;;) {
    const page = query(
      `SELECT receipt FROM entries WHERE receipt>'${after}' ORDER BY receipt LIMIT 1000`,
    );
    for (const item of page) {
      if (
        typeof item.receipt !== "string" ||
        !/^[0-9A-F]{16}$/.test(item.receipt) ||
        item.receipt <= after
      )
        throw new Error("Invalid receipt order.");
      after = item.receipt;
      pool.push(after);
    }
    if (page.length < 1000) break;
  }
  if (!pool.length) throw new Error("There are no entries.");
  const digest = createHash("sha256").update(pool.join("\n")).digest("hex");
  const seed = randomBytes(32).toString("hex");
  query(`INSERT INTO draws(id, drawn_at, pool_size, pool_hash, selection)
    SELECT 1,unixepoch()*1000,${pool.length},'${digest}','${seed}'
    WHERE unixepoch()*1000 >= ${campaign.draw}
    AND unixepoch()*1000 < ${campaign.erase}
    AND (SELECT COUNT(*) FROM entries)=${pool.length} ON CONFLICT(id) DO NOTHING`);
  const draw = query("SELECT drawn_at,pool_size,pool_hash,selection FROM draws WHERE id=1")[0] as
    Draw | undefined;
  if (
    !draw ||
    draw.pool_hash !== digest ||
    draw.pool_size !== pool.length ||
    !/^[a-f0-9]{64}$/.test(draw.selection)
  )
    throw new Error("No matching draw. Check the database clock and receipt pool.");
  const ranked = pool
    .map((receipt) => ({
      receipt,
      score: createHmac("sha256", Buffer.from(draw.selection, "hex")).update(receipt).digest("hex"),
    }))
    .sort((a, b) => (a.score < b.score ? -1 : a.score > b.score ? 1 : 0));
  return { draw, order: ranked.map((r) => r.receipt) };
}
