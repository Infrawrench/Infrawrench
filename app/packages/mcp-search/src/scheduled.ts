// The once-a-minute tick. Each step has its own budget and its own failure:
// one that throws is logged and the rest still run.
//
// How the engine stays current, given what MCPNow does and does not do:
//
// - Live: MCPNow POSTs signed events to /mcpnow-webhook, which only verifies
//   and stores them (MCPNow wants a 2xx within 10 s); `drainInbox` applies
//   them here.
// - Missed deliveries and the 30 days before we subscribed: `catchUpEvents`
//   reads /events from our cursor. Delivery is at least once and unordered,
//   so events are deduplicated by id and applied per server only when their
//   seq is newer than the last one applied.
// - Older than 30 days: /events has forgotten them, so `walkServers` reads
//   MCPNow's whole /servers history once a day, and `refreshServers` reads
//   each server's latest state from /server?url= at least daily.
// - Between MCPNow's daily probes: `checkServers` asks every server ourselves
//   (an `initialize`, nothing more) every six hours, backing off when it is
//   down, which feeds uptime into FairRank.
// - When our check and MCPNow disagree (it says unreachable and the server
//   answers, or the reverse for a day), `resubmit` asks MCPNow to probe it
//   again, at most one request of up to 100 URLs a tick, never the same URL
//   within its 600 s window.

import { SEARCH_INSTANCE, mcpnowOrigin, type Env } from "./env";
import { applyProbe, applyStatus, ensureServers, runBatches, serverId } from "./ingest";
import { syncIndex } from "./index-sync";
import {
  EVENT_RETENTION_MS,
  RESUBMIT_AFTER_MS,
  SUBMIT_BATCH,
  mcpnowClient,
  type McpNowClient,
} from "./mcpnow/client";
import { decodeEvent, type McpNowEvent } from "./mcpnow/types";
import { checkServer, type CheckResult } from "./probe";
import { recomputeRank } from "./rank-job";
import type { D1Database } from "@cloudflare/workers-types/index";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const CHECK_EVERY_MS = 6 * HOUR;
const CHECKS_PER_TICK = 8;
const REFRESHES_PER_TICK = 8;
const EVENTS_PER_TICK = 150;
/** Events the catch-up may read past (ones the inbox already holds) in a tick. */
const EVENTS_SCANNED_PER_TICK = 3000;
/** Inbox events applied a tick, and how many servers' events at once. */
const INBOX_PER_TICK = 600;
const APPLY_CONCURRENCY = 8;

export interface Deps {
  now: number;
  client: McpNowClient;
  check: (url: string) => Promise<CheckResult>;
}

export const defaultDeps = (env: Env): Deps => ({
  now: Date.now(),
  client: mcpnowClient(mcpnowOrigin(env)),
  check: (url) => checkServer(url),
});

export async function getState(db: D1Database, key: string): Promise<string | null> {
  return await db.prepare("SELECT value FROM state WHERE key = ?").bind(key).first<string>("value");
}

export async function setState(db: D1Database, key: string, value: string | number) {
  await db
    .prepare(
      "INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    )
    .bind(key, String(value))
    .run();
}

const num = (v: string | null, fallback = 0) =>
  v !== null && Number.isFinite(Number(v)) ? Number(v) : fallback;

/** Takes the tick lease unless another tick holds it. */
async function lease(db: D1Database, now: number, ms: number): Promise<boolean> {
  await db.prepare("INSERT OR IGNORE INTO state (key, value) VALUES ('tick_lease', '0')").run();
  const taken = await db
    .prepare("UPDATE state SET value = ? WHERE key = 'tick_lease' AND CAST(value AS INTEGER) < ?")
    .bind(String(now + ms), now)
    .run();
  return (taken.meta.changes ?? 0) > 0;
}

/** When MCPNow first saw a URL; null when it cannot say. */
export type FirstSeen = (url: string) => Promise<number | null>;

export const firstSeenFrom =
  (client: McpNowClient): FirstSeen =>
  async (url) => {
    try {
      return (await client.server(url))?.firstSeenAt ?? null;
    } catch {
      return null;
    }
  };

export async function applyEvent(
  db: D1Database,
  event: McpNowEvent,
  now: number,
  firstSeen?: FirstSeen,
): Promise<boolean> {
  switch (event.kind) {
    case "updated": {
      // An event's time is when MCPNow probed the server, which with a queue
      // behind it can be hours after MCPNow first saw the URL. A server new
      // to us takes MCPNow's own first sighting, so it does not jump to the
      // top of the newest list just for being probed late.
      let firstSeenAt = event.time;
      if (firstSeen) {
        const known = await db
          .prepare("SELECT 1 FROM servers WHERE id = ?")
          .bind(await serverId(event.data.url))
          .first();
        if (!known) firstSeenAt = (await firstSeen(event.data.url)) ?? event.time;
      }
      return await applyProbe(db, event.data, { seq: event.seq, firstSeenAt, now });
    }
    case "unreachable":
      return await applyStatus(db, event.url, "unreachable", event.seq, now);
    case "removed":
      return await applyStatus(db, event.url, "removed", event.seq, now);
    default:
      return false;
  }
}

/** Stores a verified delivery; false when it was already here. */
export async function storeDelivery(db: D1Database, event: McpNowEvent, body: string, now: number) {
  if (event.kind === "ping") return false;
  const seq = "seq" in event ? event.seq : null;
  const result = await db
    .prepare(
      "INSERT OR IGNORE INTO inbox (id, seq, type, body, received_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(event.id, seq, event.kind, body, now)
    .run();
  const stored = (result.meta.changes ?? 0) > 0;
  // A seq beyond the one after our cursor means deliveries we never got:
  // read /events on the next tick rather than in ten minutes.
  const cursor = num(await getState(db, "events_after"));
  if (stored && seq !== null && seq > cursor + 1) await setState(db, "events_gap", 1);
  return stored;
}

/** The URL an event is about, if it names one. */
const eventUrl = (event: McpNowEvent): string | null =>
  event.kind === "updated" ? event.data.url : "url" in event ? event.url : null;

/**
 * Applies the oldest `limit` stored deliveries. One server's events go in seq
 * order; different servers' run `APPLY_CONCURRENCY` at a time, since each
 * event is a few D1 round trips and the inbox can hold tens of thousands.
 */
export async function drainInbox(
  db: D1Database,
  now: number,
  limit = 50,
  firstSeen?: FirstSeen,
): Promise<number> {
  const { results } = await db
    .prepare("SELECT id, body FROM inbox WHERE applied_at IS NULL ORDER BY seq LIMIT ?")
    .bind(limit)
    .all<{ id: string; body: string }>();
  const byServer = new Map<string, McpNowEvent[]>();
  for (const row of results) {
    let event: McpNowEvent | null = null;
    try {
      event = decodeEvent(JSON.parse(row.body));
    } catch {
      event = null;
    }
    if (!event) continue;
    const key = eventUrl(event) ?? row.id;
    const list = byServer.get(key);
    if (list) list.push(event);
    else byServer.set(key, [event]);
  }
  const queue = [...byServer.values()];
  let applied = 0;
  await Promise.all(
    Array.from({ length: Math.min(APPLY_CONCURRENCY, queue.length) }, async () => {
      for (let events = queue.shift(); events; events = queue.shift()) {
        for (const event of events) if (await applyEvent(db, event, now, firstSeen)) applied++;
      }
    }),
  );
  await runBatches(
    db,
    results.map((row) =>
      db.prepare("UPDATE inbox SET applied_at = ? WHERE id = ?").bind(now, row.id),
    ),
  );
  await db
    .prepare("DELETE FROM inbox WHERE applied_at IS NOT NULL AND applied_at < ?")
    .bind(now - 7 * DAY)
    .run();
  return applied;
}

/** Which of these event ids the inbox already holds. */
async function inInbox(db: D1Database, ids: string[]): Promise<Set<string>> {
  const held = new Set<string>();
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await db
      .prepare(`SELECT id FROM inbox WHERE id IN (${chunk.map(() => "?").join(", ")})`)
      .bind(...chunk)
      .all<{ id: string }>();
    for (const r of results) held.add(r.id);
  }
  return held;
}

/**
 * Reads MCPNow's event log from our cursor when deliveries were missed, and
 * applies what the inbox does not hold: those `drainInbox` applies.
 */
export async function catchUpEvents(db: D1Database, deps: Deps): Promise<number> {
  const polledAt = num(await getState(db, "events_polled_at"));
  const gap = (await getState(db, "events_gap")) === "1";
  if (!gap && deps.now - polledAt < 10 * MINUTE) return 0;
  let cursor = num(await getState(db, "events_after"));
  // Gone quiet for longer than MCPNow keeps events: some are lost, so the
  // daily /servers walk and /server reads have to cover them. Start it now.
  if (polledAt > 0 && deps.now - polledAt > EVENT_RETENTION_MS)
    await setState(db, "servers_walk_at", 0);
  let applied = 0;
  let seen = 0;
  const firstSeen = firstSeenFrom(deps.client);
  while (seen < EVENTS_SCANNED_PER_TICK && applied < EVENTS_PER_TICK) {
    const page = await deps.client.events(cursor, 500);
    const held = await inInbox(
      db,
      page.events.map((e) => e.id),
    );
    let whole = true;
    for (const event of page.events) {
      if (applied >= EVENTS_PER_TICK) {
        whole = false;
        break;
      }
      if (!held.has(event.id) && (await applyEvent(db, event, deps.now, firstSeen))) applied++;
      if ("seq" in event && event.seq !== null) cursor = Math.max(cursor, event.seq);
      seen++;
    }
    if (whole) cursor = Math.max(cursor, page.nextAfter);
    await setState(db, "events_after", cursor);
    if (whole && (!page.hasMore || page.events.length === 0)) {
      await setState(db, "events_polled_at", deps.now);
      await setState(db, "events_gap", 0);
      break;
    }
  }
  return applied;
}

/** One page of MCPNow's /servers history a tick, once a day. */
export async function walkServers(db: D1Database, deps: Deps): Promise<number> {
  const walkedAt = num(await getState(db, "servers_walk_at"));
  if (deps.now - walkedAt < DAY) return 0;
  const after = await getState(db, "servers_after");
  const page = await deps.client.servers(after && after !== "0" ? after : null);
  const created = await ensureServers(db, page.servers);
  if (page.hasMore && page.nextAfter) {
    await setState(db, "servers_after", page.nextAfter);
  } else {
    await setState(db, "servers_after", "0");
    await setState(db, "servers_walk_at", deps.now);
  }
  return created;
}

/** Reads the latest state of the servers we have not heard about for a day. */
export async function refreshServers(db: D1Database, deps: Deps): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT url FROM servers WHERE status != 'removed' AND refreshed_at < ?
       ORDER BY refreshed_at LIMIT ?`,
    )
    .bind(deps.now - DAY, REFRESHES_PER_TICK)
    .all<{ url: string }>();
  let refreshed = 0;
  for (const { url } of results) {
    const state = await deps.client.server(url);
    if (state?.probe) {
      await applyProbe(db, state.probe, {
        seq: null,
        firstSeenAt: state.firstSeenAt,
        now: deps.now,
      });
    }
    if (state?.status === "unreachable") await applyStatus(db, url, "unreachable", null, deps.now);
    await db.prepare("UPDATE servers SET refreshed_at = ? WHERE url = ?").bind(deps.now, url).run();
    refreshed++;
  }
  return refreshed;
}

/** Our own liveness checks: due servers, at most one per owner per tick. */
export async function checkServers(db: D1Database, deps: Deps): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT id, url, owner, uptime, check_failures FROM servers
       WHERE status NOT IN ('removed', 'unknown') AND next_check_at <= ?
       ORDER BY next_check_at LIMIT 50`,
    )
    .bind(deps.now)
    .all<{
      id: string;
      url: string;
      owner: string;
      uptime: number | null;
      check_failures: number;
    }>();
  const owners = new Set<string>();
  const batch = results.filter((r) => {
    if (owners.has(r.owner) || owners.size >= CHECKS_PER_TICK) return false;
    owners.add(r.owner);
    return true;
  });
  const outcomes = await Promise.all(
    batch.map(async (row) => ({ row, result: await deps.check(row.url) })),
  );
  const updates = outcomes.map(({ row, result }) => {
    const up = result.status === "up" || result.status === "auth";
    const failures = up ? 0 : row.check_failures + 1;
    // Down servers are asked less often, up to every four days.
    const wait = CHECK_EVERY_MS * 2 ** Math.min(failures, 4);
    const jitter = Math.floor(Math.random() * 30 * MINUTE);
    const uptime = row.uptime === null ? (up ? 1 : 0) : row.uptime * 0.9 + (up ? 0.1 : 0);
    return db
      .prepare(
        `UPDATE servers SET checked_at = ?, next_check_at = ?, check_failures = ?, check_status = ?,
           latency_ms = ?, uptime = ? WHERE id = ?`,
      )
      .bind(
        deps.now,
        deps.now + wait + jitter,
        failures,
        result.status,
        result.latencyMs,
        Math.round(uptime * 1000) / 1000,
        row.id,
      );
  });
  await runBatches(db, updates);
  return outcomes.length;
}

/** Asks MCPNow to probe again where our checks and its record disagree. */
export async function resubmit(db: D1Database, deps: Deps): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT url FROM servers
       WHERE resubmitted_at < ? AND (
         (status = 'unreachable' AND check_status IN ('up', 'auth'))
         OR (status IN ('ok', 'auth_required') AND check_failures >= 4)
       )
       ORDER BY resubmitted_at LIMIT ?`,
    )
    .bind(deps.now - Math.max(RESUBMIT_AFTER_MS, DAY), SUBMIT_BATCH)
    .all<{ url: string }>();
  if (results.length === 0) return 0;
  const urls = results.map((r) => r.url);
  await deps.client.submit(urls);
  await runBatches(
    db,
    urls.map((url) =>
      db.prepare("UPDATE servers SET resubmitted_at = ? WHERE url = ?").bind(deps.now, url),
    ),
  );
  return urls.length;
}

/** Keeps our MCPNow index registration alive, checked hourly. */
export async function keepRegistered(env: Env, deps: Deps): Promise<void> {
  const domain = env.MCPNOW_INDEX_DOMAIN;
  const key = env.MCPNOW_INDEX_KEY;
  if (!domain || !key) return;
  const checkedAt = num(await getState(env.DB, "registration_checked_at"));
  if (deps.now - checkedAt < HOUR) return;
  await setState(env.DB, "registration_checked_at", deps.now);
  const status = await deps.client.indexStatus(domain, key);
  if (status.active) {
    await setState(env.DB, "registration", JSON.stringify({ active: true, detail: status.detail }));
    return;
  }
  // Not registered, suspended or revoked: register (which also reactivates).
  // MCPNow allows ten of these a minute per IP; this is one an hour.
  const result = await deps.client.register(domain, key);
  await setState(
    env.DB,
    "registration",
    JSON.stringify({ active: result.ok, detail: result.detail }),
  );
}

export async function maybeRank(db: D1Database, now: number): Promise<number> {
  const rankedAt = num(await getState(db, "rank_at"));
  if (now - rankedAt < 6 * HOUR) return -1;
  const changed = await recomputeRank(db);
  await setState(db, "rank_at", now);
  return changed;
}

export async function tick(
  env: Env,
  deps: Deps = defaultDeps(env),
): Promise<Record<string, unknown>> {
  const report: Record<string, unknown> = {};
  if (!(await lease(env.DB, deps.now, 10 * MINUTE))) return { skipped: "another tick is running" };
  const ms: Record<string, number> = {};
  report.ms = ms;
  const step = async (name: string, run: () => Promise<unknown>) => {
    const started = Date.now();
    try {
      report[name] = await run();
    } catch (error) {
      report[name] = { error: error instanceof Error ? error.message : String(error) };
    }
    ms[name] = Date.now() - started;
  };
  try {
    await step("registration", () => keepRegistered(env, deps));
    await step("inbox", () =>
      drainInbox(env.DB, deps.now, INBOX_PER_TICK, firstSeenFrom(deps.client)),
    );
    await step("events", () => catchUpEvents(env.DB, deps));
    await step("walk", () => walkServers(env.DB, deps));
    await step("refresh", () => refreshServers(env.DB, deps));
    await step("checks", () => checkServers(env.DB, deps));
    await step("resubmit", () => resubmit(env.DB, deps));
    await step("rank", () => maybeRank(env.DB, deps.now));
    await step("index", () => syncIndex(env));
  } finally {
    await setState(env.DB, "tick_lease", 0);
  }
  console.log(JSON.stringify({ tick: report, instance: SEARCH_INSTANCE }));
  return report;
}
