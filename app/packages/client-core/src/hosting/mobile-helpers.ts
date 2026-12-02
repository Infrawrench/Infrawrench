/**
 * Read-only views of a hosting project for the surfaces that are not the
 * React canvas: the mobile app's project and release screens and the forge's
 * branch page. Pure: everything here is derived from what the API answered,
 * and every string is plain English (as `display.ts`), since neither the
 * mobile app nor the forge is translated.
 */
import type { HostingProjectDetail } from "./api";
import {
  describeHostingScaling,
  hostingDatabaseKindLabel,
  hostingDatabaseSourceLabel,
  hostingPlacementLabel,
  hostingShapeLabel,
} from "./display";
import { hostingReleaseCanRollback } from "./release";
import {
  hostingPlacementKey,
  type HostingDeployPlan,
  type HostingDeployStepState,
  type HostingEnvironment,
  type HostingLogLine,
  type HostingPlanChange,
  type HostingRelease,
  type HostingReleaseTarget,
  type HostingRoute,
  type HostingService,
} from "./types";

/** How a status reads at a glance, as `hostingReleaseStatusTone` answers for a release. */
export type HostingTone = "progress" | "success" | "neutral" | "danger" | "warning";

/** Environments in switcher order: production first, then previews by name. */
export function sortHostingEnvironments(
  environments: readonly HostingEnvironment[],
): HostingEnvironment[] {
  return environments.slice().sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "production" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/** The newest release of an environment among `releases`, or null. */
export function latestHostingRelease(
  releases: readonly HostingRelease[],
  environmentId: string,
): HostingRelease | null {
  let newest: HostingRelease | null = null;
  for (const release of releases) {
    if (release.environmentId !== environmentId) continue;
    if (!newest || release.number > newest.number) newest = release;
  }
  return newest;
}

/** The first seven characters of a commit id, or null. */
export function shortHostingSha(sha: string | null | undefined): string | null {
  return sha ? sha.slice(0, 7) : null;
}

const STEP_TONES: Readonly<Record<HostingDeployStepState["status"], HostingTone>> = {
  pending: "neutral",
  running: "progress",
  done: "success",
  failed: "danger",
  skipped: "neutral",
};

export function hostingStepTone(status: HostingDeployStepState["status"]): HostingTone {
  return STEP_TONES[status] ?? "neutral";
}

const TARGET_LABELS: Readonly<Record<HostingReleaseTarget["status"], string>> = {
  pending: "Waiting",
  uploading: "Uploading",
  healthy: "Healthy",
  unhealthy: "Unhealthy",
  pruned: "Pruned",
};

const TARGET_TONES: Readonly<Record<HostingReleaseTarget["status"], HostingTone>> = {
  pending: "neutral",
  uploading: "progress",
  healthy: "success",
  unhealthy: "danger",
  pruned: "neutral",
};

export function hostingTargetStatusLabel(status: HostingReleaseTarget["status"]): string {
  return TARGET_LABELS[status] ?? status;
}

export function hostingTargetStatusTone(status: HostingReleaseTarget["status"]): HostingTone {
  return TARGET_TONES[status] ?? "neutral";
}

const CHANGE_WORDS: Readonly<Record<Exclude<HostingPlanChange, "same">, string>> = {
  add: "added",
  change: "changed",
  remove: "removed",
};

function changed<T extends { change: HostingPlanChange }>(
  items: readonly T[],
): (T & { change: Exclude<HostingPlanChange, "same"> })[] {
  return items.filter((i): i is T & { change: Exclude<HostingPlanChange, "same"> } => {
    return i.change !== "same";
  });
}

function withDetail(line: string, detail: string | null | undefined): string {
  return detail ? `${line}: ${detail}` : line;
}

/**
 * A plan as one line per thing it changes, refusals and warnings first:
 * `Refused: web: needs WebSockets`, `Service web changed: new build`,
 * `Route /api/* added`, `Variable DATABASE_URL changed`, `Migration
 * 0004_users (contract) held until older releases are pruned`. Unchanged
 * items are left out. Variables are named, never valued (a plan holds no
 * value to show).
 */
export function hostingPlanLines(plan: HostingDeployPlan): string[] {
  const lines: string[] = [];
  const severityOrder = { refusal: 0, warning: 1, info: 2 } as const;
  const issues = plan.issues
    .slice()
    .sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);
  for (const issue of issues) {
    const prefix =
      issue.severity === "refusal" ? "Refused" : issue.severity === "warning" ? "Warning" : "Note";
    lines.push(`${prefix}: ${issue.subject ? `${issue.subject}: ` : ""}${issue.message}`);
  }
  for (const placement of plan.location?.placements ?? []) {
    if (placement.refused) lines.push(`Refused: ${placement.placementKey}: ${placement.refused}`);
  }
  for (const s of changed(plan.services)) {
    lines.push(withDetail(`Service ${s.name} ${CHANGE_WORDS[s.change]}`, s.detail));
  }
  for (const r of changed(plan.routes)) {
    lines.push(withDetail(`Route ${r.routeKey} ${CHANGE_WORDS[r.change]}`, r.detail));
  }
  for (const v of changed(plan.variables)) {
    lines.push(`Variable ${v.name} ${CHANGE_WORDS[v.change]}`);
  }
  for (const d of changed(plan.domains)) {
    lines.push(`Domain ${d.hostname} ${CHANGE_WORDS[d.change]}`);
  }
  for (const r of changed(plan.resources)) {
    lines.push(withDetail(`Resource ${r.name} ${CHANGE_WORDS[r.change]}`, r.detail));
  }
  for (const m of plan.migrations) {
    lines.push(
      `Migration ${m.name} (${m.phase})${m.held ? " held until older releases are pruned" : " to run"}`,
    );
  }
  return lines;
}

/** What may be done to a release from a read-only surface: flip back to it, or promote it. */
export interface HostingReleaseActions {
  /** A retained release still inside its window (the live one needs no rollback). */
  rollback: boolean;
  /** A preview's release that went live and has a commit to deploy to production. */
  promote: boolean;
}

export function hostingReleaseActions(
  release: HostingRelease,
  environment: Pick<HostingEnvironment, "kind">,
  now: number,
): HostingReleaseActions {
  return {
    rollback: release.status === "retained" && hostingReleaseCanRollback(release, now),
    promote:
      environment.kind === "preview" &&
      (release.status === "live" || release.status === "retained") &&
      release.commitSha !== null,
  };
}

/** One route as it reads on a phone: `GET,POST api.example.com/api/* 90%`. */
export function hostingRouteLabel(route: HostingRoute, weight: number | null = null): string {
  const methods = route.methods && route.methods.length > 0 ? `${route.methods.join(",")} ` : "";
  const base = `${methods}${route.host ?? ""}${route.path}`;
  return weight === null ? base : `${base} ${weight}%`;
}

export interface HostingOutlineService {
  id: string;
  name: string;
  shape: string;
  /** `Infrawrench`, or `<account> (<target>)`. */
  placement: string;
  region: string | null;
  /** Null for static sites and Workers, which have no instances to scale. */
  scaling: string | null;
  status: { label: string; tone: HostingTone };
  /** Routes that reach it, with their weight when they split. */
  routes: string[];
  /** Databases its variables reference, by name. */
  databases: string[];
  /** Reached on a placement other than its own (a route moved part of it). */
  crossPlacement: boolean;
}

export interface HostingOutlineDatabase {
  id: string;
  name: string;
  kind: string;
  source: string;
  region: string | null;
  status: { label: string; tone: HostingTone };
  usedBy: string[];
}

/**
 * The canvas as a list: the internet (the environment's URL, its domains and
 * routes), each service with where it runs and how it is doing in the
 * newest release, and each database with the services that use it. What a
 * phone can show of the graph without drawing it.
 */
export interface HostingOutline {
  internet: {
    url: string | null;
    domains: { hostname: string; status: string; custom: boolean }[];
    routes: string[];
  };
  services: HostingOutlineService[];
  databases: HostingOutlineDatabase[];
  release: HostingRelease | null;
}

const DATABASE_STATUS: Readonly<
  Record<HostingProjectDetail["databases"][number]["status"], { label: string; tone: HostingTone }>
> = {
  creating: { label: "Creating", tone: "progress" },
  ready: { label: "Ready", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
  deleting: { label: "Deleting", tone: "warning" },
  moving: { label: "Moving", tone: "progress" },
};

function targetOf(release: HostingRelease | null, service: HostingService) {
  if (!release) return null;
  const own = hostingPlacementKey(service.placement);
  const targets = release.targets.filter((t) => t.serviceId === service.id);
  return targets.find((t) => t.placementKey === own) ?? targets[0] ?? null;
}

export function hostingOutline(
  detail: HostingProjectDetail,
  environmentId: string | null,
  accountNames: Readonly<Record<string, string>> = {},
): HostingOutline {
  const environment = detail.environments.find((e) => e.id === environmentId) ?? null;
  const release = environment ? latestHostingRelease(detail.latestReleases, environment.id) : null;
  const routes = detail.routes
    .filter((r) => r.environmentId === environmentId)
    .slice()
    .sort((a, b) => a.order - b.order);

  const routesByService = new Map<string, string[]>();
  const crossByService = new Set<string>();
  const servicesById = new Map(detail.services.map((s) => [s.id, s]));
  for (const route of routes) {
    const total = route.targets.reduce((sum, t) => sum + Math.max(0, t.weight), 0);
    for (const target of route.targets) {
      const service = servicesById.get(target.serviceId);
      if (!service) continue;
      const weight =
        route.targets.length > 1 && total > 0
          ? Math.round((Math.max(0, target.weight) / total) * 100)
          : null;
      const list = routesByService.get(service.id) ?? [];
      list.push(hostingRouteLabel(route, weight));
      routesByService.set(service.id, list);
      if (hostingPlacementKey(target.placement) !== hostingPlacementKey(service.placement)) {
        crossByService.add(service.id);
      }
    }
  }

  const databasesById = new Map(detail.databases.map((d) => [d.id, d]));
  const databasesByService = new Map<string, Set<string>>();
  const servicesByDatabase = new Map<string, Set<string>>();
  for (const variable of detail.variables) {
    if (variable.value.kind !== "database") continue;
    if (variable.environmentId !== null && variable.environmentId !== environmentId) continue;
    const database = databasesById.get(variable.value.databaseId);
    if (!database) continue;
    const users =
      variable.serviceId === null
        ? detail.services
        : detail.services.filter((s) => s.id === variable.serviceId);
    for (const service of users) {
      const forService = databasesByService.get(service.id) ?? new Set<string>();
      forService.add(database.name);
      databasesByService.set(service.id, forService);
      const forDatabase = servicesByDatabase.get(database.id) ?? new Set<string>();
      forDatabase.add(service.name);
      servicesByDatabase.set(database.id, forDatabase);
    }
  }

  const services = detail.services
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((service): HostingOutlineService => {
      const target = targetOf(release, service);
      const runtime = target?.runtime ?? null;
      const scales = service.shape !== "static" && runtime !== "workers" && runtime !== "static";
      return {
        id: service.id,
        name: service.name,
        shape: hostingShapeLabel(service.shape),
        placement: hostingPlacementLabel(
          service.placement.kind === "infrawrench"
            ? { kind: "infrawrench" }
            : { ...service.placement, region: null },
          accountNames,
        ),
        region: target?.region ?? service.placement.region ?? null,
        scaling: scales ? describeHostingScaling(service.scaling) : null,
        status: target
          ? {
              label: hostingTargetStatusLabel(target.status),
              tone: hostingTargetStatusTone(target.status),
            }
          : { label: "Not deployed", tone: "neutral" },
        routes: routesByService.get(service.id) ?? [],
        databases: [...(databasesByService.get(service.id) ?? [])].sort(),
        crossPlacement: crossByService.has(service.id),
      };
    });

  const databases = detail.databases
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((database): HostingOutlineDatabase => ({
      id: database.id,
      name: database.name,
      kind: hostingDatabaseKindLabel(database.kind),
      source: hostingDatabaseSourceLabel(database.source),
      region: database.region,
      status: DATABASE_STATUS[database.status] ?? { label: database.status, tone: "neutral" },
      usedBy: [...(servicesByDatabase.get(database.id) ?? [])].sort(),
    }));

  return {
    internet: {
      url: environment?.url ?? null,
      domains: detail.domains
        .filter((d) => d.environmentId === environmentId)
        .map((d) => ({ hostname: d.hostname, status: d.status, custom: d.kind === "custom" }))
        .sort(
          (a, b) => Number(a.custom) - Number(b.custom) || a.hostname.localeCompare(b.hostname),
        ),
      routes: routes.map((r) => hostingRouteLabel(r)),
    },
    services,
    databases,
    release,
  };
}

/**
 * A log line's text: the message, or for a request line `GET /path 200 12 ms`
 * (what the router reported), so a request reads the same everywhere.
 */
export function hostingLogLineText(line: HostingLogLine): string {
  if (line.request) {
    const r = line.request;
    return `${r.method} ${r.path} ${r.status} ${Math.round(r.durationMs)} ms`;
  }
  return line.message;
}

/**
 * Lines read so far plus a page that continues them, keeping the newest
 * `max`. A cursor page is oldest first and starts after the last line held,
 * so this only appends and trims the front.
 */
export function appendHostingLogPage(
  held: readonly HostingLogLine[],
  page: readonly HostingLogLine[],
  max: number,
): HostingLogLine[] {
  const all = held.concat(page);
  const keep = Math.max(0, Math.floor(max));
  return all.length > keep ? all.slice(all.length - keep) : all;
}
