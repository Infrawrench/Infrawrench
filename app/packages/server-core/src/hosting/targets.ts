/**
 * Deploy targets as the engine reads them: our own placement (`infrawrench`,
 * the tiers in `HOSTING_RUNTIME_LIMITS`, the fleet's sites as regions) and a
 * connected account's plugin `deployTarget` declaration. Plugin knowledge
 * comes from the manifest only; nothing here names a plugin.
 */
import {
  HOSTING_RUNTIME_LIMITS,
  type HostingArtifactKind,
  type HostingPlacement,
  type HostingRegionCandidate,
  type HostingRuntime,
  type HostingTargetLimits,
} from "@infrawrench/client-core";
import type { DeployTargetKindDeclaration } from "@infrawrench/plugin-base";
import { getPlugin } from "../plugin-loader.js";
import {
  deployTargetsOf,
  organizationAccounts,
  type HostingAccountRef,
} from "./store-placements.js";
import type { PlacementResolver } from "./desired.js";

/** What our own placement accepts. A zip has no tier of ours. */
export const OURS_ACCEPTS: readonly HostingArtifactKind[] = [
  "worker-bundle",
  "static-assets",
  "container-image",
];

/** The tier of ours an artifact runs on. */
export function oursRuntime(kind: HostingArtifactKind): HostingRuntime | null {
  switch (kind) {
    case "worker-bundle":
      return "workers";
    case "static-assets":
      return "static";
    case "container-image":
      return "vm";
    case "zip":
      return null;
  }
}

/** A plugin's deploy target, or null when the plugin declares none by that id. */
export async function deployTarget(
  pluginId: string,
  targetId: string,
): Promise<DeployTargetKindDeclaration | null> {
  return (await deployTargetsOf(pluginId)).find((t) => t.id === targetId) ?? null;
}

/**
 * A target's regions with their places. The deploy target declaration has
 * no region list today; a plugin that adds `regions` (the `RegionOption`s a
 * create form shows, with `place`) to a target gets distances and location
 * resolution here without a change to the host.
 */
export function targetRegions(target: DeployTargetKindDeclaration): HostingRegionCandidate[] {
  const regions = (target as { regions?: unknown }).regions;
  if (!Array.isArray(regions)) return [];
  const out: HostingRegionCandidate[] = [];
  for (const region of regions as Record<string, unknown>[]) {
    const id = typeof region["value"] === "string" ? region["value"] : region["id"];
    const place = region["place"] as Record<string, unknown> | undefined;
    if (typeof id !== "string" || !place) continue;
    if (typeof place["lat"] !== "number" || typeof place["lon"] !== "number") continue;
    out.push({
      id,
      label: typeof region["label"] === "string" ? region["label"] : id,
      country: typeof place["country"] === "string" ? place["country"] : "",
      lat: place["lat"],
      lon: place["lon"],
      metro: typeof place["metro"] === "string" ? place["metro"] : null,
      workersPlacement:
        typeof place["workersPlacement"] === "string" ? place["workersPlacement"] : null,
    });
  }
  return out;
}

/** The limits of a placement for a runtime of ours, or the target's declared limits. */
export async function placementLimits(
  placement: HostingPlacement,
  runtime: HostingRuntime | null,
): Promise<HostingTargetLimits | null> {
  if (placement.kind === "infrawrench") return HOSTING_RUNTIME_LIMITS[runtime ?? "vm"];
  const target = await deployTarget(placement.pluginId, placement.target);
  return target ? { ...target.limits } : null;
}

/** What a placement accepts. */
export async function placementAccepts(
  placement: HostingPlacement,
): Promise<readonly HostingArtifactKind[]> {
  if (placement.kind === "infrawrench") return OURS_ACCEPTS;
  const target = await deployTarget(placement.pluginId, placement.target);
  return target?.accepts ?? [];
}

/** A plugin's display name from its manifest. */
export async function pluginName(pluginId: string): Promise<string> {
  const loaded = await getPlugin(pluginId);
  return loaded?.plugin.manifest.displayName ?? pluginId;
}

/**
 * `on:` from `app.yml` to a placement: `infrawrench` (or nothing) is ours,
 * otherwise a connected account by display name, optionally `/<target>`;
 * a bare name takes the plugin's first target. The store's rule, here for
 * a release's own overlay.
 */
export function placementResolver(organizationId: string): PlacementResolver {
  let accounts: Promise<HostingAccountRef[]> | null = null;
  return async (on) => {
    if (on === null || on.trim().toLowerCase() === "infrawrench") return { kind: "infrawrench" };
    accounts ??= organizationAccounts(organizationId);
    const all = await accounts;
    const wanted = on.trim();
    const byName = (name: string) =>
      all.filter((a) => a.displayName.toLowerCase() === name.toLowerCase());
    let matches = byName(wanted);
    let targetId: string | null = null;
    if (matches.length === 0) {
      const slash = wanted.lastIndexOf("/");
      if (slash > 0) {
        matches = byName(wanted.slice(0, slash));
        targetId = wanted.slice(slash + 1);
      }
    }
    if (matches.length === 0) return `No connected account is named ${wanted}`;
    if (matches.length > 1) return `Several connected accounts are named ${wanted}; rename one`;
    const account = matches[0]!;
    const targets = await deployTargetsOf(account.pluginId);
    const target = targetId === null ? targets[0] : targets.find((t) => t.id === targetId);
    if (!target)
      return `${account.displayName} cannot host services${targetId ? ` on "${targetId}"` : ""}`;
    return {
      kind: "account",
      accountId: account.id,
      pluginId: account.pluginId,
      target: target.id,
    };
  };
}
