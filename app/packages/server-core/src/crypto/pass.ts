/**
 * The poller's `crypto-endpoints` pass: keep each organisation's discovered
 * endpoints current, and probe the endpoints that are due.
 *
 * Two halves on one tick, each with its own claim so replicas split the work:
 *
 * 1. **Discovery.** An organisation is claimed by moving
 *    `crypto_settings.last_discovery_at` forward (a conditional upsert, so an
 *    organisation with no row yet is claimed by inserting one), at most once
 *    every {@link DISCOVERY_INTERVAL_MS}.
 * 2. **Probing.** A few organisations with due endpoints are picked at
 *    random (so one that is at its cap cannot hold the head of a queue), and
 *    each has a few endpoints claimed (`claimDueCryptoEndpoints`) and probed
 *    with small concurrency.
 *
 * The limits a probe is held to: only the organisation's own endpoints
 * (discovered from its resources and SSH hosts, or added by an admin), at
 * most one scheduled probe of an endpoint a day, a daily cap per
 * organisation, nothing while `probing_enabled` is off, no credentials, and
 * every connection through the egress guard (`probe/`), on the address
 * actually dialled.
 *
 * Gateway only: a probe is a raw TCP connection. Never throws: it runs inside
 * the poller loop.
 */
import { and, eq, exists, isNull, lt, or, sql } from "drizzle-orm";
import { CRYPTO_ENDPOINT_LIMITS } from "@infrawrench/client-core";
import { db } from "../db/client";
import { accounts, cryptoEndpoints, cryptoSettings, organizations } from "../db/schema";
import { discoverCryptoEndpoints } from "./discovery";
import { claimDueCryptoEndpoints, countCryptoProbesStartedSince } from "./endpoints";
import { probeAndRecordCryptoEndpoint } from "./probe-now";

/** How often an organisation's discovered endpoints are brought up to date. */
export const DISCOVERY_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface CryptoEndpointPassOptions {
  /** Organisations whose discovery runs on one tick. */
  discoveryLimit?: number;
  /** Organisations whose endpoints are probed on one tick. */
  organizationLimit?: number;
  /** Endpoints probed per organisation on one tick. */
  endpointLimit?: number;
  /** Probes in flight at once. */
  concurrency?: number;
  timeoutMs?: number;
  now?: Date;
}

export interface CryptoEndpointPassOutcome {
  discovered: number;
  probed: number;
  errors: number;
}

/**
 * Claim organisations whose discovery is due: ones with an account or an
 * endpoint, not discovered within the interval, never-discovered first.
 */
export async function claimCryptoDiscoveries(limit: number, now = new Date()): Promise<string[]> {
  const before = new Date(now.getTime() - DISCOVERY_INTERVAL_MS);
  // Keep the timestamp column's encoder for both the read and the upsert.
  const due = or(
    isNull(cryptoSettings.lastDiscoveryAt),
    lt(cryptoSettings.lastDiscoveryAt, before),
  )!;
  const candidates = await db
    .select({ id: organizations.id })
    .from(organizations)
    .leftJoin(cryptoSettings, eq(cryptoSettings.organizationId, organizations.id))
    .where(
      and(
        due,
        or(
          exists(
            db
              .select({ one: sql`1` })
              .from(accounts)
              .where(
                and(eq(accounts.organizationId, organizations.id), isNull(accounts.deletedAt)),
              ),
          ),
          exists(
            db
              .select({ one: sql`1` })
              .from(cryptoEndpoints)
              .where(eq(cryptoEndpoints.organizationId, organizations.id)),
          ),
        ),
      ),
    )
    .orderBy(sql`${cryptoSettings.lastDiscoveryAt} asc nulls first`)
    .limit(limit);

  const claimed: string[] = [];
  for (const { id } of candidates) {
    // The claim: only the replica whose statement moves the timestamp (or
    // inserts the row) gets the organisation.
    const rows = await db
      .insert(cryptoSettings)
      .values({ organizationId: id, lastDiscoveryAt: now })
      .onConflictDoUpdate({
        target: cryptoSettings.organizationId,
        set: { lastDiscoveryAt: now },
        setWhere: due,
      })
      .returning({ organizationId: cryptoSettings.organizationId });
    if (rows.length > 0) claimed.push(id);
  }
  return claimed;
}

/** A few organisations, at random, that have an endpoint due and probing on. */
export async function organizationsWithDueCryptoProbes(
  limit: number,
  now = new Date(),
): Promise<string[]> {
  const before = new Date(now.getTime() - CRYPTO_ENDPOINT_LIMITS.probeIntervalHours * 3_600_000);
  const rows = await db
    .select({ organizationId: cryptoEndpoints.organizationId })
    .from(cryptoEndpoints)
    .leftJoin(cryptoSettings, eq(cryptoSettings.organizationId, cryptoEndpoints.organizationId))
    .where(
      and(
        eq(cryptoEndpoints.enabled, true),
        or(
          isNull(cryptoEndpoints.lastProbeStartedAt),
          lt(cryptoEndpoints.lastProbeStartedAt, before),
        ),
        // No row means the default, which is on.
        or(isNull(cryptoSettings.probingEnabled), eq(cryptoSettings.probingEnabled, true)),
      ),
    )
    .groupBy(cryptoEndpoints.organizationId)
    .orderBy(sql`random()`)
    .limit(limit);
  return rows.map((row) => row.organizationId);
}

/** Run `work` over `items`, at most `concurrency` at once. */
async function pooled<T>(
  items: readonly T[],
  concurrency: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from(
    { length: Math.max(1, Math.min(concurrency, items.length)) },
    async () => {
      while (next < items.length) {
        const item = items[next++]!;
        await work(item);
      }
    },
  );
  await Promise.all(workers);
}

/** One tick: discover for a few organisations, probe a few organisations' due endpoints. Never throws. */
export async function runCryptoEndpointPass(
  options: CryptoEndpointPassOptions = {},
): Promise<CryptoEndpointPassOutcome> {
  const now = options.now ?? new Date();
  const outcome: CryptoEndpointPassOutcome = { discovered: 0, probed: 0, errors: 0 };

  let discoveries: string[] = [];
  try {
    discoveries = await claimCryptoDiscoveries(options.discoveryLimit ?? 3, now);
  } catch (err) {
    console.error("[crypto] discovery claim failed:", err);
  }
  for (const organizationId of discoveries) {
    try {
      await discoverCryptoEndpoints(organizationId);
      outcome.discovered++;
    } catch (err) {
      outcome.errors++;
      console.error(`[crypto] endpoint discovery for org ${organizationId} failed:`, err);
    }
  }

  let due: string[] = [];
  try {
    due = await organizationsWithDueCryptoProbes(options.organizationLimit ?? 3, now);
  } catch (err) {
    console.error("[crypto] probe claim failed:", err);
  }
  const dayAgo = new Date(now.getTime() - 86_400_000);
  for (const organizationId of due) {
    try {
      const started = await countCryptoProbesStartedSince(organizationId, dayAgo);
      const budget = CRYPTO_ENDPOINT_LIMITS.probesPerOrganizationPerDay - started;
      const endpoints = await claimDueCryptoEndpoints(
        organizationId,
        Math.min(options.endpointLimit ?? 8, budget),
        now,
      );
      await pooled(endpoints, options.concurrency ?? 4, async (endpoint) => {
        try {
          await probeAndRecordCryptoEndpoint(endpoint, {
            timeoutMs: options.timeoutMs ?? 8_000,
          });
          outcome.probed++;
        } catch (err) {
          outcome.errors++;
          // The endpoint's address is the organisation's; the error may quote it.
          console.error(
            `[crypto] storing the probe of endpoint ${endpoint.id} failed: ${err instanceof Error ? err.name : "unknown error"}`,
          );
        }
      });
    } catch (err) {
      outcome.errors++;
      console.error(`[crypto] probing for org ${organizationId} failed:`, err);
    }
  }
  return outcome;
}
