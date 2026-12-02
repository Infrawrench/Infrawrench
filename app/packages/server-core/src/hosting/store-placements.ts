/**
 * Placements as the configuration store checks them: a placement in a
 * connected account names an account of this organization whose plugin
 * declares the deploy target it names, and every placement has the limits
 * its target declares (ours: `HOSTING_RUNTIME_LIMITS`).
 *
 * Plugin knowledge is read from the manifest only (`deployTarget`), through
 * the plugin loader, which on the edge Worker serves the metadata registry:
 * nothing here runs plugin code.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  HOSTING_RUNTIME_LIMITS,
  hostingPlacementKey,
  type HostingPlacement,
  type HostingTargetLimits,
} from "@infrawrench/client-core";
import { db } from "../db/client.js";
import { accounts } from "../db/core-schema.js";
import { getPlugin } from "../plugin-loader.js";
import { badRequest, type HostingTx } from "./store-shared.js";

/** A connected account of the organization, as a placement can name it. */
export interface HostingAccountRef {
  id: string;
  pluginId: string;
  displayName: string;
}

/** The organization's connected accounts by id, for the ids given. */
export async function accountsById(
  organizationId: string,
  ids: readonly string[],
  tx: HostingTx = db,
): Promise<Map<string, HostingAccountRef>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await tx
    .select({ id: accounts.id, pluginId: accounts.pluginId, displayName: accounts.displayName })
    .from(accounts)
    .where(
      and(
        eq(accounts.organizationId, organizationId),
        inArray(accounts.id, unique),
        isNull(accounts.deletedAt),
      ),
    );
  return new Map(rows.map((r) => [r.id, r]));
}

/** Every connected account of the organization (for `app.yml`'s `on:` names). */
export async function organizationAccounts(
  organizationId: string,
  tx: HostingTx = db,
): Promise<HostingAccountRef[]> {
  return tx
    .select({ id: accounts.id, pluginId: accounts.pluginId, displayName: accounts.displayName })
    .from(accounts)
    .where(and(eq(accounts.organizationId, organizationId), isNull(accounts.deletedAt)));
}

/** A plugin's deploy targets from its manifest; empty when it declares none. */
export async function deployTargetsOf(pluginId: string) {
  const loaded = await getPlugin(pluginId);
  return loaded?.plugin.manifest.deployTarget?.targets ?? [];
}

/** The limits each placement declares, or why a placement cannot be used. */
export interface PlacementCheck {
  limits: Record<string, HostingTargetLimits>;
  /** One sentence per placement that names no usable account or target. */
  problems: string[];
}

/**
 * Check every placement and read its limits. Our own placement carries the
 * limits of the tier it would run on; which tier follows from the build, so
 * the VM tier's (the widest) stands for it here, and the plan checks the
 * runtime the build actually produced.
 */
export async function checkPlacements(
  organizationId: string,
  placements: readonly HostingPlacement[],
  tx: HostingTx = db,
): Promise<PlacementCheck> {
  const limits: Record<string, HostingTargetLimits> = {};
  const problems: string[] = [];
  const accountIds = placements.flatMap((p) => (p.kind === "account" ? [p.accountId] : []));
  const known = await accountsById(organizationId, accountIds, tx);
  for (const placement of placements) {
    const key = hostingPlacementKey(placement);
    if (key in limits) continue;
    if (placement.kind === "infrawrench") {
      limits[key] = HOSTING_RUNTIME_LIMITS.vm;
      continue;
    }
    const account = known.get(placement.accountId);
    if (!account) {
      problems.push(`No connected account ${placement.accountId} in this organization`);
      continue;
    }
    if (account.pluginId !== placement.pluginId) {
      problems.push(`${account.displayName} is not a ${placement.pluginId} account`);
      continue;
    }
    const target = (await deployTargetsOf(account.pluginId)).find((t) => t.id === placement.target);
    if (!target) {
      problems.push(`${account.displayName} cannot host services on "${placement.target}"`);
      continue;
    }
    limits[key] = { ...target.limits };
  }
  return { limits, problems };
}

/** Refuse a single placement that names no usable account or target. */
export async function requireUsablePlacement(
  organizationId: string,
  placement: HostingPlacement,
  tx: HostingTx = db,
): Promise<void> {
  const { problems } = await checkPlacements(organizationId, [placement], tx);
  if (problems.length > 0) throw badRequest(problems.join("; "));
}
