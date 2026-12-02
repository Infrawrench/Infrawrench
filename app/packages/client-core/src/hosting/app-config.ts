/**
 * `.infrawrench/app.yml`: parse, validate and serialise.
 *
 * ```yaml
 * location: london            # a metro or area id (or its name)
 * jurisdiction: UK            # optional; EU, UK, CH, US, CA, AU, JP, SG, IN, BR
 * services:
 *   web:
 *     build: .                # directory in the repository
 *     shape: request          # request, always-on, worker, cron, static
 *     command: npm run build  # overrides the detected build command
 *     start: node server.js
 *     outputDir: dist
 *     dockerfile: Dockerfile
 *     port: 8080
 *     healthCheck: /healthz
 *     schedule: "0 * * * *"   # cron services only
 *     scaling: { policy: fluid, min: 0, max: 10, concurrency: 50, memory: 512, cpus: 0.5 }
 *     on: aws/prod            # a connected account by name, optionally /target; omitted: ours
 *     location: frankfurt
 *     migrate: npm run db:migrate    # expand: run before the release uploads
 *     contract: npm run db:contract  # held while an older release is pinned
 * routes:
 *   - path: /api/*
 *     host: shop.example.com
 *     methods: [GET, POST]
 *     service: web
 *     on: aws/prod
 *     weight: 90              # entries sharing host, path and methods are one weighted route
 *     fallback: infrawrench   # tried on timeout or 5xx, for safe methods
 *     websockets: true        # what the route needs wherever it runs
 *     streaming: true
 * databases:
 *   main:
 *     kind: postgres
 *     source: provisioned     # provisioned, provider, attached
 *     env: DATABASE_URL
 * ```
 *
 * Every problem carries the path of what it is about (`routes[2].service`,
 * `services.web.scaling.min`). A document with any problem parses to
 * `config: null`, so nothing half-read is ever applied.
 */
import { LineCounter, parseAllDocuments, stringify } from "yaml";
import {
  validateHostingHost,
  validateHostingMethods,
  validateHostingPath,
  hostingRouteKey,
} from "./compile";
import { findHostingLocationId } from "./locations";
import { defaultHostingScaling } from "./limits";
import {
  validateHostingServiceName,
  validateHostingSlug,
  validateHostingVariableName,
} from "./names";
import { validateCronExpression } from "../cron";
import {
  HOSTING_DATABASE_KINDS,
  HOSTING_DATABASE_SOURCES,
  HOSTING_JURISDICTIONS,
  HOSTING_SCALING_POLICIES,
  HOSTING_SERVICE_SHAPES,
} from "./types";
import type {
  HostingAppConfig,
  HostingConfigProblem,
  HostingDatabase,
  HostingDatabaseKind,
  HostingDatabaseSource,
  HostingEnvironment,
  HostingJurisdiction,
  HostingLocation,
  HostingPlacement,
  HostingProject,
  HostingRoute,
  HostingScaling,
  HostingService,
  HostingServiceShape,
} from "./types";

/** The path the forge and the CLI read it from. */
export const HOSTING_APP_CONFIG_PATH = ".infrawrench/app.yml";

/** `on:` / `fallback:` value naming our own compute. */
export const HOSTING_OURS = "infrawrench";

type ServiceConfig = HostingAppConfig["services"][string];
type RouteConfig = HostingAppConfig["routes"][number];
type DatabaseConfig = HostingAppConfig["databases"][string];

const TOP_KEYS = ["location", "jurisdiction", "services", "routes", "databases"];
const SERVICE_KEYS = [
  "build",
  "shape",
  "command",
  "start",
  "outputDir",
  "dockerfile",
  "port",
  "healthCheck",
  "schedule",
  "scaling",
  "on",
  "location",
  "migrate",
  "contract",
];
const SCALING_KEYS = ["policy", "min", "max", "concurrency", "memory", "cpus"];
const ROUTE_KEYS = [
  "path",
  "host",
  "methods",
  "service",
  "on",
  "weight",
  "fallback",
  "websockets",
  "streaming",
];
const DATABASE_KEYS = ["kind", "source", "env"];

type Plain = Record<string, unknown>;

function isPlain(value: unknown): value is Plain {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typeName(value: unknown): string {
  if (value === null || value === undefined) return "nothing";
  if (Array.isArray(value)) return "a list";
  if (typeof value === "object") return "a mapping";
  return `a ${typeof value}`;
}

function childPath(parent: string, key: string): string {
  const safe = /^[A-Za-z_][A-Za-z0-9_-]*$/.test(key) ? key : JSON.stringify(key);
  return parent ? `${parent}.${safe}` : safe;
}

class Problems {
  readonly list: HostingConfigProblem[] = [];
  add(path: string, message: string): void {
    this.list.push({ path, message });
  }
  unknownKeys(value: Plain, allowed: readonly string[], parent: string): void {
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) {
        this.add(
          childPath(parent, key),
          `Unknown key "${key}"; expected one of ${allowed.join(", ")}.`,
        );
      }
    }
  }
}

/** A string, or null when absent; a problem when it is anything else. */
function readString(value: unknown, path: string, problems: Problems): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value !== "string") {
    problems.add(path, `Expected text, found ${typeName(value)}.`);
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    problems.add(path, "Expected text, found an empty value.");
    return null;
  }
  return trimmed;
}

function readEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  path: string,
  problems: Problems,
): T | null {
  const text = readString(value, path, problems);
  if (text === null) return null;
  if ((allowed as readonly string[]).includes(text)) return text as T;
  problems.add(path, `"${text}" is not one of ${allowed.join(", ")}.`);
  return null;
}

function readInt(
  value: unknown,
  path: string,
  problems: Problems,
  bounds: { min: number; max: number },
): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    problems.add(path, `Expected a whole number, found ${typeName(value)}.`);
    return null;
  }
  if (value < bounds.min || value > bounds.max) {
    problems.add(path, `Expected a number from ${bounds.min} to ${bounds.max}.`);
    return null;
  }
  return value;
}

function readBool(value: unknown, path: string, problems: Problems): boolean | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "boolean") {
    problems.add(path, `Expected true or false, found ${typeName(value)}.`);
    return null;
  }
  return value;
}

/** A metro or area, by id or name; stored as the id. */
function readLocation(value: unknown, path: string, problems: Problems): string | null {
  const text = readString(value, path, problems);
  if (text === null) return null;
  const found = findHostingLocationId(text);
  if (!found) {
    problems.add(
      path,
      `Unknown location "${text}"; use a metro (london) or an area (western-europe).`,
    );
    return null;
  }
  return found.id;
}

function readJurisdiction(
  value: unknown,
  path: string,
  problems: Problems,
): HostingJurisdiction | null {
  const text = readString(value, path, problems);
  if (text === null) return null;
  const upper = text.toUpperCase() === "GB" ? "UK" : text.toUpperCase();
  if ((HOSTING_JURISDICTIONS as readonly string[]).includes(upper))
    return upper as HostingJurisdiction;
  problems.add(path, `"${text}" is not one of ${HOSTING_JURISDICTIONS.join(", ")}.`);
  return null;
}

/** `aws/prod`, `aws`, or `infrawrench` (ours). */
function readPlacementRef(
  value: unknown,
  path: string,
  problems: Problems,
  oursIsNull: boolean,
): string | null {
  const text = readString(value, path, problems);
  if (text === null) return null;
  if (text === HOSTING_OURS) return oursIsNull ? null : HOSTING_OURS;
  const parts = text.split("/");
  if (parts.length > 2 || parts.some((p) => p.trim() === "")) {
    problems.add(
      path,
      `"${text}" is not a placement; write an account name, or <account>/<target>.`,
    );
    return null;
  }
  return parts.map((p) => p.trim()).join("/");
}

/** A repository-relative directory or file: never absolute, never above the root. */
function readRepoPath(value: unknown, path: string, problems: Problems): string | null {
  const text = readString(value, path, problems);
  if (text === null) return null;
  if (text.startsWith("/") || /^[A-Za-z]:[\\/]/.test(text)) {
    problems.add(path, "Use a path relative to the repository's root.");
    return null;
  }
  if (text.split(/[\\/]/).includes("..")) {
    problems.add(path, "A path may not leave the repository (..).");
    return null;
  }
  return text;
}

/** Memory in MiB: a number, or `512Mi`, `512MB`, `1Gi`, `1GB`. */
function readMemory(value: unknown, path: string, problems: Problems): number | null {
  if (value === undefined || value === null) return null;
  let mb: number | null = null;
  if (typeof value === "number") mb = value;
  else if (typeof value === "string") {
    const match = /^\s*(\d+(?:\.\d+)?)\s*(mi|mib|mb|m|gi|gib|gb|g)?\s*$/i.exec(value);
    if (match) {
      const n = Number(match[1]);
      const unit = (match[2] ?? "mi").toLowerCase();
      mb = unit.startsWith("g") ? n * 1024 : n;
    }
  }
  if (mb === null || !Number.isInteger(mb)) {
    problems.add(path, "Expected memory in MiB: 512, 512Mi or 1Gi.");
    return null;
  }
  if (mb < 128 || mb > 32_768) {
    problems.add(path, "Memory is from 128 MiB to 32 GiB.");
    return null;
  }
  return mb;
}

function readScaling(
  value: unknown,
  path: string,
  problems: Problems,
): Partial<HostingScaling> | null {
  if (value === undefined || value === null) return null;
  if (!isPlain(value)) {
    problems.add(path, `Expected a mapping, found ${typeName(value)}.`);
    return null;
  }
  problems.unknownKeys(value, SCALING_KEYS, path);
  const out: Partial<HostingScaling> = {};
  const policy = readEnum(
    value.policy,
    HOSTING_SCALING_POLICIES,
    childPath(path, "policy"),
    problems,
  );
  if (policy) out.policy = policy;
  const min = readInt(value.min, childPath(path, "min"), problems, { min: 0, max: 100 });
  if (min !== null) out.minInstances = min;
  const max = readInt(value.max, childPath(path, "max"), problems, { min: 0, max: 100 });
  if (max !== null) out.maxInstances = max;
  const concurrency = readInt(value.concurrency, childPath(path, "concurrency"), problems, {
    min: 1,
    max: 1000,
  });
  if (concurrency !== null) out.targetConcurrency = concurrency;
  const memory = readMemory(value.memory, childPath(path, "memory"), problems);
  if (memory !== null) out.memoryMb = memory;
  if (value.cpus !== undefined && value.cpus !== null) {
    const cpus = value.cpus;
    if (typeof cpus !== "number" || !Number.isFinite(cpus) || cpus < 0.125 || cpus > 16) {
      problems.add(childPath(path, "cpus"), "Expected a number of CPUs from 0.125 to 16.");
    } else out.cpus = cpus;
  }
  if (
    out.minInstances !== undefined &&
    out.maxInstances !== undefined &&
    out.maxInstances < out.minInstances
  ) {
    problems.add(childPath(path, "max"), "The maximum is below the minimum.");
  }
  if (out.policy === "fluid" && out.minInstances !== undefined && out.minInstances !== 0) {
    problems.add(
      childPath(path, "min"),
      "Fluid scaling starts from zero; use policy: persistent to keep instances running.",
    );
  }
  if (out.policy === "persistent" && out.minInstances === 0) {
    problems.add(childPath(path, "min"), "Persistent scaling keeps at least one instance running.");
  }
  return out;
}

/**
 * A migration command. It runs in a generated CI pipeline, whose runner reads
 * `${{ ... }}` as an expression, and is one line of a shell script.
 */
function readMigration(value: unknown, path: string, problems: Problems): string | null {
  const text = readString(value, path, problems);
  if (text === null) return null;
  if (text.includes("${{")) {
    problems.add(path, "A migration command may not contain ${{; read variables as $NAME.");
    return null;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text)) {
    problems.add(path, "A migration command may not contain control characters.");
    return null;
  }
  return text;
}

function readService(value: unknown, path: string, problems: Problems): ServiceConfig {
  const empty: ServiceConfig = {
    build: null,
    shape: null,
    command: null,
    start: null,
    outputDir: null,
    dockerfile: null,
    port: null,
    healthCheck: null,
    schedule: null,
    scaling: null,
    on: null,
    location: null,
  };
  if (value === undefined || value === null) return empty;
  if (!isPlain(value)) {
    problems.add(path, `Expected a mapping, found ${typeName(value)}.`);
    return empty;
  }
  problems.unknownKeys(value, SERVICE_KEYS, path);
  const shape = readEnum(value.shape, HOSTING_SERVICE_SHAPES, childPath(path, "shape"), problems);
  const schedule = readString(value.schedule, childPath(path, "schedule"), problems);
  if (schedule !== null) {
    const cronProblem = validateCronExpression(schedule);
    if (cronProblem) problems.add(childPath(path, "schedule"), cronProblem);
    else if (shape !== null && shape !== "cron") {
      problems.add(
        childPath(path, "schedule"),
        "Only a cron service has a schedule; set shape: cron.",
      );
    }
  } else if (shape === "cron") {
    problems.add(
      childPath(path, "schedule"),
      'A cron service needs a schedule (five fields: "0 * * * *").',
    );
  }
  const healthCheck = readString(value.healthCheck, childPath(path, "healthCheck"), problems);
  if (healthCheck !== null && !healthCheck.startsWith("/")) {
    problems.add(childPath(path, "healthCheck"), "A health check is a path starting with /.");
  }
  const service: ServiceConfig = {
    build: readRepoPath(value.build, childPath(path, "build"), problems),
    shape,
    command: readString(value.command, childPath(path, "command"), problems),
    start: readString(value.start, childPath(path, "start"), problems),
    outputDir: readRepoPath(value.outputDir, childPath(path, "outputDir"), problems),
    dockerfile: readRepoPath(value.dockerfile, childPath(path, "dockerfile"), problems),
    port: readInt(value.port, childPath(path, "port"), problems, { min: 1, max: 65_535 }),
    healthCheck,
    schedule,
    scaling: readScaling(value.scaling, childPath(path, "scaling"), problems),
    on: readPlacementRef(value.on, childPath(path, "on"), problems, true),
    location: readLocation(value.location, childPath(path, "location"), problems),
  };
  // Present only when written, like a route's requirements.
  const migrate = readMigration(value.migrate, childPath(path, "migrate"), problems);
  if (migrate !== null) service.migrate = migrate;
  const contract = readMigration(value.contract, childPath(path, "contract"), problems);
  if (contract !== null) service.contract = contract;
  return service;
}

function readMethods(value: unknown, path: string, problems: Problems): string[] | null {
  if (value === undefined || value === null) return null;
  const list = typeof value === "string" ? value.split(/[\s,]+/).filter(Boolean) : value;
  if (!Array.isArray(list) || list.some((m) => typeof m !== "string")) {
    problems.add(path, "Expected a method or a list of methods (GET, POST).");
    return null;
  }
  const methods = list as string[];
  const problem = validateHostingMethods(methods);
  if (problem) {
    problems.add(path, problem);
    return null;
  }
  return methods;
}

function readRoute(
  value: unknown,
  path: string,
  problems: Problems,
  serviceNames: ReadonlySet<string> | null,
): RouteConfig | null {
  if (!isPlain(value)) {
    problems.add(path, `Expected a mapping, found ${typeName(value)}.`);
    return null;
  }
  problems.unknownKeys(value, ROUTE_KEYS, path);
  const routePath = readString(value.path, childPath(path, "path"), problems);
  if (routePath === null) {
    if (value.path === undefined || value.path === null)
      problems.add(childPath(path, "path"), "A route needs a path.");
  } else {
    const pathProblem = validateHostingPath(routePath);
    if (pathProblem) problems.add(childPath(path, "path"), pathProblem);
  }
  const host = readString(value.host, childPath(path, "host"), problems);
  if (host !== null) {
    const hostProblem = validateHostingHost(host);
    if (hostProblem) problems.add(childPath(path, "host"), hostProblem);
  }
  const service = readString(value.service, childPath(path, "service"), problems);
  if (service === null) {
    if (value.service === undefined || value.service === null) {
      problems.add(childPath(path, "service"), "A route needs a service.");
    }
  } else if (serviceNames && !serviceNames.has(service)) {
    problems.add(childPath(path, "service"), `No service named "${service}" under services.`);
  }
  const route: RouteConfig = {
    path: routePath ?? "",
    host,
    methods: readMethods(value.methods, childPath(path, "methods"), problems),
    service: service ?? "",
    on: readPlacementRef(value.on, childPath(path, "on"), problems, true),
    weight: readInt(value.weight, childPath(path, "weight"), problems, { min: 0, max: 100 }),
    fallback: readPlacementRef(value.fallback, childPath(path, "fallback"), problems, false),
  };
  const websockets = readBool(value.websockets, childPath(path, "websockets"), problems);
  if (websockets !== null) route.websockets = websockets;
  const streaming = readBool(value.streaming, childPath(path, "streaming"), problems);
  if (streaming !== null) route.streaming = streaming;
  return route;
}

function readDatabase(value: unknown, path: string, problems: Problems): DatabaseConfig | null {
  if (!isPlain(value)) {
    problems.add(path, `Expected a mapping with a kind, found ${typeName(value)}.`);
    return null;
  }
  problems.unknownKeys(value, DATABASE_KEYS, path);
  const kind = readEnum<HostingDatabaseKind>(
    value.kind,
    HOSTING_DATABASE_KINDS,
    childPath(path, "kind"),
    problems,
  );
  if (kind === null && (value.kind === undefined || value.kind === null)) {
    problems.add(
      childPath(path, "kind"),
      `A database needs a kind: ${HOSTING_DATABASE_KINDS.join(", ")}.`,
    );
  }
  const source = readEnum<HostingDatabaseSource>(
    value.source,
    HOSTING_DATABASE_SOURCES,
    childPath(path, "source"),
    problems,
  );
  const env = readString(value.env, childPath(path, "env"), problems);
  if (env !== null) {
    const envProblem = validateHostingVariableName(env);
    if (envProblem) problems.add(childPath(path, "env"), envProblem);
  }
  return kind === null ? null : { kind, source, env };
}

/** Never throws: a broken document is `config: null` with its problems. */
export function parseHostingAppConfig(yaml: string): {
  config: HostingAppConfig | null;
  problems: HostingConfigProblem[];
} {
  const problems = new Problems();
  const lineCounter = new LineCounter();
  let root: unknown;
  try {
    const documents = parseAllDocuments(yaml, { lineCounter, prettyErrors: false });
    const list = Array.isArray(documents) ? documents : [documents];
    if (list.length > 1) {
      problems.add("", "The file holds more than one YAML document; keep one.");
      return { config: null, problems: problems.list };
    }
    const doc = list[0];
    if (!doc) {
      problems.add("", "The file is empty; it needs at least a services: section.");
      return { config: null, problems: problems.list };
    }
    for (const error of doc.errors) {
      const pos = lineCounter.linePos(error.pos[0]);
      problems.add(`line ${pos.line}`, error.message.split("\n")[0] ?? error.message);
    }
    if (problems.list.length > 0) return { config: null, problems: problems.list };
    root = doc.toJS({ maxAliasCount: 100 });
  } catch (error) {
    problems.add("", error instanceof Error ? error.message : String(error));
    return { config: null, problems: problems.list };
  }

  if (root === null || root === undefined) {
    problems.add("", "The file is empty; it needs at least a services: section.");
    return { config: null, problems: problems.list };
  }
  if (!isPlain(root)) {
    problems.add(
      "",
      `The file should be a mapping (location:, services:, routes:), found ${typeName(root)}.`,
    );
    return { config: null, problems: problems.list };
  }
  problems.unknownKeys(root, TOP_KEYS, "");

  const location = readLocation(root.location, "location", problems);
  const jurisdiction = readJurisdiction(root.jurisdiction, "jurisdiction", problems);

  const services: Record<string, ServiceConfig> = {};
  let serviceNames: Set<string> | null = new Set();
  if (root.services === undefined || root.services === null) {
    problems.add("services", "At least one service is needed.");
  } else if (!isPlain(root.services)) {
    problems.add(
      "services",
      `Expected a mapping of service names, found ${typeName(root.services)}.`,
    );
    serviceNames = null;
  } else {
    const entries = Object.entries(root.services);
    if (entries.length === 0) problems.add("services", "At least one service is needed.");
    for (const [name, value] of entries) {
      const path = childPath("services", name);
      const nameProblem = validateHostingServiceName(name);
      if (nameProblem) problems.add(path, `Service name "${name}": ${nameProblem}`);
      services[name] = readService(value, path, problems);
      serviceNames.add(name);
    }
  }

  const routes: RouteConfig[] = [];
  if (root.routes !== undefined && root.routes !== null) {
    if (!Array.isArray(root.routes)) {
      problems.add("routes", `Expected a list of routes, found ${typeName(root.routes)}.`);
    } else {
      // Entries sharing host, path and methods are one weighted route.
      const groups = new Map<string, { index: number; route: RouteConfig }[]>();
      root.routes.forEach((value, index) => {
        const path = `routes[${index}]`;
        const route = readRoute(value, path, problems, serviceNames);
        if (!route) return;
        routes.push(route);
        if (route.path) {
          const key = hostingRouteKey({
            host: route.host,
            path: route.path,
            methods: route.methods,
          });
          const group = groups.get(key) ?? [];
          for (const other of group) {
            if (other.route.weight === null || route.weight === null) {
              problems.add(
                path,
                `Same host, path and methods as routes[${other.index}]; give every entry of a weighted split a weight, or merge them.`,
              );
              break;
            }
            if (other.route.service === route.service && other.route.on === route.on) {
              problems.add(
                path,
                `Same service and placement as routes[${other.index}]; merge their weights.`,
              );
              break;
            }
          }
          group.push({ index, route });
          groups.set(key, group);
        }
        const service = route.service ? services[route.service] : undefined;
        if (service && (service.shape === "worker" || service.shape === "cron")) {
          problems.add(
            `${path}.service`,
            `${route.service} is a ${service.shape} service and serves no HTTP.`,
          );
        }
      });
      for (const [key, group] of groups) {
        if (group.length < 2) continue;
        const total = group.reduce((sum, entry) => sum + (entry.route.weight ?? 0), 0);
        const first = group[0] as { index: number };
        if (total === 0)
          problems.add(`routes[${first.index}].weight`, `The weights of ${key} add up to zero.`);
      }
    }
  }

  const databases: Record<string, DatabaseConfig> = {};
  if (root.databases !== undefined && root.databases !== null) {
    if (!isPlain(root.databases)) {
      problems.add(
        "databases",
        `Expected a mapping of database names, found ${typeName(root.databases)}.`,
      );
    } else {
      for (const [name, value] of Object.entries(root.databases)) {
        const path = childPath("databases", name);
        const nameProblem = validateHostingSlug(name);
        if (nameProblem) problems.add(path, `Database name "${name}": ${nameProblem}`);
        const database = readDatabase(value, path, problems);
        if (database) databases[name] = database;
      }
    }
  }

  if (problems.list.length > 0) return { config: null, problems: problems.list };
  return { config: { location, jurisdiction, services, routes, databases }, problems: [] };
}

/** Drop null and undefined values, keeping key order. */
function compact(value: Plain): Plain {
  const out: Plain = {};
  for (const [key, v] of Object.entries(value)) if (v !== null && v !== undefined) out[key] = v;
  return out;
}

/**
 * The document for a config, which parses back to the same config. Keys come
 * in the order the comment at the top of this file shows, and absent values
 * are left out.
 */
export function serializeHostingAppConfig(config: HostingAppConfig): string {
  const services: Plain = {};
  for (const [name, service] of Object.entries(config.services)) {
    const scaling = service.scaling
      ? compact({
          policy: service.scaling.policy,
          min: service.scaling.minInstances,
          max: service.scaling.maxInstances,
          concurrency: service.scaling.targetConcurrency,
          memory: service.scaling.memoryMb,
          cpus: service.scaling.cpus,
        })
      : null;
    services[name] = compact({
      build: service.build,
      shape: service.shape,
      command: service.command,
      start: service.start,
      outputDir: service.outputDir,
      dockerfile: service.dockerfile,
      port: service.port,
      healthCheck: service.healthCheck,
      schedule: service.schedule,
      scaling: scaling && Object.keys(scaling).length > 0 ? scaling : null,
      on: service.on,
      location: service.location,
      migrate: service.migrate,
      contract: service.contract,
    });
  }
  const routes = config.routes.map((route) =>
    compact({
      path: route.path,
      host: route.host,
      methods: route.methods ? [...route.methods] : null,
      service: route.service,
      on: route.on,
      weight: route.weight,
      fallback: route.fallback,
      websockets: route.websockets,
      streaming: route.streaming,
    }),
  );
  const databases: Plain = {};
  for (const [name, database] of Object.entries(config.databases)) {
    databases[name] = compact({ kind: database.kind, source: database.source, env: database.env });
  }
  const doc = compact({
    location: config.location,
    jurisdiction: config.jurisdiction,
    services,
    routes: routes.length > 0 ? routes : null,
    databases: Object.keys(databases).length > 0 ? databases : null,
  });
  return stringify(doc, { lineWidth: 0, flowCollectionPadding: false });
}

function locationId(location: HostingLocation | null): string | null {
  if (!location) return null;
  return location.kind === "metro" ? location.metro : location.area;
}

function placementRef(
  placement: HostingPlacement,
  accountNames: Readonly<Record<string, string>>,
): string | null {
  if (placement.kind === "infrawrench") return null;
  return `${accountNames[placement.accountId] ?? placement.accountId}/${placement.target}`;
}

/**
 * The scaling fields that differ from the shape's default; null when none
 * does, so an exported file only says what the team chose.
 */
function scalingDelta(
  shape: HostingServiceShape,
  scaling: HostingScaling,
): Partial<HostingScaling> | null {
  const base = defaultHostingScaling(shape);
  const out: Partial<HostingScaling> = {};
  if (scaling.policy !== base.policy) out.policy = scaling.policy;
  if (scaling.minInstances !== base.minInstances) out.minInstances = scaling.minInstances;
  if (scaling.maxInstances !== base.maxInstances) out.maxInstances = scaling.maxInstances;
  if (scaling.targetConcurrency !== base.targetConcurrency)
    out.targetConcurrency = scaling.targetConcurrency;
  if (scaling.memoryMb !== base.memoryMb) out.memoryMb = scaling.memoryMb;
  if (scaling.cpus !== base.cpus) out.cpus = scaling.cpus;
  if (out.policy !== undefined && out.minInstances === undefined)
    out.minInstances = scaling.minInstances;
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * A project as it stands, as an app.yml (for export and for "edit as code").
 *
 * Routes are the environment's, in their `order`; a route with several
 * targets becomes one entry per target, each with its weight. A placement in
 * a connected account is written `<account name>/<target>` from
 * `accountNames` (the account id when it has no name there), ours is left
 * out, and a fallback to ours is `infrawrench`. Scaling lists only what
 * differs from the shape's default. A database's `env` is not on the model,
 * so it is left out.
 */
export function hostingAppConfigFromProject(input: {
  project: HostingProject;
  services: readonly HostingService[];
  environment: HostingEnvironment;
  routes: readonly HostingRoute[];
  databases: readonly HostingDatabase[];
  /** Account id to the name a route's `on:` uses. */
  accountNames: Readonly<Record<string, string>>;
}): HostingAppConfig {
  const names = input.accountNames;
  const services: Record<string, ServiceConfig> = {};
  const serviceNames = new Map<string, string>();
  for (const service of [...input.services].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    serviceNames.set(service.id, service.name);
    services[service.name] = {
      build: service.build.path || ".",
      shape: service.shape,
      command: service.build.command ?? null,
      start: service.build.start ?? null,
      outputDir: service.build.outputDir ?? null,
      dockerfile: service.build.dockerfile ?? null,
      port: service.port,
      healthCheck: service.healthCheck?.path ?? null,
      schedule: service.schedule,
      scaling: scalingDelta(service.shape, service.scaling),
      on: placementRef(service.placement, names),
      location: locationId(service.location),
    };
  }

  const routes: RouteConfig[] = [];
  const ordered = input.routes
    .filter((r) => r.environmentId === input.environment.id)
    .sort((a, b) => a.order - b.order);
  for (const route of ordered) {
    for (const target of route.targets) {
      const entry: RouteConfig = {
        path: route.path,
        host: route.host,
        methods: route.methods ? [...route.methods] : null,
        service: serviceNames.get(target.serviceId) ?? target.serviceId,
        on: placementRef(target.placement, names),
        weight: route.targets.length > 1 ? target.weight : null,
        fallback: route.fallback ? (placementRef(route.fallback, names) ?? HOSTING_OURS) : null,
      };
      if (route.requirements?.websockets) entry.websockets = true;
      if (route.requirements?.streaming) entry.streaming = true;
      routes.push(entry);
    }
  }

  const databases: Record<string, DatabaseConfig> = {};
  for (const database of [...input.databases].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    databases[database.name] = { kind: database.kind, source: database.source, env: null };
  }

  return {
    location: locationId(input.environment.location),
    jurisdiction: input.environment.location.jurisdiction,
    services,
    routes,
    databases,
  };
}
