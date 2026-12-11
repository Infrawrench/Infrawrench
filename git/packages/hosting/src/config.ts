/**
 * `.infrawrench/deploy.yml` specification, parser, validator, and serializer.
 *
 * Pure module: uses only `yaml` and `@infrawrench/client-core` so it runs in
 * Cloudflare Workers, Node, and browser UI editors alike.
 */
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import {
  HOSTING_PREVIEW_PROTECTIONS,
  HOSTING_RUNTIMES,
  type HostingPreviewProtection,
  type HostingRuntime,
} from "@infrawrench/client-core";

export interface DeployBuildConfig {
  readonly install?: string;
  readonly command: string;
  readonly output: string;
  readonly workerEntry?: string;
  readonly lambdaEntry?: string;
  readonly dockerfile?: string;
  readonly nodeVersion?: string;
  readonly env?: Readonly<Record<string, string>>;
}

export interface DeployDurableObjectBinding {
  /** Worker env binding name (e.g. `CHAT_ROOM`, `COUNTER`). */
  readonly binding: string;
  /** Exported Durable Object class name in the Worker bundle. */
  readonly className: string;
  /** Storage backend used when synthesizing an initial migration (defaults to `"sqlite"`). */
  readonly storage?: "sqlite" | "kv";
  /** Optional external Worker script name when referencing a Durable Object hosted elsewhere. */
  readonly scriptName?: string;
}

export interface DeployDurableObjectMigration {
  readonly tag: string;
  readonly newClasses?: readonly string[];
  readonly newSqliteClasses?: readonly string[];
  readonly renamedClasses?: ReadonlyArray<{ readonly from: string; readonly to: string }>;
  readonly deletedClasses?: readonly string[];
  readonly transferredClasses?: ReadonlyArray<{
    readonly from: string;
    readonly fromScript: string;
    readonly to: string;
  }>;
}

export interface DeployEdgeConfig {
  readonly compatibilityDate?: string;
  readonly compatibilityFlags?: readonly string[];
  readonly routes?: readonly string[];
  readonly assetsDir?: string;
  readonly durableObjects?: ReadonlyArray<DeployDurableObjectBinding>;
  readonly migrations?: ReadonlyArray<DeployDurableObjectMigration>;
}

export interface DeployLambdaConfig {
  readonly enabled: boolean;
  readonly runtime?: "nodejs22" | "python3.12" | "java21" | "dotnet8" | "container";
  readonly snapStart: boolean;
  readonly memoryMb?: number;
  readonly timeoutSeconds?: number;
  readonly maxConcurrency?: number;
  /** Route prefixes or glob patterns routed to AWS Lambda SnapStart instead of the edge Worker. */
  readonly nativeRoutes: readonly string[];
  /** Native modules detected that require the Lambda SnapStart fallback. */
  readonly nativeModules?: readonly string[];
  /** Optional custom OCI image reference in the Ombud container registry. */
  readonly containerImage?: string;
}

export interface DeployHyperdriveConfig {
  readonly enabled: boolean;
  readonly binding: string;
  readonly caching: boolean;
  readonly maxAgeSeconds?: number;
}

export interface DeployMigrationConfig {
  readonly command?: string;
  readonly directory?: string;
  readonly lockTimeoutSeconds?: number;
  readonly runOnPreview: boolean;
}

export interface DeployDatabaseConfig {
  readonly name?: string;
  readonly provider: "neon" | "external";
  readonly pgVersion?: number;
  readonly region?: string;
  /** Secret name carrying an external Postgres/MySQL URL when provider is "external". */
  readonly connectionSecret?: string;
  readonly hyperdrive: DeployHyperdriveConfig;
  readonly migrations?: DeployMigrationConfig;
}

export interface DeploySkewProtectionConfig {
  readonly enabled: boolean;
  readonly maxAgeSeconds: number;
  readonly retainedVersions: number;
  readonly cookieName: string;
  readonly headerName: string;
}

export interface DeployPreviewsConfig {
  readonly enabled: boolean;
  readonly protection: HostingPreviewProtection;
  readonly branchDatabase: boolean;
  readonly ttlHours?: number;
}

export interface DeployAutoDeployConfig {
  readonly production: boolean;
  readonly previews: boolean;
  readonly ignoreBranches?: readonly string[];
}

export interface DeployConfig {
  readonly version: 1;
  readonly framework?: string;
  readonly runtime: HostingRuntime;
  readonly build: DeployBuildConfig;
  readonly edge?: DeployEdgeConfig;
  readonly lambda?: DeployLambdaConfig;
  readonly database?: DeployDatabaseConfig;
  /** Additional Hyperdrive-connected external or Neon databases. */
  readonly databases?: ReadonlyArray<DeployDatabaseConfig>;
  readonly skewProtection: DeploySkewProtectionConfig;
  readonly previews: DeployPreviewsConfig;
  readonly autoDeploy: DeployAutoDeployConfig;
  readonly domains?: readonly string[];
}

export class DeployConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeployConfigError";
  }
}

export const DEFAULT_SKEW_PROTECTION: DeploySkewProtectionConfig = {
  enabled: true,
  maxAgeSeconds: 86_400,
  retainedVersions: 10,
  cookieName: "__ombud_dpl",
  headerName: "x-ombud-deployment-id",
};

export const DEFAULT_PREVIEWS_CONFIG: DeployPreviewsConfig = {
  enabled: true,
  protection: "auto",
  branchDatabase: true,
};

export const DEFAULT_AUTO_DEPLOY_CONFIG: DeployAutoDeployConfig = {
  production: true,
  previews: true,
};

const BINDING_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const CLASS_NAME_RE = /^[A-Za-z_$][A-Za-z0-9_$]{0,127}$/;
const HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asOptionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new DeployConfigError(`${field} must be a string`);
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asStringArray(value: unknown, field: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) {
    throw new DeployConfigError(`${field} must be an array of strings`);
  }
  return value.map((v) => v.trim()).filter(Boolean);
}

function asPositiveInt(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new DeployConfigError(`${field} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function parseDurableObjectBinding(raw: unknown, field: string): DeployDurableObjectBinding {
  if (!isRecord(raw)) throw new DeployConfigError(`${field} must be an object`);
  const binding = asOptionalString(raw["binding"] ?? raw["name"], `${field}.binding`);
  if (!binding) throw new DeployConfigError(`${field}.binding is required`);
  if (!BINDING_RE.test(binding)) {
    throw new DeployConfigError(`${field}.binding must be UPPER_SNAKE_CASE (got ${binding})`);
  }
  const className = asOptionalString(raw["className"] ?? raw["class_name"], `${field}.className`);
  if (!className) throw new DeployConfigError(`${field}.className is required`);
  if (!CLASS_NAME_RE.test(className)) {
    throw new DeployConfigError(
      `${field}.className must be a valid JavaScript class identifier (got ${className})`,
    );
  }
  const storageRaw = asOptionalString(raw["storage"], `${field}.storage`);
  if (storageRaw !== undefined && storageRaw !== "sqlite" && storageRaw !== "kv") {
    throw new DeployConfigError(`${field}.storage must be "sqlite" or "kv" (got ${storageRaw})`);
  }
  const scriptName = asOptionalString(
    raw["scriptName"] ?? raw["script_name"],
    `${field}.scriptName`,
  );
  return {
    binding,
    className,
    ...(storageRaw !== undefined ? { storage: storageRaw } : {}),
    ...(scriptName !== undefined ? { scriptName } : {}),
  };
}

function asClassNameList(value: unknown, field: string): string[] | undefined {
  const arr = asStringArray(value, field);
  if (!arr || arr.length === 0) return undefined;
  for (const cls of arr) {
    if (!CLASS_NAME_RE.test(cls)) {
      throw new DeployConfigError(`${field} contains invalid class identifier: ${cls}`);
    }
  }
  return arr;
}

function parseDurableObjectMigration(raw: unknown, field: string): DeployDurableObjectMigration {
  if (!isRecord(raw)) throw new DeployConfigError(`${field} must be an object`);
  const tag = asOptionalString(raw["tag"], `${field}.tag`);
  if (!tag) throw new DeployConfigError(`${field}.tag is required`);

  const newClasses = asClassNameList(
    raw["newClasses"] ?? raw["new_classes"],
    `${field}.newClasses`,
  );
  const newSqliteClasses = asClassNameList(
    raw["newSqliteClasses"] ?? raw["new_sqlite_classes"],
    `${field}.newSqliteClasses`,
  );
  const deletedClasses = asClassNameList(
    raw["deletedClasses"] ?? raw["deleted_classes"],
    `${field}.deletedClasses`,
  );

  let renamedClasses: Array<{ readonly from: string; readonly to: string }> | undefined;
  const rawRenamed = raw["renamedClasses"] ?? raw["renamed_classes"];
  if (rawRenamed !== undefined && rawRenamed !== null) {
    if (!Array.isArray(rawRenamed)) {
      throw new DeployConfigError(`${field}.renamedClasses must be an array`);
    }
    renamedClasses = rawRenamed.map((entry, idx) => {
      if (!isRecord(entry)) {
        throw new DeployConfigError(`${field}.renamedClasses[${idx}] must be an object`);
      }
      const from = asOptionalString(entry["from"], `${field}.renamedClasses[${idx}].from`);
      const to = asOptionalString(entry["to"], `${field}.renamedClasses[${idx}].to`);
      if (!from || !CLASS_NAME_RE.test(from)) {
        throw new DeployConfigError(`${field}.renamedClasses[${idx}].from must be a class name`);
      }
      if (!to || !CLASS_NAME_RE.test(to)) {
        throw new DeployConfigError(`${field}.renamedClasses[${idx}].to must be a class name`);
      }
      return { from, to };
    });
    if (renamedClasses.length === 0) renamedClasses = undefined;
  }

  let transferredClasses:
    Array<{ readonly from: string; readonly fromScript: string; readonly to: string }> | undefined;
  const rawTransferred = raw["transferredClasses"] ?? raw["transferred_classes"];
  if (rawTransferred !== undefined && rawTransferred !== null) {
    if (!Array.isArray(rawTransferred)) {
      throw new DeployConfigError(`${field}.transferredClasses must be an array`);
    }
    transferredClasses = rawTransferred.map((entry, idx) => {
      if (!isRecord(entry)) {
        throw new DeployConfigError(`${field}.transferredClasses[${idx}] must be an object`);
      }
      const from = asOptionalString(entry["from"], `${field}.transferredClasses[${idx}].from`);
      const fromScript = asOptionalString(
        entry["fromScript"] ?? entry["from_script"],
        `${field}.transferredClasses[${idx}].fromScript`,
      );
      const to = asOptionalString(entry["to"], `${field}.transferredClasses[${idx}].to`);
      if (!from || !CLASS_NAME_RE.test(from)) {
        throw new DeployConfigError(
          `${field}.transferredClasses[${idx}].from must be a class name`,
        );
      }
      if (!fromScript) {
        throw new DeployConfigError(`${field}.transferredClasses[${idx}].fromScript is required`);
      }
      if (!to || !CLASS_NAME_RE.test(to)) {
        throw new DeployConfigError(`${field}.transferredClasses[${idx}].to must be a class name`);
      }
      return { from, fromScript, to };
    });
    if (transferredClasses.length === 0) transferredClasses = undefined;
  }

  return {
    tag,
    ...(newClasses ? { newClasses } : {}),
    ...(newSqliteClasses ? { newSqliteClasses } : {}),
    ...(renamedClasses ? { renamedClasses } : {}),
    ...(deletedClasses ? { deletedClasses } : {}),
    ...(transferredClasses ? { transferredClasses } : {}),
  };
}

function parseHyperdrive(raw: unknown, field: string): DeployHyperdriveConfig {
  if (raw === undefined || raw === null || raw === true) {
    return { enabled: true, binding: "HYPERDRIVE", caching: true };
  }
  if (raw === false) {
    return { enabled: false, binding: "HYPERDRIVE", caching: false };
  }
  if (!isRecord(raw)) {
    throw new DeployConfigError(`${field} must be a boolean or object`);
  }
  const enabled = raw["enabled"] === undefined ? true : Boolean(raw["enabled"]);
  const binding = asOptionalString(raw["binding"], `${field}.binding`) ?? "HYPERDRIVE";
  if (!BINDING_RE.test(binding)) {
    throw new DeployConfigError(`${field}.binding must be UPPER_SNAKE_CASE (got ${binding})`);
  }
  const caching = raw["caching"] === undefined ? true : Boolean(raw["caching"]);
  const maxAgeSeconds = asPositiveInt(raw["maxAgeSeconds"], `${field}.maxAgeSeconds`, 1, 3600);
  return {
    enabled,
    binding,
    caching,
    ...(maxAgeSeconds !== undefined ? { maxAgeSeconds } : {}),
  };
}

function parseDatabase(raw: unknown, field: string): DeployDatabaseConfig {
  if (!isRecord(raw)) throw new DeployConfigError(`${field} must be an object`);
  const providerRaw = asOptionalString(raw["provider"], `${field}.provider`) ?? "neon";
  if (providerRaw !== "neon" && providerRaw !== "external") {
    throw new DeployConfigError(`${field}.provider must be "neon" or "external"`);
  }
  const name = asOptionalString(raw["name"], `${field}.name`);
  const pgVersion = asPositiveInt(raw["pgVersion"], `${field}.pgVersion`, 14, 18);
  const region = asOptionalString(raw["region"], `${field}.region`);
  const connectionSecret = asOptionalString(raw["connectionSecret"], `${field}.connectionSecret`);
  if (providerRaw === "external" && !connectionSecret) {
    throw new DeployConfigError(
      `${field}.connectionSecret is required when provider is "external"`,
    );
  }
  const hyperdrive = parseHyperdrive(raw["hyperdrive"], `${field}.hyperdrive`);
  let migrations: DeployMigrationConfig | undefined;
  if (raw["migrations"] !== undefined && raw["migrations"] !== null) {
    if (!isRecord(raw["migrations"])) {
      throw new DeployConfigError(`${field}.migrations must be an object`);
    }
    const m = raw["migrations"];
    const command = asOptionalString(m["command"], `${field}.migrations.command`);
    const directory = asOptionalString(m["directory"], `${field}.migrations.directory`);
    const lockTimeoutSeconds = asPositiveInt(
      m["lockTimeoutSeconds"],
      `${field}.migrations.lockTimeoutSeconds`,
      5,
      600,
    );
    const runOnPreview = m["runOnPreview"] === undefined ? true : Boolean(m["runOnPreview"]);
    migrations = {
      ...(command ? { command } : {}),
      ...(directory ? { directory } : {}),
      ...(lockTimeoutSeconds !== undefined ? { lockTimeoutSeconds } : {}),
      runOnPreview,
    };
  }
  return {
    ...(name ? { name } : {}),
    provider: providerRaw,
    ...(pgVersion !== undefined ? { pgVersion } : {}),
    ...(region ? { region } : {}),
    ...(connectionSecret ? { connectionSecret } : {}),
    hyperdrive,
    ...(migrations ? { migrations } : {}),
  };
}

/** Parse and strictly validate `.infrawrench/deploy.yml` YAML text. */
export function parseDeployConfig(yamlText: string): DeployConfig {
  let doc: unknown;
  try {
    doc = parseYaml(yamlText);
  } catch (err) {
    throw new DeployConfigError(
      `Invalid YAML in deploy config: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!isRecord(doc)) {
    throw new DeployConfigError("Deploy config must be a YAML mapping");
  }
  const version = doc["version"] ?? 1;
  if (version !== 1) {
    throw new DeployConfigError(
      `Unsupported deploy config version: ${String(version)} (expected 1)`,
    );
  }
  const runtimeRaw = asOptionalString(doc["runtime"], "runtime") ?? "worker";
  if (!(HOSTING_RUNTIMES as readonly string[]).includes(runtimeRaw)) {
    throw new DeployConfigError(
      `runtime must be one of ${HOSTING_RUNTIMES.join(", ")} (got ${runtimeRaw})`,
    );
  }
  const runtime = runtimeRaw as HostingRuntime;

  const rawBuild = doc["build"];
  if (!isRecord(rawBuild)) {
    throw new DeployConfigError("build section is required");
  }
  const command = asOptionalString(rawBuild["command"], "build.command") ?? "";
  const output = asOptionalString(rawBuild["output"], "build.output");
  if (!output) {
    throw new DeployConfigError("build.output is required");
  }
  if (output.includes("..") || output.startsWith("/")) {
    throw new DeployConfigError("build.output must be a relative path inside the repository");
  }
  let buildEnv: Record<string, string> | undefined;
  if (rawBuild["env"] !== undefined && rawBuild["env"] !== null) {
    if (!isRecord(rawBuild["env"]))
      throw new DeployConfigError("build.env must be a key-value map");
    buildEnv = {};
    for (const [k, v] of Object.entries(rawBuild["env"])) {
      if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") {
        throw new DeployConfigError(`build.env.${k} must be a scalar value`);
      }
      buildEnv[k] = String(v);
    }
  }
  const install = asOptionalString(rawBuild["install"], "build.install");
  const workerEntry = asOptionalString(rawBuild["workerEntry"], "build.workerEntry");
  const lambdaEntry = asOptionalString(rawBuild["lambdaEntry"], "build.lambdaEntry");
  const dockerfile = asOptionalString(rawBuild["dockerfile"], "build.dockerfile");
  const nodeVersion = asOptionalString(rawBuild["nodeVersion"], "build.nodeVersion");
  const build: DeployBuildConfig = {
    ...(install !== undefined ? { install } : {}),
    command,
    output,
    ...(workerEntry !== undefined ? { workerEntry } : {}),
    ...(lambdaEntry !== undefined ? { lambdaEntry } : {}),
    ...(dockerfile !== undefined ? { dockerfile } : {}),
    ...(nodeVersion !== undefined ? { nodeVersion } : {}),
    ...(buildEnv ? { env: buildEnv } : {}),
  };

  let edge: DeployEdgeConfig | undefined;
  if (doc["edge"] !== undefined && doc["edge"] !== null) {
    if (!isRecord(doc["edge"])) throw new DeployConfigError("edge must be an object");
    const e = doc["edge"];
    const compatibilityDate = asOptionalString(e["compatibilityDate"], "edge.compatibilityDate");
    const compatibilityFlags = asStringArray(e["compatibilityFlags"], "edge.compatibilityFlags");
    const routes = asStringArray(e["routes"], "edge.routes");
    const assetsDir = asOptionalString(e["assetsDir"], "edge.assetsDir");

    let durableObjects: DeployDurableObjectBinding[] | undefined;
    if (e["durableObjects"] !== undefined && e["durableObjects"] !== null) {
      if (!Array.isArray(e["durableObjects"])) {
        throw new DeployConfigError("edge.durableObjects must be an array");
      }
      durableObjects = e["durableObjects"].map((item, idx) =>
        parseDurableObjectBinding(item, `edge.durableObjects[${idx}]`),
      );
      const seenBindings = new Set<string>();
      for (const b of durableObjects) {
        if (seenBindings.has(b.binding)) {
          throw new DeployConfigError(`Duplicate edge.durableObjects binding: ${b.binding}`);
        }
        seenBindings.add(b.binding);
      }
      if (durableObjects.length === 0) durableObjects = undefined;
    }

    let migrations: DeployDurableObjectMigration[] | undefined;
    if (e["migrations"] !== undefined && e["migrations"] !== null) {
      if (!Array.isArray(e["migrations"])) {
        throw new DeployConfigError("edge.migrations must be an array");
      }
      migrations = e["migrations"].map((item, idx) =>
        parseDurableObjectMigration(item, `edge.migrations[${idx}]`),
      );
      const seenTags = new Set<string>();
      for (const m of migrations) {
        if (seenTags.has(m.tag)) {
          throw new DeployConfigError(`Duplicate edge.migrations tag: ${m.tag}`);
        }
        seenTags.add(m.tag);
      }
      if (migrations.length === 0) migrations = undefined;
    }

    edge = {
      ...(compatibilityDate !== undefined ? { compatibilityDate } : {}),
      ...(compatibilityFlags !== undefined ? { compatibilityFlags } : {}),
      ...(routes !== undefined ? { routes } : {}),
      ...(assetsDir !== undefined ? { assetsDir } : {}),
      ...(durableObjects ? { durableObjects } : {}),
      ...(migrations ? { migrations } : {}),
    };
  }

  let lambda: DeployLambdaConfig | undefined;
  if (doc["lambda"] !== undefined && doc["lambda"] !== null) {
    if (!isRecord(doc["lambda"])) throw new DeployConfigError("lambda must be an object");
    const l = doc["lambda"];
    const enabled = l["enabled"] === undefined ? runtime === "hybrid" : Boolean(l["enabled"]);
    const snapStart = l["snapStart"] === undefined ? true : Boolean(l["snapStart"]);
    const nativeRoutes = asStringArray(l["nativeRoutes"], "lambda.nativeRoutes") ?? [];
    const nativeModules = asStringArray(l["nativeModules"], "lambda.nativeModules");
    const lambdaRuntime = asOptionalString(l["runtime"], "lambda.runtime");
    if (
      lambdaRuntime &&
      !["nodejs22", "python3.12", "java21", "dotnet8", "container"].includes(lambdaRuntime)
    ) {
      throw new DeployConfigError(`Unsupported lambda.runtime: ${lambdaRuntime}`);
    }
    const memoryMb = asPositiveInt(l["memoryMb"], "lambda.memoryMb", 128, 10240);
    const timeoutSeconds = asPositiveInt(l["timeoutSeconds"], "lambda.timeoutSeconds", 1, 900);
    const maxConcurrency = asPositiveInt(l["maxConcurrency"], "lambda.maxConcurrency", 1, 1000);
    const containerImage = asOptionalString(l["containerImage"], "lambda.containerImage");
    lambda = {
      enabled,
      runtime: (lambdaRuntime ?? "container") as NonNullable<DeployLambdaConfig["runtime"]>,
      snapStart,
      ...(memoryMb !== undefined ? { memoryMb } : {}),
      ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
      ...(maxConcurrency !== undefined ? { maxConcurrency } : {}),
      nativeRoutes,
      ...(nativeModules !== undefined ? { nativeModules } : {}),
      ...(containerImage !== undefined ? { containerImage } : {}),
    };
  } else if (runtime === "hybrid") {
    lambda = {
      enabled: true,
      runtime: "container",
      snapStart: true,
      nativeRoutes: ["/api/*"],
    };
  }

  const database =
    doc["database"] !== undefined && doc["database"] !== null
      ? parseDatabase(doc["database"], "database")
      : undefined;

  let databases: DeployDatabaseConfig[] | undefined;
  if (doc["databases"] !== undefined && doc["databases"] !== null) {
    if (!Array.isArray(doc["databases"])) {
      throw new DeployConfigError("databases must be an array");
    }
    databases = doc["databases"].map((item, idx) => parseDatabase(item, `databases[${idx}]`));
  }

  // Skew protection
  let skewProtection = DEFAULT_SKEW_PROTECTION;
  if (doc["skewProtection"] !== undefined && doc["skewProtection"] !== null) {
    if (typeof doc["skewProtection"] === "boolean") {
      skewProtection = { ...DEFAULT_SKEW_PROTECTION, enabled: doc["skewProtection"] };
    } else if (isRecord(doc["skewProtection"])) {
      const s = doc["skewProtection"];
      skewProtection = {
        enabled: s["enabled"] === undefined ? true : Boolean(s["enabled"]),
        maxAgeSeconds:
          asPositiveInt(s["maxAgeSeconds"], "skewProtection.maxAgeSeconds", 300, 604_800) ??
          DEFAULT_SKEW_PROTECTION.maxAgeSeconds,
        retainedVersions:
          asPositiveInt(s["retainedVersions"], "skewProtection.retainedVersions", 1, 50) ??
          DEFAULT_SKEW_PROTECTION.retainedVersions,
        cookieName:
          asOptionalString(s["cookieName"], "skewProtection.cookieName") ??
          DEFAULT_SKEW_PROTECTION.cookieName,
        headerName: (
          asOptionalString(s["headerName"], "skewProtection.headerName") ??
          DEFAULT_SKEW_PROTECTION.headerName
        ).toLowerCase(),
      };
    } else {
      throw new DeployConfigError("skewProtection must be a boolean or object");
    }
  }

  // Previews
  let previews = DEFAULT_PREVIEWS_CONFIG;
  if (doc["previews"] !== undefined && doc["previews"] !== null) {
    if (typeof doc["previews"] === "boolean") {
      previews = { ...DEFAULT_PREVIEWS_CONFIG, enabled: doc["previews"] };
    } else if (isRecord(doc["previews"])) {
      const p = doc["previews"];
      const protectionRaw =
        asOptionalString(p["protection"], "previews.protection") ??
        DEFAULT_PREVIEWS_CONFIG.protection;
      if (!(HOSTING_PREVIEW_PROTECTIONS as readonly string[]).includes(protectionRaw)) {
        throw new DeployConfigError(
          `previews.protection must be one of ${HOSTING_PREVIEW_PROTECTIONS.join(", ")}`,
        );
      }
      const ttlHours = asPositiveInt(p["ttlHours"], "previews.ttlHours", 1, 720);
      previews = {
        enabled: p["enabled"] === undefined ? true : Boolean(p["enabled"]),
        protection: protectionRaw as HostingPreviewProtection,
        branchDatabase: p["branchDatabase"] === undefined ? true : Boolean(p["branchDatabase"]),
        ...(ttlHours !== undefined ? { ttlHours } : {}),
      };
    } else {
      throw new DeployConfigError("previews must be a boolean or object");
    }
  }

  // Automated deployment triggers
  let autoDeploy = DEFAULT_AUTO_DEPLOY_CONFIG;
  if (doc["autoDeploy"] !== undefined && doc["autoDeploy"] !== null) {
    if (typeof doc["autoDeploy"] === "boolean") {
      autoDeploy = { production: doc["autoDeploy"], previews: doc["autoDeploy"] };
    } else if (isRecord(doc["autoDeploy"])) {
      const a = doc["autoDeploy"];
      const ignoreBranches = asStringArray(a["ignoreBranches"], "autoDeploy.ignoreBranches");
      autoDeploy = {
        production: a["production"] === undefined ? true : Boolean(a["production"]),
        previews: a["previews"] === undefined ? true : Boolean(a["previews"]),
        ...(ignoreBranches ? { ignoreBranches } : {}),
      };
    } else {
      throw new DeployConfigError("autoDeploy must be a boolean or object");
    }
  }

  const domains = asStringArray(doc["domains"], "domains");
  if (domains) {
    for (const host of domains) {
      if (!HOSTNAME_RE.test(host)) {
        throw new DeployConfigError(`Invalid custom domain hostname: ${host}`);
      }
    }
  }

  const framework = asOptionalString(doc["framework"], "framework");
  return {
    version: 1,
    ...(framework ? { framework } : {}),
    runtime,
    build,
    ...(edge ? { edge } : {}),
    ...(lambda ? { lambda } : {}),
    ...(database ? { database } : {}),
    ...(databases && databases.length > 0 ? { databases } : {}),
    skewProtection,
    previews,
    autoDeploy,
    ...(domains && domains.length > 0 ? { domains } : {}),
  };
}

/** Serialize a DeployConfig into clean, commented `.infrawrench/deploy.yml` YAML. */
export function serializeDeployConfig(config: DeployConfig): string {
  const header = [
    "# Ombud one-click hosting configuration (.infrawrench/deploy.yml)",
    "# Managed on Cloudflare Workers, Neon Postgres (with Hyperdrive), and AWS Lambda SnapStart.",
    "# Eject any compute or database target to your own Infrawrench accounts in Settings > Hosting.",
    "",
  ].join("\n");
  return `${header}${stringifyYaml(config, { lineWidth: 100 })}`;
}
