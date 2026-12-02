/**
 * `.infrawrench/app.yml` for a project: export the project as it stands, and
 * apply a document (services, the production environment's location and
 * routes, database nodes). Everything but database creation is one
 * transaction, so an apply that fails part-way changes nothing; a dry run is
 * the same transaction rolled back, so it finds every refusal an apply would.
 *
 * Accounts are named in `on:` by their display name, optionally followed by
 * `/<target>` (a plugin's deploy target id); a bare name takes the plugin's
 * first target. `infrawrench` (or no `on:`) is our own compute.
 */
import { asc, eq } from "drizzle-orm";
import {
  hostingAppConfigFromProject,
  parseHostingAppConfig,
  serializeHostingAppConfig,
} from "@infrawrench/client-core/hosting-app-config";
import {
  defaultHostingScaling,
  hostingRouteKey,
  type HostingAppConfig,
  type HostingConfigProblem,
  type HostingDatabaseSource,
  type HostingPlacement,
  type HostingRoute,
  type HostingRouteTarget,
} from "@infrawrench/client-core";
import { db } from "../db/client.js";
import {
  hostingDatabases,
  hostingEnvironments,
  hostingRoutes,
  hostingServices,
} from "../db/hosting-schema.js";
import {
  createDatabaseNode,
  listDatabaseOptions,
  type HostingActor,
  type HostingDatabaseCreateInput,
} from "./engine.js";
import { HostingError } from "./errors.js";
import {
  deployTargetsOf,
  organizationAccounts,
  type HostingAccountRef,
} from "./store-placements.js";
import { routesFromInput, routeTableProblems, writeRoutes } from "./store-routes.js";
import {
  environmentsRoutingTo,
  insertService,
  patchService,
  type HostingServiceInput,
} from "./store-services.js";
import {
  hostingLimitsForOrganization,
  locationFromId,
  productionEnvironment,
  requireProject,
  toHostingDatabase,
  toHostingEnvironment,
  toHostingProject,
  toHostingRoute,
  toHostingService,
  type HostingServiceRow,
} from "./store-shared.js";

export interface HostingConfigApplyResult {
  problems: HostingConfigProblem[];
  /** False for a dry run or when there were problems. */
  applied: boolean;
  /** One line per change, in order. */
  summary: string[];
}

/** The project as an `app.yml`: services, production's location and routes, databases. */
export async function exportHostingAppConfig(
  organizationId: string,
  projectId: string,
): Promise<string> {
  const project = await requireProject(organizationId, projectId);
  const production = await productionEnvironment(projectId);
  const [services, routes, databases, accounts] = await Promise.all([
    db
      .select()
      .from(hostingServices)
      .where(eq(hostingServices.projectId, projectId))
      .orderBy(asc(hostingServices.name)),
    db
      .select()
      .from(hostingRoutes)
      .where(eq(hostingRoutes.environmentId, production.id))
      .orderBy(asc(hostingRoutes.order)),
    db
      .select()
      .from(hostingDatabases)
      .where(eq(hostingDatabases.projectId, projectId))
      .orderBy(asc(hostingDatabases.name)),
    organizationAccounts(organizationId),
  ]);
  const config = hostingAppConfigFromProject({
    project: toHostingProject(project),
    services: services.map(toHostingService),
    environment: toHostingEnvironment(production),
    routes: routes.map(toHostingRoute),
    databases: databases.map(toHostingDatabase),
    accountNames: Object.fromEntries(accounts.map((a) => [a.id, a.displayName])),
  });
  return serializeHostingAppConfig(config);
}

/** Rolls the dry run's transaction back once it has found what an apply would do. */
class DryRun extends Error {}

/** A refusal found while applying, with where in the document it came from. */
class ConfigRefusal extends Error {
  constructor(readonly problems: HostingConfigProblem[]) {
    super(problems.map((p) => `${p.path}: ${p.message}`).join("; "));
  }
}

/** `on:` to a placement, or why it names nothing usable. */
async function placementFromOn(
  on: string | null,
  accounts: readonly HostingAccountRef[],
): Promise<HostingPlacement | string> {
  if (on === null || on.trim().toLowerCase() === "infrawrench") return { kind: "infrawrench" };
  const wanted = on.trim();
  const byName = (name: string) =>
    accounts.filter((a) => a.displayName.toLowerCase() === name.toLowerCase());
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
  if (!target) {
    return targetId === null
      ? `${account.displayName} cannot host services`
      : `${account.displayName} cannot host services on "${targetId}"`;
  }
  return { kind: "account", accountId: account.id, pluginId: account.pluginId, target: target.id };
}

/** One service of the document as the store's input over what exists. */
function serviceInput(
  name: string,
  spec: HostingAppConfig["services"][string],
  existing: HostingServiceRow | undefined,
  placement: HostingPlacement,
  jurisdiction: HostingAppConfig["jurisdiction"],
): HostingServiceInput | string {
  const shape = spec.shape ?? existing?.shape ?? "request";
  const location = spec.location === null ? null : locationFromId(spec.location, jurisdiction);
  if (spec.location !== null && location === null) {
    return `Unknown location ${spec.location}`;
  }
  return {
    name,
    shape,
    build: {
      path: spec.build ?? ".",
      command: spec.command,
      outputDir: spec.outputDir,
      dockerfile: spec.dockerfile,
      start: spec.start,
    },
    port: spec.port,
    healthCheck:
      spec.healthCheck === null
        ? null
        : {
            path: spec.healthCheck,
            timeoutSeconds: existing?.healthCheck?.timeoutSeconds ?? 60,
          },
    schedule: spec.schedule,
    // A document that leaves scaling out keeps what the service has; one
    // that names part of it changes that part.
    ...(spec.scaling !== null
      ? {
          scaling: {
            ...(existing?.scaling ?? defaultHostingScaling(shape)),
            ...spec.scaling,
          },
        }
      : {}),
    placement,
    location,
  };
}

/** Whether a stored service already matches what the document asks for. */
function serviceUnchanged(row: HostingServiceRow, after: HostingServiceRow): boolean {
  const keys = [
    "name",
    "shape",
    "build",
    "scaling",
    "port",
    "healthCheck",
    "schedule",
    "placement",
    "location",
  ] as const;
  return keys.every((k) => JSON.stringify(row[k] ?? null) === JSON.stringify(after[k] ?? null));
}

const describeRoute = (r: Pick<HostingRoute, "host" | "path" | "methods">) => hostingRouteKey(r);

/** A route's comparable content: what it matches and where it sends. */
const routeShape = (r: HostingRoute) =>
  JSON.stringify({
    targets: r.targets,
    fallback: r.fallback,
    requirements: r.requirements,
  });

/**
 * Apply an `app.yml`. Problems in the document (or refusals of what it asks
 * for) come back as `problems` with `applied: false`; nothing is written
 * then. `dryRun` reports the summary of what would change.
 */
export async function applyHostingAppConfig(
  actor: HostingActor,
  projectId: string,
  yaml: string,
  dryRun: boolean,
): Promise<HostingConfigApplyResult> {
  const organizationId = actor.organizationId;
  await requireProject(organizationId, projectId);
  const parsed = parseHostingAppConfig(yaml);
  if (!parsed.config || parsed.problems.length > 0) {
    return { problems: parsed.problems, applied: false, summary: [] };
  }
  const config = parsed.config;
  const [accounts, limits] = await Promise.all([
    organizationAccounts(organizationId),
    hostingLimitsForOrganization(organizationId),
  ]);

  // Placements first: they need plugin metadata, and every one is a
  // problem of the document's when it names nothing usable.
  const problems: HostingConfigProblem[] = [];
  const servicePlacements = new Map<string, HostingPlacement>();
  for (const [name, spec] of Object.entries(config.services)) {
    const placement = await placementFromOn(spec.on, accounts);
    if (typeof placement === "string") {
      problems.push({ path: `services.${name}.on`, message: placement });
    } else servicePlacements.set(name, placement);
  }
  const routePlacements: { on: HostingPlacement | null; fallback: HostingPlacement | null }[] = [];
  for (const [index, route] of config.routes.entries()) {
    const on = route.on === null ? null : await placementFromOn(route.on, accounts);
    const fallback =
      route.fallback === null ? null : await placementFromOn(route.fallback, accounts);
    if (typeof on === "string") problems.push({ path: `routes[${index}].on`, message: on });
    if (typeof fallback === "string") {
      problems.push({ path: `routes[${index}].fallback`, message: fallback });
    }
    if (!(route.service in config.services)) {
      problems.push({
        path: `routes[${index}].service`,
        message: `No service named ${route.service} in this document`,
      });
    }
    routePlacements.push({
      on: typeof on === "string" ? null : on,
      fallback: typeof fallback === "string" ? null : fallback,
    });
  }
  const location =
    config.location === null ? null : locationFromId(config.location, config.jurisdiction);
  if (config.location !== null && location === null) {
    problems.push({ path: "location", message: `Unknown location ${config.location}` });
  }

  // Database nodes: matched by name; a new one needs a plugin offering that
  // kind from the source asked for. Removing one is never done from a
  // document (it can delete data): the canvas does that, with `hosting:deploy`.
  const existingDatabases = await db
    .select()
    .from(hostingDatabases)
    .where(eq(hostingDatabases.projectId, projectId));
  const newDatabases: HostingDatabaseCreateInput[] = [];
  const databaseLines: string[] = [];
  const wantedDatabases = Object.entries(config.databases);
  const missing = wantedDatabases.filter(
    ([name]) => !existingDatabases.some((d) => d.name === name),
  );
  const options = missing.length > 0 ? await listDatabaseOptions(organizationId, projectId) : [];
  for (const [name, spec] of wantedDatabases) {
    const existing = existingDatabases.find((d) => d.name === name);
    if (existing) {
      if (existing.kind !== spec.kind) {
        problems.push({
          path: `databases.${name}.kind`,
          message: `${name} is a ${existing.kind} database; a new name makes a new one`,
        });
      }
      continue;
    }
    const source: HostingDatabaseSource = spec.source ?? "provisioned";
    if (source === "attached") {
      problems.push({
        path: `databases.${name}.source`,
        message: "Attach an existing database from the canvas, where you pick it",
      });
      continue;
    }
    const option = options.find(
      (o) =>
        o.kind === spec.kind &&
        o.sources.includes(source) &&
        (source === "provisioned" || o.accounts.length > 0),
    );
    if (!option) {
      problems.push({
        path: `databases.${name}`,
        message:
          source === "provisioned"
            ? `No ${spec.kind} database can be provisioned for you yet`
            : `No connected account can hold a ${spec.kind} database`,
      });
      continue;
    }
    newDatabases.push({
      name,
      kind: spec.kind,
      source,
      pluginId: option.pluginId,
      resourceTypeId: option.resourceTypeId,
      accountId: source === "provider" ? option.accounts[0]!.id : null,
      ...(spec.env ? { variableName: spec.env } : {}),
    });
    databaseLines.push(`add database ${name} (${spec.kind}, ${option.pluginName})`);
  }
  for (const database of existingDatabases) {
    if (!(database.name in config.databases)) {
      databaseLines.push(
        `keep database ${database.name} (not in app.yml; remove it on the canvas)`,
      );
    }
  }
  if (problems.length > 0) return { problems, applied: false, summary: [] };

  const summary: string[] = [];
  try {
    await db.transaction(async (tx) => {
      const production = await productionEnvironment(projectId, tx);
      if (location && JSON.stringify(location) !== JSON.stringify(production.location)) {
        await tx
          .update(hostingEnvironments)
          .set({ location, updatedAt: new Date() })
          .where(eq(hostingEnvironments.id, production.id));
        summary.push(`move production to ${config.location}`);
      }

      // Services: create or update every one the document names.
      const before = await tx
        .select()
        .from(hostingServices)
        .where(eq(hostingServices.projectId, projectId));
      const byName = new Map<string, HostingServiceRow>();
      for (const [name, spec] of Object.entries(config.services)) {
        const existing = before.find((s) => s.name === name);
        const input = serviceInput(
          name,
          spec,
          existing,
          servicePlacements.get(name)!,
          config.jurisdiction,
        );
        if (typeof input === "string") {
          throw new ConfigRefusal([{ path: `services.${name}.location`, message: input }]);
        }
        const row = await withPath(`services.${name}`, () =>
          existing
            ? patchService(tx, organizationId, existing, input, limits)
            : insertService(tx, organizationId, projectId, input, limits),
        );
        byName.set(name, row);
        if (!existing) summary.push(`add service ${name}`);
        else if (!serviceUnchanged(existing, row)) summary.push(`change service ${name}`);
      }

      // Production's routes: entries with the same host, path and methods
      // are one route with several weighted targets.
      const grouped = new Map<
        string,
        {
          host: string | null;
          path: string;
          methods: readonly string[] | null;
          targets: HostingRouteTarget[];
          fallback: HostingPlacement | null;
        }
      >();
      for (const [index, route] of config.routes.entries()) {
        const service = byName.get(route.service)!;
        const key = describeRoute(route);
        const entry = grouped.get(key) ?? {
          host: route.host,
          path: route.path,
          methods: route.methods,
          targets: [],
          fallback: null,
        };
        entry.targets.push({
          serviceId: service.id,
          placement: routePlacements[index]!.on ?? service.placement,
          weight: route.weight ?? 100,
        });
        entry.fallback = routePlacements[index]!.fallback ?? entry.fallback;
        grouped.set(key, entry);
      }
      const routes = routesFromInput(production.id, [...grouped.values()]);
      const checked = await routeTableProblems(tx, organizationId, production, routes);
      if (checked.problems.length > 0) {
        throw new ConfigRefusal(checked.problems.map((message) => ({ path: "routes", message })));
      }
      const oldRoutes = (
        await tx.select().from(hostingRoutes).where(eq(hostingRoutes.environmentId, production.id))
      ).map(toHostingRoute);
      const oldByKey = new Map(oldRoutes.map((r) => [describeRoute(r), r]));
      const newKeys = new Set(routes.map(describeRoute));
      for (const route of routes) {
        const key = describeRoute(route);
        const old = oldByKey.get(key);
        if (!old) summary.push(`add route ${key}`);
        else if (routeShape(old) !== routeShape(route)) summary.push(`change route ${key}`);
      }
      for (const old of oldRoutes) {
        if (!newKeys.has(describeRoute(old))) summary.push(`remove route ${describeRoute(old)}`);
      }
      await writeRoutes(tx, organizationId, production, routes);

      // Services the document no longer names, once production stops
      // routing to them; a preview's routes still holding one refuse.
      for (const service of before) {
        if (service.name in config.services) continue;
        const routed = await environmentsRoutingTo(tx, projectId, service.id);
        if (routed.length > 0) {
          throw new ConfigRefusal([
            {
              path: "services",
              message: `${service.name} is still routed to by a preview environment; change its routes first`,
            },
          ]);
        }
        await tx.delete(hostingServices).where(eq(hostingServices.id, service.id));
        summary.push(`remove service ${service.name}`);
      }

      if (dryRun) throw new DryRun();
    });
  } catch (err) {
    if (err instanceof DryRun) {
      return { problems: [], applied: false, summary: [...summary, ...databaseLines] };
    }
    if (err instanceof ConfigRefusal)
      return { problems: err.problems, applied: false, summary: [] };
    throw err;
  }

  for (const input of newDatabases) await createDatabaseNode(actor, projectId, input);
  return { problems: [], applied: true, summary: [...summary, ...databaseLines] };
}

/** Run a store write, turning its refusal into a problem at `path`. */
async function withPath<A>(path: string, fn: () => Promise<A>): Promise<A> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof HostingError && err.kind !== "not-found") {
      throw new ConfigRefusal([{ path, message: err.message }]);
    }
    throw err;
  }
}
