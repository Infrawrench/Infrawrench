/**
 * The plan step: resolve where every service runs, check every route against
 * what its placements declare, snapshot variables as references, and diff
 * the whole against the live release. A refusal fails the release with its
 * plan kept (the UI shows why); a plan-only release stops at `planned`.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, gt, inArray } from "drizzle-orm";
import {
  diffHostingPlan,
  hostingBackendKey,
  hostingLimitShortfalls,
  hostingPlacementKey,
  hostingPlanInputOf,
  hostingPlanRefused,
  hostingRuntimeForArtifact,
  compileHostingRouteTable,
  hostingCronPlacementProblem,
  resolveHostingLocation,
  summarizeHostingPlan,
  validateHostingRoutes,
  validateHostingScaling,
  HOSTING_RUNTIME_LIMITS,
  type HostingArtifactKind,
  type HostingBackend,
  type HostingLocation,
  type HostingLocationResolution,
  type HostingPlacement,
  type HostingPlacementCandidates,
  type HostingPlanInput,
  type HostingPlanIssue,
  type HostingRegionCandidate,
  type HostingRuntime,
  type HostingTargetLimits,
} from "@infrawrench/client-core";
import { db } from "../db/client.js";
import { hostingDatabases, hostingDomains, hostingReleases } from "../db/hosting-schema.js";
import { accountClient, type AccountClient } from "./accounts.js";
import { fleetConfigured } from "./config.js";
import type { DesiredConfig, DesiredService } from "./desired.js";
import { fleet, fleetSiteCandidate } from "./fleet.js";
import { describeError } from "./http.js";
import {
  asModelService,
  environmentVariables,
  releaseScope,
  updateRelease,
  variablesForService,
} from "./scope.js";
import { engineStateOf, planInputOf, type EngineMigration, type StoredPlanInput } from "./state.js";
import { servicePlacements } from "./step-build.js";
import type { StepContext, StepOutcome } from "./steps.js";
import {
  deployTarget,
  oursRuntime,
  placementAccepts,
  placementLimits,
  targetHasRegions,
  targetRegions,
} from "./targets.js";
import {
  hostingLimitsForOrganization,
  toHostingRelease,
  type HostingVariableRow,
} from "./store-shared.js";

/** One service on one placement: one deployment of the release. */
export interface ReleasePair {
  service: DesiredService;
  placement: HostingPlacement;
  placementKey: string;
  kind: HostingArtifactKind;
  /** Ours: the tier; an account's target: the runtime its artifact implies. */
  runtime: HostingRuntime;
}

/** Every deployment a release makes, from its desired config and artifacts. */
export function releasePairs(
  desired: DesiredConfig,
  artifacts: readonly { serviceId: string; kind: HostingArtifactKind }[],
): ReleasePair[] {
  const kinds = new Map(artifacts.map((a) => [a.serviceId, a.kind]));
  const pairs: ReleasePair[] = [];
  for (const service of desired.services) {
    const kind = kinds.get(service.id);
    if (!kind) continue;
    for (const placement of servicePlacements(desired, service)) {
      pairs.push({
        service,
        placement,
        placementKey: hostingPlacementKey(placement),
        kind,
        runtime:
          placement.kind === "infrawrench"
            ? (oursRuntime(kind) ?? "vm")
            : hostingRuntimeForArtifact(kind),
      });
    }
  }
  return pairs;
}

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

/** A variable's digest for the plan: never its value. */
export function variableRef(row: HostingVariableRow): string {
  switch (row.kind) {
    case "plain":
      return `plain:${sha(row.plainValue ?? "").slice(0, 16)}`;
    case "secret":
      return `secret:${row.id}:${row.updatedAt.getTime()}`;
    case "database":
      return `database:${row.databaseId ?? ""}:${row.databaseOutput ?? ""}`;
  }
}

/** A migration's stable name: the service and a digest of its command. */
export const migrationName = (service: DesiredService, command: string): string =>
  `${service.name}:${sha(command).slice(0, 12)}`;

/** Candidates for one placement: the fleet's sites for our VMs, a target's declared regions. */
async function candidatesFor(
  placement: HostingPlacement,
  runtimes: ReadonlySet<HostingRuntime>,
  sites: () => Promise<HostingRegionCandidate[]>,
): Promise<HostingRegionCandidate[]> {
  if (placement.kind === "infrawrench") return runtimes.has("vm") ? sites() : [];
  const target = await deployTarget(placement.pluginId, placement.target);
  return target ? targetRegions(target) : [];
}

export interface LocationInput {
  organizationId: string;
  location: HostingLocation;
  placements: readonly { placement: HostingPlacement; runtimes: ReadonlySet<HostingRuntime> }[];
  issues: HostingPlanIssue[];
}

/**
 * Resolve a location over placements: candidates from the fleet and the
 * targets' declarations, enabled regions from each account's preflight
 * (a preflight that is not ok is a refusal: it names what the account lacks).
 */
export async function resolvePlacements(input: LocationInput): Promise<HostingLocationResolution> {
  let sites: Promise<HostingRegionCandidate[]> | null = null;
  const fleetSites = () => {
    sites ??= fleetConfigured()
      ? fleet()
          .sites()
          .then((list) => list.map(fleetSiteCandidate))
      : Promise.resolve([]);
    return sites;
  };
  const clients = new Map<string, Promise<AccountClient>>();
  const candidates: HostingPlacementCandidates[] = [];
  for (const { placement, runtimes } of input.placements) {
    const key = hostingPlacementKey(placement);
    const entry: HostingPlacementCandidates = {
      placementKey: key,
      candidates: await candidatesFor(placement, runtimes, fleetSites),
      override: placement.region ?? null,
      pluginId: placement.kind === "account" ? placement.pluginId : null,
    };
    if (placement.kind === "account") {
      try {
        let client = clients.get(placement.accountId);
        if (!client) {
          client = accountClient(input.organizationId, placement.accountId);
          clients.set(placement.accountId, client);
        }
        const account = await client;
        const preflight = account.client.deployPreflight
          ? await account.client.deployPreflight(placement.target, placement.region ?? undefined)
          : null;
        if (preflight) {
          if (!preflight.ok) {
            const missing = preflight.missing.map((m) => m.label);
            input.issues.push({
              severity: "refusal",
              subject: key,
              message: [
                missing.length > 0 ? `The account is missing ${missing.join(", ")}.` : "",
                ...preflight.problems,
              ]
                .filter(Boolean)
                .join(" "),
            });
          }
          entry.enabledRegions =
            preflight.enabledRegions.length > 0 ? preflight.enabledRegions : null;
        }
      } catch (err) {
        input.issues.push({
          severity: "refusal",
          subject: key,
          message: `The account could not be checked: ${describeError(err)}`,
        });
      }
    }
    candidates.push(entry);
  }
  return resolveHostingLocation({ location: input.location, placements: candidates });
}

export async function planStep({ release, now }: StepContext): Promise<StepOutcome> {
  const engine = engineStateOf(release.planInput);
  if (!engine) return { kind: "fail", message: "The release has no build record." };
  const scope = await releaseScope(release);
  if (!scope) return { kind: "fail", message: "The project or environment is gone." };
  const { project, environment } = scope;
  const desired = engine.desired;
  const issues: HostingPlanIssue[] = desired.problems.map((message) => ({
    severity: "refusal" as const,
    subject: "app.yml",
    message,
  }));
  const pairs = releasePairs(desired, release.artifacts);

  // Placements, what they accept and declare.
  const limits: Record<string, HostingTargetLimits> = {};
  const routeLimits: Record<string, HostingTargetLimits> = {};
  const planLimits = await hostingLimitsForOrganization(release.organizationId);
  for (const pair of pairs) {
    const accepts = await placementAccepts(pair.placement);
    if (!accepts.includes(pair.kind)) {
      issues.push({
        severity: "refusal",
        subject: pair.service.name,
        message: `${pair.placementKey} does not take a ${pair.kind} (it takes ${accepts.join(", ") || "nothing"}).`,
      });
    }
    if (pair.service.shape === "cron") {
      const problem = hostingCronPlacementProblem({
        serviceName: pair.service.name,
        placementKind: pair.placement.kind,
        runtime: pair.runtime,
      });
      if (problem)
        issues.push({ severity: "refusal", subject: pair.service.name, message: problem });
    }
    if (pair.placement.kind === "infrawrench" && pair.runtime === "vm" && !fleetConfigured()) {
      issues.push({
        severity: "refusal",
        subject: pair.service.name,
        message: "This server has no VM fleet, so a container cannot run on Infrawrench here.",
      });
    }
    if (pair.runtime === "vm" || pair.placement.kind === "account") {
      const problem = validateHostingScaling(pair.service.scaling, planLimits);
      if (problem)
        issues.push({ severity: "refusal", subject: pair.service.name, message: problem });
    }
    const declared = await placementLimits(pair.placement, pair.runtime);
    if (!declared) {
      issues.push({
        severity: "refusal",
        subject: pair.service.name,
        message: `${pair.placementKey} names no deploy target its plugin declares.`,
      });
      continue;
    }
    limits[hostingBackendKey(pair.service.id, pair.placementKey)] = declared;
    // Routes are checked per placement; ours carries the widest of our tiers,
    // and a static service's own limits are checked per route below.
    routeLimits[pair.placementKey] =
      pair.placement.kind === "infrawrench" ? HOSTING_RUNTIME_LIMITS.vm : declared;
  }

  const modelServices = desired.services.map((s) => asModelService(project.id, s, now));
  issues.push(
    ...validateHostingRoutes({
      routes: desired.routes,
      services: modelServices,
      limits: routeLimits,
    }),
  );
  for (const route of desired.routes) {
    if (!route.requirements) continue;
    for (const target of route.targets) {
      const pair = pairs.find(
        (p) =>
          p.service.id === target.serviceId &&
          p.placementKey === hostingPlacementKey(target.placement),
      );
      if (pair?.placement.kind !== "infrawrench") continue;
      const shortfalls = hostingLimitShortfalls(
        route.requirements,
        HOSTING_RUNTIME_LIMITS[pair.runtime],
      );
      if (shortfalls.length > 0) {
        issues.push({
          severity: "refusal",
          subject: route.path,
          message: `${pair.service.name} runs as ${pair.runtime} on Infrawrench, which does not support ${shortfalls.join(", ")}.`,
        });
      }
    }
  }

  // Locations: the environment's for every pair, a service's own where it has one.
  const regions: Record<string, string | null> = {};
  const groups = new Map<string, { location: HostingLocation; pairs: ReleasePair[] }>();
  for (const pair of pairs) {
    const location = pair.service.location ?? desired.location;
    const key = JSON.stringify(location);
    const group = groups.get(key) ?? { location, pairs: [] };
    group.pairs.push(pair);
    groups.set(key, group);
  }
  let resolution: HostingLocationResolution | null = null;
  for (const group of groups.values()) {
    const byPlacement = new Map<
      string,
      { placement: HostingPlacement; runtimes: Set<HostingRuntime> }
    >();
    for (const pair of group.pairs) {
      const entry = byPlacement.get(pair.placementKey) ?? {
        placement: pair.placement,
        runtimes: new Set(),
      };
      entry.runtimes.add(pair.runtime);
      byPlacement.set(pair.placementKey, entry);
    }
    const resolved = await resolvePlacements({
      organizationId: release.organizationId,
      location: group.location,
      placements: [...byPlacement.values()],
      issues,
    });
    if (group.location === desired.location || resolution === null) {
      if (group.location === desired.location) resolution = resolved;
      else resolution ??= resolved;
    }
    for (const placement of resolved.placements) {
      if (placement.refused) {
        issues.push({
          severity: "refusal",
          subject: placement.placementKey,
          message: placement.refused,
        });
      }
      for (const pair of group.pairs) {
        if (pair.placementKey !== placement.placementKey) continue;
        regions[hostingBackendKey(pair.service.id, pair.placementKey)] = placement.region;
        if (
          pair.placement.kind === "account" &&
          placement.region === null &&
          !placement.refused &&
          targetHasRegions(await deployTarget(pair.placement.pluginId, pair.placement.target))
        ) {
          issues.push({
            severity: "refusal",
            subject: pair.service.name,
            message: `No region is known for ${pair.placementKey}; choose one on the placement.`,
          });
        }
      }
    }
  }

  // Everything else from the database.
  const [variables, domainRows, databaseRows, live, retained] = await Promise.all([
    environmentVariables(project.id, environment.id),
    db
      .select({ hostname: hostingDomains.hostname })
      .from(hostingDomains)
      .where(
        and(
          eq(hostingDomains.environmentId, environment.id),
          inArray(hostingDomains.status, ["active", "pending"]),
        ),
      ),
    db.select().from(hostingDatabases).where(eq(hostingDatabases.projectId, project.id)),
    db
      .select()
      .from(hostingReleases)
      .where(
        and(eq(hostingReleases.environmentId, environment.id), eq(hostingReleases.status, "live")),
      )
      .orderBy(desc(hostingReleases.number))
      .limit(1),
    db
      .select({ id: hostingReleases.id, plan: hostingReleases.plan })
      .from(hostingReleases)
      .where(
        and(
          eq(hostingReleases.environmentId, environment.id),
          eq(hostingReleases.status, "retained"),
          gt(hostingReleases.retainedUntil, now),
        ),
      ),
  ]);
  const liveRow = live[0] ?? null;
  const previous = liveRow
    ? (planInputOf(liveRow.planInput) ?? hostingPlanInputOf(toHostingRelease(liveRow)))
    : null;
  const pinnedOlderReleases = retained.length + (liveRow ? 1 : 0);

  // Variables: the references each service gets, never a value.
  const snapshot: { name: string; serviceId: string | null; ref: string }[] = [];
  for (const service of desired.services) {
    for (const [name, row] of variablesForService(variables, service.id)) {
      snapshot.push({ name, serviceId: service.id, ref: variableRef(row) });
    }
  }

  const migrations: EngineMigration[] = [];
  for (const service of desired.services) {
    if (service.migrate) {
      migrations.push({
        serviceId: service.id,
        name: migrationName(service, service.migrate),
        command: service.migrate,
        phase: "expand",
      });
    }
    if (service.contract) {
      migrations.push({
        serviceId: service.id,
        name: migrationName(service, service.contract),
        command: service.contract,
        phase: "contract",
      });
    }
  }

  // A route table with stand-in backends: the diff compares routes, never backends.
  const standIns: Record<string, HostingBackend> = {};
  for (const pair of pairs) {
    standIns[hostingBackendKey(pair.service.id, pair.placementKey)] = {
      kind: "http",
      origin: "https://planned.invalid/",
      hostHeader: null,
    };
  }
  const compiled = compileHostingRouteTable({
    environmentId: environment.id,
    releaseId: release.id,
    routes: desired.routes,
    services: modelServices,
    backends: standIns,
    limits: routeLimits,
  });
  issues.push(...compiled.issues);

  const digests = new Map(
    release.artifacts.map((a) => [a.serviceId, a.sha256 || `release:${release.id}`]),
  );
  const next: HostingPlanInput = {
    services: desired.services
      .filter((s) => digests.has(s.id))
      .map((s) => ({
        serviceId: s.id,
        name: s.name,
        runtime: pairs.find((p) => p.service.id === s.id)?.runtime ?? "vm",
        digest: digests.get(s.id)!,
        placements: [
          ...new Set(pairs.filter((p) => p.service.id === s.id).map((p) => p.placementKey)),
        ],
      })),
    routeTable: compiled.table,
    variables: snapshot.map((v) => ({ name: v.name, serviceId: v.serviceId, digest: v.ref })),
    domains: [environment.hostname, ...domainRows.map((d) => d.hostname)].filter(
      (h, i, all) => all.indexOf(h) === i,
    ),
    resources: databaseRows.map((d) => ({
      name: d.name,
      pluginId: d.pluginId,
      digest: `${d.source}:${d.resourceTypeId}:${d.resourceId ?? ""}:${d.region ?? ""}`,
    })),
    migrations: migrations.map((m) => ({ name: m.name, phase: m.phase })),
  };

  const plan = diffHostingPlan({
    previous,
    next,
    location: resolution,
    issues: dedupeIssues(issues),
    pinnedOlderReleases,
  });
  // A held contract migration did not run: the next plan lists it again until it does.
  const held = new Set(plan.migrations.filter((m) => m.held).map((m) => m.name));
  const planInput: StoredPlanInput = {
    ...next,
    migrations: next.migrations.filter((m) => !held.has(m.name)),
    engine: { ...engine, resolution, regions, limits, migrations },
  };
  await updateRelease(release.id, { plan, planInput, variables: snapshot });
  release.plan = plan;
  release.planInput = planInput;
  release.variables = snapshot;

  if (hostingPlanRefused(plan)) {
    return { kind: "fail", message: `The plan was refused. ${summarizeHostingPlan(plan)}` };
  }
  return release.planOnly
    ? { kind: "planned", message: summarizeHostingPlan(plan) }
    : { kind: "done", message: summarizeHostingPlan(plan) };
}

function dedupeIssues(issues: readonly HostingPlanIssue[]): HostingPlanIssue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const key = `${i.severity}\u0000${i.subject}\u0000${i.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
