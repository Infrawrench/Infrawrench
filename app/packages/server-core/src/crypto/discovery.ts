/**
 * Keeping the `discovered` endpoints in step with what the organisation
 * runs.
 *
 * A discovered endpoint is one of the organisation's own, found two ways:
 *
 * - a synced resource's field or output its plugin flags
 *   `crypto: { role: "endpoint" }` (`cryptoEndpointTargets`, client-core);
 * - an SSH host the organisation already connects to: one whose host key it
 *   trusted, or the host of an SSH tunnel.
 *
 * Nothing else becomes a target. Discovery adds what is new, refreshes the
 * resource a row points at, and removes a discovered row nothing names any
 * more. **It never changes or removes a manual row**, and a target a person
 * already added by hand stays theirs.
 *
 * Past `CRYPTO_ENDPOINT_LIMITS.discoveredPerOrganization` the rest are not
 * kept, and how many were left out is stored and shown, never silent.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import {
  CRYPTO_ENDPOINT_LIMITS,
  cryptoEndpointKey,
  cryptoEndpointTargets,
  normalizeCryptoEndpointHost,
  type CryptoEndpointResourceRef,
  type CryptoEndpointTarget,
} from "@infrawrench/client-core";
import { db } from "../db/client";
import { cryptoEndpoints, cryptoSettings } from "../db/schema";
import type { CryptoEndpointRow } from "./endpoints";
import { loadCryptoScanRows, type CryptoScanRows } from "./feed";
import { listCryptoHeldKeys, type CryptoSshHost } from "./held-keys";

/** Every target the organisation's own rows name, deduplicated, sorted by host. */
export function collectCryptoEndpointTargets(
  rows: CryptoScanRows,
  sshHosts: readonly CryptoSshHost[],
): CryptoEndpointTarget[] {
  const targets = new Map(
    cryptoEndpointTargets(rows).map((target) => [cryptoEndpointKey(target), target]),
  );
  for (const sshHost of sshHosts) {
    const host = normalizeCryptoEndpointHost(sshHost.host);
    if (host === null || !Number.isInteger(sshHost.port)) continue;
    if (sshHost.port < 1 || sshHost.port > 65535) continue;
    const target: CryptoEndpointTarget = {
      host,
      port: sshHost.port,
      protocol: "ssh",
      resources: [],
    };
    const key = cryptoEndpointKey(target);
    if (!targets.has(key)) targets.set(key, target);
  }
  return [...targets.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, t]) => t);
}

interface ResourceColumns {
  resourcePluginId: string | null;
  resourceAccountId: string | null;
  resourceTypeId: string | null;
  resourceId: string | null;
  resourceField: string | null;
  resourceName: string | null;
  resourceCount: number;
}

function resourceColumns(refs: readonly CryptoEndpointResourceRef[]): ResourceColumns {
  const first = refs[0];
  return {
    resourcePluginId: first?.pluginId ?? null,
    resourceAccountId: first?.accountId ?? null,
    resourceTypeId: first?.resourceTypeId ?? null,
    resourceId: first?.resourceId ?? null,
    resourceField: first?.field ?? null,
    resourceName: first?.displayName ?? null,
    resourceCount: refs.length,
  };
}

function sameResource(row: CryptoEndpointRow, next: ResourceColumns): boolean {
  return (
    row.resourcePluginId === next.resourcePluginId &&
    row.resourceAccountId === next.resourceAccountId &&
    row.resourceTypeId === next.resourceTypeId &&
    row.resourceId === next.resourceId &&
    row.resourceField === next.resourceField &&
    row.resourceName === next.resourceName &&
    row.resourceCount === next.resourceCount
  );
}

export interface CryptoDiscoveryPlan {
  insert: (Pick<CryptoEndpointTarget, "host" | "port" | "protocol"> & ResourceColumns)[];
  update: ({ id: string } & ResourceColumns)[];
  /** Ids of discovered rows nothing names any more. */
  remove: string[];
  /** Targets left out because the organisation is at its cap. */
  omitted: number;
}

/**
 * What a discovery changes, from the rows as they are and the targets as
 * they should be. Pure. Rows already discovered keep their place before new
 * targets are admitted, so the kept set does not churn at the cap.
 */
export function planCryptoEndpointDiscovery(
  existing: readonly CryptoEndpointRow[],
  targets: readonly CryptoEndpointTarget[],
  cap: number = CRYPTO_ENDPOINT_LIMITS.discoveredPerOrganization,
): CryptoDiscoveryPlan {
  const byKey = new Map(existing.map((row) => [cryptoEndpointKey(row), row]));
  const wanted = new Map(targets.map((target) => [cryptoEndpointKey(target), target]));
  const plan: CryptoDiscoveryPlan = { insert: [], update: [], remove: [], omitted: 0 };

  let kept = 0;
  for (const row of existing) {
    if (row.origin !== "discovered") continue;
    const target = wanted.get(cryptoEndpointKey(row));
    if (!target) {
      plan.remove.push(row.id);
      continue;
    }
    kept++;
    const columns = resourceColumns(target.resources);
    if (!sameResource(row, columns)) plan.update.push({ id: row.id, ...columns });
  }
  for (const [key, target] of wanted) {
    // Already a row: discovered (handled above) or manual (never touched).
    if (byKey.has(key)) continue;
    if (kept >= cap) {
      plan.omitted++;
      continue;
    }
    kept++;
    plan.insert.push({
      host: target.host,
      port: target.port,
      protocol: target.protocol,
      ...resourceColumns(target.resources),
    });
  }
  return plan;
}

export interface CryptoDiscoveryOutcome {
  added: number;
  updated: number;
  removed: number;
  omitted: number;
}

/** Bring one organisation's discovered endpoints up to date. */
export async function discoverCryptoEndpoints(
  organizationId: string,
): Promise<CryptoDiscoveryOutcome> {
  const [rows, held, existing] = await Promise.all([
    loadCryptoScanRows(organizationId),
    listCryptoHeldKeys(organizationId),
    db.select().from(cryptoEndpoints).where(eq(cryptoEndpoints.organizationId, organizationId)),
  ]);
  const plan = planCryptoEndpointDiscovery(
    existing,
    collectCryptoEndpointTargets(rows, held.sshHosts),
  );

  if (plan.remove.length > 0) {
    await db.delete(cryptoEndpoints).where(
      and(
        eq(cryptoEndpoints.organizationId, organizationId),
        // Stated again in the statement: a row someone made manual since
        // the read is not removed.
        eq(cryptoEndpoints.origin, "discovered"),
        inArray(cryptoEndpoints.id, plan.remove),
      ),
    );
  }
  const now = new Date();
  for (const { id, ...columns } of plan.update) {
    await db
      .update(cryptoEndpoints)
      .set({ ...columns, updatedAt: now })
      .where(and(eq(cryptoEndpoints.id, id), eq(cryptoEndpoints.origin, "discovered")));
  }
  for (let i = 0; i < plan.insert.length; i += 100) {
    await db
      .insert(cryptoEndpoints)
      .values(
        plan.insert.slice(i, i + 100).map((target) => ({
          id: randomUUID(),
          organizationId,
          origin: "discovered" as const,
          ...target,
        })),
      )
      .onConflictDoNothing();
  }
  await db
    .insert(cryptoSettings)
    .values({ organizationId, discoveredOmitted: plan.omitted })
    .onConflictDoUpdate({
      target: cryptoSettings.organizationId,
      set: { discoveredOmitted: plan.omitted },
    });
  return {
    added: plan.insert.length,
    updated: plan.update.length,
    removed: plan.remove.length,
    omitted: plan.omitted,
  };
}
