/**
 * Worker-compatible HTTP clients for the three hosting infrastructure layers:
 * 1. Cloudflare API: Workers for Platforms Dispatch Namespaces, Hyperdrive
 *    configs, and Cloudflare for SaaS Custom Hostnames.
 * 2. Neon API v2: projects, branches, autoscaling limits, consumption metrics,
 *    and Neon Serverless SQL-over-HTTP (`/sql`) for the in-settings SQL UI.
 * 3. AWS Lambda SnapStart API: pure WebCrypto AWS SigV4 requests for
 *    container-image functions with `SnapStart: { ApplyOn: "PublishedVersions" }`,
 *    version publishing, and skew-pinned aliases (`d-<shortId>`).
 *
 * Uses only WebCrypto + `fetch` (no `@aws-sdk/*` or `cloudflare` Node SDK) so
 * it stays inside the Ombud Worker's bundle and startup budgets.
 */

export class HostingProviderError extends Error {
  constructor(
    public readonly provider: "cloudflare" | "neon" | "aws",
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "HostingProviderError";
  }
}

// ---------------------------------------------------------------------------
// 1. Cloudflare API (Workers for Platforms, Hyperdrive, Cloudflare for SaaS)
// ---------------------------------------------------------------------------

export interface CloudflareHostingAuth {
  readonly apiToken: string;
  readonly accountId?: string | undefined;
  readonly saasZoneId?: string | undefined;
  readonly apiBaseUrl?: string | undefined;
}

export interface HyperdriveOriginInput {
  readonly scheme: "postgres" | "postgresql" | "mysql";
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
}

export interface WorkerModulePart {
  readonly name: string;
  readonly contentBase64: string;
  readonly contentType: string;
}

export interface WorkerStaticAssetFile {
  /** Leading-slash URL path, e.g. `/index.html` or `/assets/app.js`. */
  readonly path: string;
  readonly contentBase64: string;
  readonly size: number;
  readonly contentType: string;
}

export interface WorkerStaticAssetsInput {
  readonly files: ReadonlyArray<WorkerStaticAssetFile>;
  readonly binding?: string | undefined;
  readonly notFoundHandling?: "none" | "404-page" | "single-page-application" | undefined;
  readonly htmlHandling?:
    "auto-trailing-slash" | "force-trailing-slash" | "drop-trailing-slash" | "none" | undefined;
  readonly runWorkerFirst?: boolean | readonly string[] | undefined;
}

export interface WorkerDurableObjectBinding {
  /** Worker env binding name (e.g. `CHAT_ROOM`). */
  readonly name: string;
  /** Exported Durable Object class name (e.g. `ChatRoom`). */
  readonly className: string;
  /** Storage backend for auto-generated initial migrations when no explicit migrations are supplied. */
  readonly storage?: "sqlite" | "kv" | undefined;
  /** Optional external Worker script defining the class (omit for same-script DOs). */
  readonly scriptName?: string | undefined;
  /** Optional dispatch namespace for cross-script bindings inside Workers for Platforms. */
  readonly dispatchNamespace?: string | undefined;
  /** Optional explicit Durable Object namespace ID. */
  readonly namespaceId?: string | undefined;
  /** Optional legacy environment name. */
  readonly environment?: string | undefined;
}

export interface WorkerDurableObjectMigration {
  readonly tag: string;
  readonly newClasses?: readonly string[] | undefined;
  readonly newSqliteClasses?: readonly string[] | undefined;
  readonly renamedClasses?:
    ReadonlyArray<{ readonly from: string; readonly to: string }> | undefined;
  readonly deletedClasses?: readonly string[] | undefined;
  readonly transferredClasses?:
    | ReadonlyArray<{
        readonly from: string;
        readonly fromScript: string;
        readonly to: string;
      }>
    | undefined;
}

export interface WorkerMigrationStepPayload {
  readonly new_classes?: readonly string[];
  readonly new_sqlite_classes?: readonly string[];
  readonly renamed_classes?: ReadonlyArray<{ readonly from: string; readonly to: string }>;
  readonly deleted_classes?: readonly string[];
  readonly transferred_classes?: ReadonlyArray<{
    readonly from: string;
    readonly from_script: string;
    readonly to: string;
  }>;
}

export type WorkerMigrationsMetadata =
  | ({
      readonly old_tag?: string;
      readonly new_tag: string;
    } & WorkerMigrationStepPayload)
  | {
      readonly old_tag?: string;
      readonly new_tag: string;
      readonly steps: ReadonlyArray<WorkerMigrationStepPayload>;
    };

export interface WorkerScriptState {
  readonly exists: boolean;
  readonly migrationTag: string | null;
  readonly durableObjectClasses: readonly string[];
}

function toMigrationStepPayload(m: WorkerDurableObjectMigration): WorkerMigrationStepPayload {
  return {
    ...(m.newClasses && m.newClasses.length > 0 ? { new_classes: [...m.newClasses] } : {}),
    ...(m.newSqliteClasses && m.newSqliteClasses.length > 0
      ? { new_sqlite_classes: [...m.newSqliteClasses] }
      : {}),
    ...(m.renamedClasses && m.renamedClasses.length > 0
      ? { renamed_classes: m.renamedClasses.map((r) => ({ from: r.from, to: r.to })) }
      : {}),
    ...(m.deletedClasses && m.deletedClasses.length > 0
      ? { deleted_classes: [...m.deletedClasses] }
      : {}),
    ...(m.transferredClasses && m.transferredClasses.length > 0
      ? {
          transferred_classes: m.transferredClasses.map((t) => ({
            from: t.from,
            from_script: t.fromScript,
            to: t.to,
          })),
        }
      : {}),
  };
}

/**
 * Compute the Cloudflare Workers REST API `metadata.migrations` payload from an
 * ordered migration history and the remote script's current `migration_tag`.
 *
 * Returns `undefined` when all migrations up to the latest tag are already applied.
 */
export function buildWorkerMigrationsMetadata(
  migrations: ReadonlyArray<WorkerDurableObjectMigration>,
  currentTag: string | null,
  scriptName = "worker",
): WorkerMigrationsMetadata | undefined {
  if (migrations.length === 0) return undefined;

  let pending: ReadonlyArray<WorkerDurableObjectMigration>;
  if (currentTag === null) {
    pending = migrations;
  } else {
    const idx = migrations.findIndex((m) => m.tag === currentTag);
    if (idx === -1) {
      throw new HostingProviderError(
        "cloudflare",
        412,
        `Live Worker "${scriptName}" is at Durable Object migration tag "${currentTag}", which is missing from the configured migrations list. Preserve previously applied migration tags in order.`,
      );
    }
    pending = migrations.slice(idx + 1);
  }

  if (pending.length === 0) return undefined;

  const newTag = pending[pending.length - 1]!.tag;
  if (pending.length === 1) {
    return {
      ...(currentTag !== null ? { old_tag: currentTag } : {}),
      new_tag: newTag,
      ...toMigrationStepPayload(pending[0]!),
    };
  }
  return {
    ...(currentTag !== null ? { old_tag: currentTag } : {}),
    new_tag: newTag,
    steps: pending.map(toMigrationStepPayload),
  };
}

function shortDoTagHash(classes: readonly string[]): string {
  const input = [...classes].sort().join(",");
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36).padStart(6, "0").slice(0, 6);
}

/**
 * Synthesize an automatic initial or incremental Durable Object migration when
 * a Worker declares local Durable Object bindings without explicit `migrations`.
 */
export function buildAutoDurableObjectMigration(
  localBindings: ReadonlyArray<WorkerDurableObjectBinding>,
  existing: WorkerScriptState,
): WorkerMigrationsMetadata | undefined {
  const byClass = new Map<string, "sqlite" | "kv">();
  for (const b of localBindings) {
    if (b.scriptName || b.namespaceId) continue;
    if (!byClass.has(b.className)) {
      byClass.set(b.className, b.storage === "kv" ? "kv" : "sqlite");
    }
  }
  if (byClass.size === 0) return undefined;

  const existingClasses = new Set(existing.durableObjectClasses);
  const toAddSqlite: string[] = [];
  const toAddKv: string[] = [];

  for (const [className, storage] of byClass) {
    if (existing.migrationTag !== null && existingClasses.has(className)) continue;
    if (storage === "kv") toAddKv.push(className);
    else toAddSqlite.push(className);
  }

  if (toAddSqlite.length === 0 && toAddKv.length === 0) {
    return undefined;
  }

  const allClasses = [...byClass.keys()];
  const newTag =
    existing.migrationTag === null
      ? `ombud-do-${shortDoTagHash(allClasses)}`
      : `ombud-do-${shortDoTagHash([existing.migrationTag, ...toAddSqlite, ...toAddKv])}`;

  return {
    ...(existing.migrationTag !== null ? { old_tag: existing.migrationTag } : {}),
    new_tag: newTag,
    ...(toAddSqlite.length > 0 ? { new_sqlite_classes: toAddSqlite } : {}),
    ...(toAddKv.length > 0 ? { new_classes: toAddKv } : {}),
  };
}

function decodeBase64Bytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export interface HyperdriveConfigResult {
  readonly id: string;
  readonly name: string;
}

export interface CustomHostnameResult {
  readonly id: string;
  readonly hostname: string;
  readonly status: string;
  readonly sslStatus: string;
  readonly verificationRecords: ReadonlyArray<{
    readonly type: "txt" | "cname" | "http";
    readonly name: string;
    readonly value: string;
    readonly status?: string | undefined;
  }>;
  readonly errors: readonly string[];
}

/** Parse a postgres:// or mysql:// connection URI into Cloudflare Hyperdrive origin fields. */
export function parseDatabaseOriginUrl(connectionUrl: string): HyperdriveOriginInput {
  let parsed: URL;
  try {
    parsed = new URL(connectionUrl);
  } catch {
    throw new Error("Database connection URL is not a valid URL");
  }
  const proto = parsed.protocol.replace(/:$/, "").toLowerCase();
  const scheme: HyperdriveOriginInput["scheme"] =
    proto === "mysql"
      ? "mysql"
      : proto === "postgres" || proto === "postgresql"
        ? "postgres"
        : (() => {
            throw new Error(
              `Unsupported database protocol "${proto}" (expected postgres:// or mysql://)`,
            );
          })();
  const host = parsed.hostname;
  if (!host) throw new Error("Database URL must include a hostname");
  const port = parsed.port ? Number(parsed.port) : scheme === "mysql" ? 3306 : 5432;
  const database = parsed.pathname.replace(/^\/+/, "") || "neondb";
  const user = decodeURIComponent(parsed.username || "postgres");
  const password = decodeURIComponent(parsed.password || "");
  return { scheme, host, port, database, user, password };
}

export class CloudflareHostingClient {
  private readonly baseUrl: string;
  private resolvedAccountId: string | null;

  constructor(private readonly auth: CloudflareHostingAuth) {
    this.baseUrl = (auth.apiBaseUrl ?? "https://api.cloudflare.com/client/v4").replace(/\/+$/, "");
    this.resolvedAccountId = auth.accountId ?? null;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${this.auth.apiToken}`);
    if (init.body && typeof init.body === "string" && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    const res = await fetch(`${this.baseUrl}${path}`, { ...init, headers });
    const data = (await res.json().catch(() => null)) as {
      success?: boolean;
      result?: T;
      errors?: Array<{ message?: string; code?: number }>;
    } | null;
    if (!res.ok || data?.success === false) {
      const msg =
        data?.errors
          ?.map((e) => e.message)
          .filter(Boolean)
          .join("; ") || `Cloudflare API returned ${res.status} for ${path}`;
      throw new HostingProviderError("cloudflare", res.status, msg);
    }
    return data?.result as T;
  }

  /** Resolve the Cloudflare account ID from the token if not explicitly supplied (ejected accounts). */
  async getAccountId(): Promise<string> {
    if (this.resolvedAccountId) return this.resolvedAccountId;
    const accounts = await this.request<Array<{ id: string }>>("/accounts?per_page=1");
    const id = accounts?.[0]?.id;
    if (!id)
      throw new HostingProviderError(
        "cloudflare",
        404,
        "No Cloudflare account accessible for token",
      );
    this.resolvedAccountId = id;
    return id;
  }

  /** Create a Hyperdrive config pointing at a Neon or external Postgres/MySQL database. */
  async createHyperdriveConfig(params: {
    readonly name: string;
    readonly connectionUrl: string;
    readonly caching: boolean;
    readonly maxAgeSeconds?: number;
  }): Promise<HyperdriveConfigResult> {
    const accountId = await this.getAccountId();
    const origin = parseDatabaseOriginUrl(params.connectionUrl);
    return this.request<HyperdriveConfigResult>(`/accounts/${accountId}/hyperdrive/configs`, {
      method: "POST",
      body: JSON.stringify({
        name: params.name.slice(0, 64),
        origin,
        caching: params.caching
          ? {
              disabled: false,
              ...(params.maxAgeSeconds !== undefined ? { max_age: params.maxAgeSeconds } : {}),
            }
          : { disabled: true },
      }),
    });
  }

  /** Update an existing Hyperdrive config (e.g. after rotating DB credentials or changing caching). */
  async updateHyperdriveConfig(params: {
    readonly configId: string;
    readonly name: string;
    readonly connectionUrl: string;
    readonly caching: boolean;
    readonly maxAgeSeconds?: number;
  }): Promise<HyperdriveConfigResult> {
    const accountId = await this.getAccountId();
    const origin = parseDatabaseOriginUrl(params.connectionUrl);
    return this.request<HyperdriveConfigResult>(
      `/accounts/${accountId}/hyperdrive/configs/${encodeURIComponent(params.configId)}`,
      {
        method: "PUT",
        body: JSON.stringify({
          name: params.name.slice(0, 64),
          origin,
          caching: params.caching
            ? {
                disabled: false,
                ...(params.maxAgeSeconds !== undefined ? { max_age: params.maxAgeSeconds } : {}),
              }
            : { disabled: true },
        }),
      },
    );
  }

  async deleteHyperdriveConfig(configId: string): Promise<void> {
    const accountId = await this.getAccountId();
    await this.request<unknown>(
      `/accounts/${accountId}/hyperdrive/configs/${encodeURIComponent(configId)}`,
      { method: "DELETE" },
    );
  }

  /**
   * Upload static assets via Cloudflare's Workers Static Assets direct-upload
   * session API (`assets-upload-session` + `/workers/assets/upload?base64=true`),
   * returning the completion JWT to attach to the Worker deployment metadata.
   */
  async uploadStaticAssets(params: {
    readonly scriptName: string;
    readonly dispatchNamespace?: string | null;
    readonly files: ReadonlyArray<WorkerStaticAssetFile>;
  }): Promise<string> {
    const accountId = await this.getAccountId();
    const manifest: Record<string, { hash: string; size: number }> = {};
    const byHash = new Map<string, WorkerStaticAssetFile>();

    for (const file of params.files) {
      const normalizedPath = file.path.startsWith("/") ? file.path : `/${file.path}`;
      const dot = normalizedPath.lastIndexOf(".");
      const slash = normalizedPath.lastIndexOf("/");
      const ext = dot > slash ? normalizedPath.slice(dot + 1) : "";
      const hash = (await sha256Hex(file.contentBase64 + ext)).slice(0, 32);
      manifest[normalizedPath] = { hash, size: file.size };
      byHash.set(hash, file);
    }

    const sessionPath = params.dispatchNamespace
      ? `/accounts/${accountId}/workers/dispatch/namespaces/${encodeURIComponent(params.dispatchNamespace)}/scripts/${encodeURIComponent(params.scriptName)}/assets-upload-session`
      : `/accounts/${accountId}/workers/scripts/${encodeURIComponent(params.scriptName)}/assets-upload-session`;

    const session = await this.request<{ jwt?: string; buckets?: string[][] }>(sessionPath, {
      method: "POST",
      body: JSON.stringify({ manifest }),
    });

    const uploadJwt = session?.jwt;
    if (!uploadJwt) {
      throw new HostingProviderError(
        "cloudflare",
        500,
        "Cloudflare assets upload session returned no JWT",
      );
    }

    const buckets = (session.buckets ?? []).filter((b) => b.length > 0);
    if (buckets.length === 0) {
      return uploadJwt;
    }

    let completionJwt = "";
    for (const bucket of buckets) {
      const form = new FormData();
      for (const hash of bucket) {
        const file = byHash.get(hash);
        if (!file) {
          throw new HostingProviderError(
            "cloudflare",
            500,
            `Cloudflare requested unknown asset hash ${hash}`,
          );
        }
        form.append(
          hash,
          new Blob([file.contentBase64], { type: file.contentType || "application/null" }),
          hash,
        );
      }

      const res = await fetch(
        `${this.baseUrl}/accounts/${accountId}/workers/assets/upload?base64=true`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${uploadJwt}` },
          body: form,
        },
      );
      const data = (await res.json().catch(() => null)) as {
        success?: boolean;
        result?: { jwt?: string };
        errors?: Array<{ message?: string }>;
      } | null;
      if (!res.ok || data?.success === false) {
        const msg =
          data?.errors
            ?.map((e) => e.message)
            .filter(Boolean)
            .join("; ") || `Cloudflare asset bucket upload failed (${res.status})`;
        throw new HostingProviderError("cloudflare", res.status, msg);
      }
      if (data?.result?.jwt) {
        completionJwt = data.result.jwt;
      }
    }

    if (!completionJwt) {
      throw new HostingProviderError(
        "cloudflare",
        500,
        "Cloudflare asset upload did not return a completion JWT",
      );
    }
    return completionJwt;
  }

  /**
   * Read an existing Worker script's Durable Object migration state (`migration_tag`
   * and currently bound/exported local Durable Object class names). Returns
   * `{ exists: false, migrationTag: null, durableObjectClasses: [] }` on 404.
   */
  async getWorkerScriptState(
    scriptName: string,
    dispatchNamespace?: string | null,
  ): Promise<WorkerScriptState> {
    const accountId = await this.getAccountId();
    const path = dispatchNamespace
      ? `/accounts/${accountId}/workers/dispatch/namespaces/${encodeURIComponent(dispatchNamespace)}/scripts/${encodeURIComponent(scriptName)}`
      : `/accounts/${accountId}/workers/scripts/${encodeURIComponent(scriptName)}/settings`;

    let raw: Record<string, unknown> | null;
    try {
      raw = await this.request<Record<string, unknown>>(path);
    } catch (err) {
      if (err instanceof HostingProviderError && err.status === 404) {
        return { exists: false, migrationTag: null, durableObjectClasses: [] };
      }
      throw err;
    }

    const scriptObj =
      raw && typeof raw["script"] === "object" && raw["script"] !== null
        ? (raw["script"] as Record<string, unknown>)
        : raw;

    const rawTag = scriptObj?.["migration_tag"] ?? raw?.["migration_tag"];
    const migrationTag = typeof rawTag === "string" && rawTag.length > 0 ? rawTag : null;

    const classes = new Set<string>();
    const extractFromRecord = (rec: Record<string, unknown> | null | undefined) => {
      if (!rec) return;
      if (Array.isArray(rec["named_handlers"])) {
        for (const h of rec["named_handlers"]) {
          if (
            typeof h === "object" &&
            h !== null &&
            typeof (h as Record<string, unknown>)["name"] === "string" &&
            Array.isArray((h as Record<string, unknown>)["handlers"]) &&
            ((h as Record<string, unknown>)["handlers"] as unknown[]).includes("class")
          ) {
            classes.add((h as Record<string, unknown>)["name"] as string);
          }
        }
      }
      if (Array.isArray(rec["bindings"])) {
        for (const b of rec["bindings"]) {
          if (typeof b !== "object" || b === null) continue;
          const binding = b as Record<string, unknown>;
          if (
            binding["type"] === "durable_object_namespace" &&
            typeof binding["class_name"] === "string" &&
            !binding["script_name"]
          ) {
            classes.add(binding["class_name"]);
          }
        }
      }
    };
    extractFromRecord(scriptObj);
    extractFromRecord(raw);

    // Dispatch namespace script details omit `bindings`; fetch `/settings` if we have a tag but no class list yet
    if (dispatchNamespace && migrationTag !== null && classes.size === 0) {
      try {
        const settings = await this.request<Record<string, unknown>>(
          `/accounts/${accountId}/workers/dispatch/namespaces/${encodeURIComponent(dispatchNamespace)}/scripts/${encodeURIComponent(scriptName)}/settings`,
        );
        extractFromRecord(settings);
      } catch {
        // Non-fatal: explicit migrations still work from `migrationTag` alone
      }
    }

    return {
      exists: true,
      migrationTag,
      durableObjectClasses: [...classes],
    };
  }

  /**
   * Upload a Worker script (single-file, multi-module, and/or Workers Static
   * Assets) into a Workers for Platforms dispatch namespace (or standard
   * Workers script when `dispatchNamespace` is omitted for ejected
   * single-tenant accounts), binding Hyperdrive, Durable Objects (with
   * incremental migrations), and env vars.
   */
  async deployWorkerScript(params: {
    readonly scriptName: string;
    readonly dispatchNamespace?: string | null;
    readonly moduleCode?: string | undefined;
    readonly modules?: ReadonlyArray<WorkerModulePart> | undefined;
    readonly mainModule?: string | undefined;
    readonly assets?: WorkerStaticAssetsInput | undefined;
    readonly compatibilityDate?: string;
    readonly compatibilityFlags?: readonly string[];
    readonly hyperdriveBindings?: ReadonlyArray<{ readonly name: string; readonly id: string }>;
    readonly durableObjectBindings?: ReadonlyArray<WorkerDurableObjectBinding> | undefined;
    readonly durableObjectMigrations?: ReadonlyArray<WorkerDurableObjectMigration> | undefined;
    readonly envVars?: Readonly<Record<string, string>>;
  }): Promise<{ readonly id: string; readonly etag?: string; readonly migrationTag?: string }> {
    const accountId = await this.getAccountId();
    const hasModules = Boolean(
      (params.modules && params.modules.length > 0) || params.moduleCode !== undefined,
    );
    const hasAssets = Boolean(params.assets && params.assets.files.length > 0);
    if (!hasModules && !hasAssets) {
      throw new HostingProviderError(
        "cloudflare",
        400,
        "Worker deploy requires at least one module or static asset",
      );
    }
    const doBindings = params.durableObjectBindings ?? [];
    const doMigrations = params.durableObjectMigrations ?? [];
    if (!hasModules && (doBindings.length > 0 || doMigrations.length > 0)) {
      throw new HostingProviderError(
        "cloudflare",
        400,
        "Durable Objects require a Worker script module exporting the Durable Object classes",
      );
    }

    let assetsMetadata: Record<string, unknown> | undefined;
    if (hasAssets && params.assets) {
      const jwt = await this.uploadStaticAssets({
        scriptName: params.scriptName,
        ...(params.dispatchNamespace !== undefined
          ? { dispatchNamespace: params.dispatchNamespace }
          : {}),
        files: params.assets.files,
      });
      const config: Record<string, unknown> = {};
      if (params.assets.notFoundHandling !== undefined) {
        config["not_found_handling"] = params.assets.notFoundHandling;
      }
      if (params.assets.htmlHandling !== undefined) {
        config["html_handling"] = params.assets.htmlHandling;
      }
      if (params.assets.runWorkerFirst !== undefined) {
        config["run_worker_first"] = params.assets.runWorkerFirst;
      }
      assetsMetadata = {
        jwt,
        ...(Object.keys(config).length > 0 ? { config } : {}),
      };
    }

    const bindings: Array<Record<string, unknown>> = [];
    if (hasModules && hasAssets && params.assets?.binding) {
      bindings.push({ type: "assets", name: params.assets.binding });
    }
    for (const hd of params.hyperdriveBindings ?? []) {
      bindings.push({ type: "hyperdrive", name: hd.name, id: hd.id });
    }
    for (const doBinding of doBindings) {
      bindings.push({
        type: "durable_object_namespace",
        name: doBinding.name,
        class_name: doBinding.className,
        ...(doBinding.scriptName ? { script_name: doBinding.scriptName } : {}),
        ...(doBinding.dispatchNamespace ? { dispatch_namespace: doBinding.dispatchNamespace } : {}),
        ...(doBinding.namespaceId ? { namespace_id: doBinding.namespaceId } : {}),
        ...(doBinding.environment ? { environment: doBinding.environment } : {}),
      });
    }
    for (const [name, text] of Object.entries(params.envVars ?? {})) {
      bindings.push({ type: "plain_text", name, text });
    }

    const localDoBindings = doBindings.filter((b) => !b.scriptName && !b.namespaceId);
    let migrationsMetadata: WorkerMigrationsMetadata | undefined;
    if (doMigrations.length > 0 || localDoBindings.length > 0) {
      const existing = await this.getWorkerScriptState(params.scriptName, params.dispatchNamespace);
      migrationsMetadata =
        doMigrations.length > 0
          ? buildWorkerMigrationsMetadata(doMigrations, existing.migrationTag, params.scriptName)
          : buildAutoDurableObjectMigration(localDoBindings, existing);
    }

    const mainModule =
      params.mainModule ??
      (params.modules && params.modules.length > 0 ? params.modules[0]!.name : "index.js");

    const metadata: Record<string, unknown> = {
      compatibility_date: params.compatibilityDate ?? "2026-11-20",
      compatibility_flags: params.compatibilityFlags ?? ["nodejs_compat"],
      ...(assetsMetadata ? { assets: assetsMetadata } : {}),
    };
    if (hasModules) {
      metadata["main_module"] = mainModule;
      metadata["bindings"] = bindings;
      if (migrationsMetadata) {
        metadata["migrations"] = migrationsMetadata;
      }
    }

    const form = new FormData();
    form.append(
      "metadata",
      new Blob([JSON.stringify(metadata)], { type: "application/json" }),
      "metadata.json",
    );

    if (params.modules && params.modules.length > 0) {
      for (const mod of params.modules) {
        form.append(
          mod.name,
          new Blob([decodeBase64Bytes(mod.contentBase64)], { type: mod.contentType }),
          mod.name,
        );
      }
    } else if (params.moduleCode !== undefined) {
      form.append(
        mainModule,
        new Blob([params.moduleCode], { type: "application/javascript+module" }),
        mainModule,
      );
    }

    const path = params.dispatchNamespace
      ? `/accounts/${accountId}/workers/dispatch/namespaces/${encodeURIComponent(params.dispatchNamespace)}/scripts/${encodeURIComponent(params.scriptName)}`
      : `/accounts/${accountId}/workers/scripts/${encodeURIComponent(params.scriptName)}`;

    const res = await this.request<{ id: string; etag?: string; migration_tag?: string }>(path, {
      method: "PUT",
      body: form,
    });
    return {
      id: res.id,
      ...(res.etag !== undefined ? { etag: res.etag } : {}),
      ...(res.migration_tag !== undefined ? { migrationTag: res.migration_tag } : {}),
    };
  }

  /** Delete an expired skew-protected Worker script from the dispatch namespace. */
  async deleteWorkerScript(scriptName: string, dispatchNamespace?: string | null): Promise<void> {
    const accountId = await this.getAccountId();
    const path = dispatchNamespace
      ? `/accounts/${accountId}/workers/dispatch/namespaces/${encodeURIComponent(dispatchNamespace)}/scripts/${encodeURIComponent(scriptName)}`
      : `/accounts/${accountId}/workers/scripts/${encodeURIComponent(scriptName)}`;
    await this.request<unknown>(path, { method: "DELETE" });
  }

  /** Register a custom hostname via Cloudflare for SaaS (`POST /zones/:zoneId/custom_hostnames`). */
  async createCustomHostname(hostname: string, zoneId?: string): Promise<CustomHostnameResult> {
    const zone = zoneId ?? this.auth.saasZoneId;
    if (!zone) {
      throw new HostingProviderError(
        "cloudflare",
        500,
        "HOSTING_CF_SAAS_ZONE_ID is not configured for custom domains",
      );
    }
    const raw = await this.request<Record<string, unknown>>(`/zones/${zone}/custom_hostnames`, {
      method: "POST",
      body: JSON.stringify({
        hostname,
        ssl: { method: "http", type: "dv", wildcard: false },
      }),
    });
    return parseCustomHostname(raw);
  }

  async getCustomHostname(
    customHostnameId: string,
    zoneId?: string,
  ): Promise<CustomHostnameResult> {
    const zone = zoneId ?? this.auth.saasZoneId;
    if (!zone) {
      throw new HostingProviderError(
        "cloudflare",
        500,
        "HOSTING_CF_SAAS_ZONE_ID is not configured",
      );
    }
    const raw = await this.request<Record<string, unknown>>(
      `/zones/${zone}/custom_hostnames/${encodeURIComponent(customHostnameId)}`,
    );
    return parseCustomHostname(raw);
  }

  async refreshCustomHostname(
    customHostnameId: string,
    zoneId?: string,
  ): Promise<CustomHostnameResult> {
    const zone = zoneId ?? this.auth.saasZoneId;
    if (!zone) {
      throw new HostingProviderError(
        "cloudflare",
        500,
        "HOSTING_CF_SAAS_ZONE_ID is not configured",
      );
    }
    const raw = await this.request<Record<string, unknown>>(
      `/zones/${zone}/custom_hostnames/${encodeURIComponent(customHostnameId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ ssl: { method: "http", type: "dv" } }),
      },
    );
    return parseCustomHostname(raw);
  }

  async deleteCustomHostname(customHostnameId: string, zoneId?: string): Promise<void> {
    const zone = zoneId ?? this.auth.saasZoneId;
    if (!zone) return;
    await this.request<unknown>(
      `/zones/${zone}/custom_hostnames/${encodeURIComponent(customHostnameId)}`,
      { method: "DELETE" },
    );
  }
}

function parseCustomHostname(raw: Record<string, unknown>): CustomHostnameResult {
  const ssl = (raw["ssl"] ?? {}) as Record<string, unknown>;
  const ownership = raw["ownership_verification"] as
    { type?: string; name?: string; value?: string } | undefined;
  const sslValidation = Array.isArray(ssl["validation_records"])
    ? (ssl["validation_records"] as Array<Record<string, unknown>>)
    : [];
  const records: Array<{
    type: "txt" | "cname" | "http";
    name: string;
    value: string;
    status?: string | undefined;
  }> = [];
  if (ownership?.name && ownership?.value) {
    records.push({
      type: ownership.type === "txt" ? "txt" : "txt",
      name: ownership.name,
      value: ownership.value,
      status: String(raw["status"] ?? "pending"),
    });
  }
  for (const rec of sslValidation) {
    if (typeof rec["txt_name"] === "string" && typeof rec["txt_value"] === "string") {
      records.push({
        type: "txt",
        name: rec["txt_name"],
        value: rec["txt_value"],
        status: typeof rec["status"] === "string" ? rec["status"] : undefined,
      });
    } else if (typeof rec["http_url"] === "string" && typeof rec["http_body"] === "string") {
      records.push({
        type: "http",
        name: rec["http_url"],
        value: rec["http_body"],
        status: typeof rec["status"] === "string" ? rec["status"] : undefined,
      });
    }
  }
  const errors: string[] = [];
  if (Array.isArray(raw["verification_errors"])) {
    for (const e of raw["verification_errors"]) {
      if (typeof e === "string") errors.push(e);
    }
  }
  return {
    id: String(raw["id"] ?? ""),
    hostname: String(raw["hostname"] ?? ""),
    status: String(raw["status"] ?? "pending"),
    sslStatus: String(ssl["status"] ?? "initializing"),
    verificationRecords: records,
    errors,
  };
}

// ---------------------------------------------------------------------------
// 2. Neon API v2 + Serverless SQL-over-HTTP
// ---------------------------------------------------------------------------

export interface NeonHostingAuth {
  readonly apiKey: string;
  readonly apiBaseUrl?: string;
}

export interface NeonProjectResult {
  readonly projectId: string;
  readonly defaultBranchId: string;
  readonly endpointHost: string;
  readonly connectionUri: string;
  readonly regionId: string;
}

export interface NeonBranchResult {
  readonly branchId: string;
  readonly endpointHost: string;
  readonly connectionUri: string;
}

export interface NeonSqlQueryResult {
  readonly command: string;
  readonly rowCount: number;
  readonly fields: ReadonlyArray<{ readonly name: string; readonly dataTypeID: number }>;
  readonly rows: ReadonlyArray<Record<string, unknown>>;
  readonly durationMs: number;
  readonly truncated: boolean;
}

export interface NeonSchemaTable {
  readonly schema: string;
  readonly name: string;
  readonly estimatedRows: number;
  readonly columns: ReadonlyArray<{
    readonly name: string;
    readonly dataType: string;
    readonly nullable: boolean;
    readonly defaultValue: string | null;
  }>;
}

export class NeonHostingClient {
  private readonly baseUrl: string;

  constructor(private readonly auth: NeonHostingAuth) {
    this.baseUrl = (auth.apiBaseUrl ?? "https://console.neon.tech/api/v2").replace(/\/+$/, "");
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${this.auth.apiKey}`);
    headers.set("Accept", "application/json");
    if (init.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    const res = await fetch(`${this.baseUrl}${path}`, { ...init, headers });
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok) {
      const msg =
        (typeof data?.["message"] === "string" && data["message"]) ||
        `Neon API returned ${res.status} for ${path}`;
      throw new HostingProviderError("neon", res.status, msg);
    }
    return data as T;
  }

  async createProject(params: {
    readonly name: string;
    readonly regionId: string;
    readonly pgVersion?: number;
    readonly minCu: number;
    readonly maxCu: number;
    readonly suspendTimeoutSeconds: number;
  }): Promise<NeonProjectResult> {
    const data = await this.request<{
      project: { id: string; region_id: string };
      branch: { id: string };
      endpoints: Array<{ host: string }>;
      connection_uris: Array<{ connection_uri: string }>;
    }>("/projects", {
      method: "POST",
      body: JSON.stringify({
        project: {
          name: params.name.slice(0, 64),
          region_id: params.regionId,
          pg_version: params.pgVersion ?? 17,
          default_endpoint_settings: {
            autoscaling_limit_min_cu: params.minCu,
            autoscaling_limit_max_cu: params.maxCu,
            suspend_timeout_seconds: params.suspendTimeoutSeconds,
          },
        },
      }),
    });
    return {
      projectId: data.project.id,
      defaultBranchId: data.branch.id,
      endpointHost: data.endpoints[0]?.host ?? "",
      connectionUri: data.connection_uris[0]?.connection_uri ?? "",
      regionId: data.project.region_id,
    };
  }

  async updateProjectLimits(params: {
    readonly projectId: string;
    readonly minCu: number;
    readonly maxCu: number;
    readonly suspendTimeoutSeconds: number;
  }): Promise<void> {
    await this.request(`/projects/${encodeURIComponent(params.projectId)}`, {
      method: "PATCH",
      body: JSON.stringify({
        project: {
          default_endpoint_settings: {
            autoscaling_limit_min_cu: params.minCu,
            autoscaling_limit_max_cu: params.maxCu,
            suspend_timeout_seconds: params.suspendTimeoutSeconds,
          },
        },
      }),
    });
  }

  async createBranch(params: {
    readonly projectId: string;
    readonly name: string;
    readonly parentBranchId?: string;
    readonly minCu: number;
    readonly maxCu: number;
    readonly suspendTimeoutSeconds: number;
  }): Promise<NeonBranchResult> {
    const data = await this.request<{
      branch: { id: string };
      endpoints: Array<{ host: string }>;
      connection_uris: Array<{ connection_uri: string }>;
    }>(`/projects/${encodeURIComponent(params.projectId)}/branches`, {
      method: "POST",
      body: JSON.stringify({
        branch: {
          name: params.name.slice(0, 64),
          ...(params.parentBranchId ? { parent_id: params.parentBranchId } : {}),
        },
        endpoints: [
          {
            type: "read_write",
            autoscaling_limit_min_cu: params.minCu,
            autoscaling_limit_max_cu: params.maxCu,
            suspend_timeout_seconds: params.suspendTimeoutSeconds,
          },
        ],
      }),
    });
    return {
      branchId: data.branch.id,
      endpointHost: data.endpoints[0]?.host ?? "",
      connectionUri: data.connection_uris[0]?.connection_uri ?? "",
    };
  }

  async deleteBranch(projectId: string, branchId: string): Promise<void> {
    await this.request(
      `/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branchId)}`,
      { method: "DELETE" },
    );
  }

  async getConnectionUri(projectId: string, branchId?: string, pooled = true): Promise<string> {
    const query = new URLSearchParams({
      database_name: "neondb",
      role_name: "neondb_owner",
      pooled: String(pooled),
      ...(branchId ? { branch_id: branchId } : {}),
    });
    const data = await this.request<{ uri: string }>(
      `/projects/${encodeURIComponent(projectId)}/connection_uri?${query.toString()}`,
    );
    return data.uri;
  }
}

const MUTATING_SQL_RE =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|GRANT|REVOKE|COPY|VACUUM|REINDEX)\b/i;

/** Detect whether a SQL query contains potentially mutating DDL/DML statements. */
export function isMutatingSql(sqlText: string): boolean {
  // Strip single-line and block comments before inspecting keywords
  const stripped = sqlText.replace(/--[^\n]*/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ");
  return MUTATING_SQL_RE.test(stripped);
}

/**
 * Execute a SQL query against a managed (non-ejected) Neon branch over Neon's
 * Serverless HTTP `/sql` endpoint. Works natively in Cloudflare Workers with
 * zero TCP sockets.
 */
export async function executeNeonHttpSql(params: {
  readonly connectionUri: string;
  readonly query: string;
  readonly queryParams?: readonly unknown[];
  readonly readOnly?: boolean;
  readonly maxRows?: number;
  readonly timeoutMs?: number;
}): Promise<NeonSqlQueryResult> {
  const { connectionUri, query, readOnly = true, maxRows = 500, timeoutMs = 15_000 } = params;
  const trimmed = query.trim();
  if (!trimmed) {
    throw new HostingProviderError("neon", 400, "SQL query cannot be empty");
  }
  if (readOnly && isMutatingSql(trimmed)) {
    throw new HostingProviderError(
      "neon",
      403,
      "Read-only mode is enabled. Disable read-only mode to execute mutating SQL statements.",
    );
  }
  const parsed = parseDatabaseOriginUrl(connectionUri);
  const endpointUrl = `https://${parsed.host}/sql`;
  const started = Date.now();
  const res = await fetch(endpointUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Neon-Connection-String": connectionUri,
    },
    body: JSON.stringify({
      query: trimmed,
      params: params.queryParams ?? [],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const durationMs = Date.now() - started;
  const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) {
    const msg =
      (typeof payload?.["message"] === "string" && payload["message"]) ||
      (typeof payload?.["detail"] === "string" && payload["detail"]) ||
      `Database returned HTTP ${res.status}`;
    throw new HostingProviderError("neon", res.status, msg);
  }
  const allRows = Array.isArray(payload?.["rows"])
    ? (payload["rows"] as Array<Record<string, unknown>>)
    : [];
  const truncated = allRows.length > maxRows;
  const rows = truncated ? allRows.slice(0, maxRows) : allRows;
  const fields = Array.isArray(payload?.["fields"])
    ? (payload["fields"] as Array<{ name: string; dataTypeID: number }>)
    : [];
  return {
    command: String(payload?.["command"] ?? "OK"),
    rowCount: typeof payload?.["rowCount"] === "number" ? payload["rowCount"] : allRows.length,
    fields,
    rows,
    durationMs,
    truncated,
  };
}

/** Introspect user tables and columns on a managed Neon branch for the Settings SQL sidebar. */
export async function introspectNeonSchema(connectionUri: string): Promise<NeonSchemaTable[]> {
  const tablesRes = await executeNeonHttpSql({
    connectionUri,
    readOnly: true,
    maxRows: 1000,
    query: `
      SELECT
        c.table_schema,
        c.table_name,
        c.column_name,
        c.data_type,
        c.is_nullable,
        c.column_default,
        COALESCE(s.n_live_tup, 0) AS estimated_rows
      FROM information_schema.columns c
      LEFT JOIN pg_stat_user_tables s
        ON s.schemaname = c.table_schema AND s.relname = c.table_name
      WHERE c.table_schema NOT IN ('pg_catalog', 'information_schema')
      ORDER BY c.table_schema, c.table_name, c.ordinal_position
    `,
  });

  const byKey = new Map<
    string,
    NeonSchemaTable & { columns: Array<NeonSchemaTable["columns"][number]> }
  >();
  for (const row of tablesRes.rows) {
    const schema = String(row["table_schema"] ?? "public");
    const name = String(row["table_name"] ?? "");
    if (!name) continue;
    const key = `${schema}.${name}`;
    let table = byKey.get(key);
    if (!table) {
      table = {
        schema,
        name,
        estimatedRows: Number(row["estimated_rows"] ?? 0),
        columns: [],
      };
      byKey.set(key, table);
    }
    table.columns.push({
      name: String(row["column_name"] ?? ""),
      dataType: String(row["data_type"] ?? "text"),
      nullable: row["is_nullable"] === "YES",
      defaultValue: row["column_default"] === null ? null : String(row["column_default"]),
    });
  }
  return [...byKey.values()];
}

// ---------------------------------------------------------------------------
// 3. AWS Lambda SnapStart Client (Pure WebCrypto AWS SigV4)
// ---------------------------------------------------------------------------

export interface AwsHostingAuth {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string | undefined;
  readonly region: string;
  readonly roleArn?: string | undefined;
}

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i]!.toString(16).padStart(2, "0");
  return out;
}

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  return toHex(new Uint8Array(digest));
}

async function hmacSha256(key: Uint8Array | string, data: string): Promise<Uint8Array> {
  const rawKey = typeof key === "string" ? new TextEncoder().encode(key) : key;
  const copy = new Uint8Array(rawKey.byteLength);
  copy.set(rawKey);
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    copy.buffer,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(data));
  return new Uint8Array(sig);
}

/** Sign an outbound HTTP request with AWS Signature Version 4 using WebCrypto. */
export async function signAwsRequest(params: {
  readonly method: string;
  readonly url: string;
  readonly service: string;
  readonly auth: AwsHostingAuth;
  readonly body?: string | Uint8Array;
  readonly headers?: Record<string, string>;
  readonly now?: Date;
}): Promise<Headers> {
  const now = params.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const parsed = new URL(params.url);

  const payloadHash = await sha256Hex(params.body ?? "");
  const headerMap = new Map<string, string>();
  for (const [k, v] of Object.entries(params.headers ?? {})) {
    headerMap.set(k.toLowerCase(), v.trim());
  }
  headerMap.set("host", parsed.host);
  headerMap.set("x-amz-date", amzDate);
  headerMap.set("x-amz-content-sha256", payloadHash);
  if (params.auth.sessionToken) {
    headerMap.set("x-amz-security-token", params.auth.sessionToken);
  }

  const sortedKeys = [...headerMap.keys()].sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headerMap.get(k)}\n`).join("");
  const signedHeaders = sortedKeys.join(";");

  const sortedParams = [...parsed.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
  const canonicalQuery = sortedParams
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");

  const canonicalRequest = [
    params.method.toUpperCase(),
    parsed.pathname || "/",
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const scope = `${dateStamp}/${params.auth.region}/${params.service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join(
    "\n",
  );

  const kDate = await hmacSha256(`AWS4${params.auth.secretAccessKey}`, dateStamp);
  const kRegion = await hmacSha256(kDate, params.auth.region);
  const kService = await hmacSha256(kRegion, params.service);
  const kSigning = await hmacSha256(kService, "aws4_request");
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  const out = new Headers();
  for (const [k, v] of headerMap.entries()) {
    if (k !== "host") out.set(k, v);
  }
  out.set(
    "Authorization",
    `AWS4-HMAC-SHA256 Credential=${params.auth.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  );
  return out;
}

export interface LambdaSnapStartDeployResult {
  readonly functionArn: string;
  readonly version: string;
  readonly aliasName: string;
  readonly aliasArn: string;
  readonly functionUrl: string;
  readonly snapStartApplyOn: "PublishedVersions" | "None";
}

export class AwsLambdaSnapStartClient {
  private readonly endpoint: string;

  constructor(private readonly auth: AwsHostingAuth) {
    this.endpoint = `https://lambda.${auth.region}.amazonaws.com`;
  }

  private async request<T>(method: string, path: string, bodyObj?: unknown): Promise<T> {
    const url = `${this.endpoint}${path}`;
    const body = bodyObj !== undefined ? JSON.stringify(bodyObj) : "";
    const headers = await signAwsRequest({
      method,
      url,
      service: "lambda",
      auth: this.auth,
      body,
      headers: body ? { "content-type": "application/json" } : {},
    });
    const res = await fetch(url, {
      method,
      headers,
      ...(body ? { body } : {}),
    });
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok) {
      const msg =
        (typeof data?.["Message"] === "string" && data["Message"]) ||
        (typeof data?.["message"] === "string" && data["message"]) ||
        `AWS Lambda returned ${res.status} for ${method} ${path}`;
      throw new HostingProviderError("aws", res.status, msg);
    }
    return data as T;
  }

  /**
   * Create or update a container-image AWS Lambda function with SnapStart enabled,
   * publish an immutable version (which builds the SnapStart snapshot), create
   * a skew-pinned alias (`d-<shortId>`), and attach a streaming Function URL.
   */
  async deploySnapStartVersion(params: {
    readonly functionName: string;
    readonly imageUri: string;
    readonly roleArn: string;
    readonly memoryMb: number;
    readonly timeoutSeconds: number;
    readonly maxConcurrency: number;
    readonly snapStartEnabled: boolean;
    readonly aliasName: string;
    readonly envVars?: Readonly<Record<string, string>>;
  }): Promise<LambdaSnapStartDeployResult> {
    const fnEncoded = encodeURIComponent(params.functionName);
    const applyOn = params.snapStartEnabled ? "PublishedVersions" : "None";

    // Try GET to see if function exists; create or update accordingly
    let functionArn = "";
    try {
      const existing = await this.request<{ Configuration: { FunctionArn: string } }>(
        "GET",
        `/2015-03-31/functions/${fnEncoded}`,
      );
      functionArn = existing.Configuration.FunctionArn;
      await this.request("PUT", `/2015-03-31/functions/${fnEncoded}/code`, {
        ImageUri: params.imageUri,
      });
      await this.request("PUT", `/2015-03-31/functions/${fnEncoded}/configuration`, {
        MemorySize: params.memoryMb,
        Timeout: params.timeoutSeconds,
        SnapStart: { ApplyOn: applyOn },
        ...(params.envVars ? { Environment: { Variables: params.envVars } } : {}),
      });
    } catch (err) {
      if (!(err instanceof HostingProviderError) || err.status !== 404) throw err;
      const created = await this.request<{ FunctionArn: string }>("POST", "/2015-03-31/functions", {
        FunctionName: params.functionName,
        Role: params.roleArn,
        PackageType: "Image",
        Code: { ImageUri: params.imageUri },
        MemorySize: params.memoryMb,
        Timeout: params.timeoutSeconds,
        SnapStart: { ApplyOn: applyOn },
        ...(params.envVars ? { Environment: { Variables: params.envVars } } : {}),
      });
      functionArn = created.FunctionArn;
    }

    // Apply user-configured concurrency ceiling
    await this.request("PUT", `/2017-10-31/functions/${fnEncoded}/concurrency`, {
      ReservedConcurrentExecutions: params.maxConcurrency,
    });

    // Publish immutable version (triggers AWS Lambda SnapStart snapshot creation!)
    const published = await this.request<{ Version: string }>(
      "POST",
      `/2015-03-31/functions/${fnEncoded}/versions`,
      { Description: `Ombud skew deployment ${params.aliasName}` },
    );

    // Create or update skew alias pointing at that exact immutable SnapStart version
    let aliasArn = "";
    try {
      const alias = await this.request<{ AliasArn: string }>(
        "POST",
        `/2015-03-31/functions/${fnEncoded}/aliases`,
        { Name: params.aliasName, FunctionVersion: published.Version },
      );
      aliasArn = alias.AliasArn;
    } catch (err) {
      if (!(err instanceof HostingProviderError) || err.status !== 409) throw err;
      const updated = await this.request<{ AliasArn: string }>(
        "PUT",
        `/2015-03-31/functions/${fnEncoded}/aliases/${encodeURIComponent(params.aliasName)}`,
        { FunctionVersion: published.Version },
      );
      aliasArn = updated.AliasArn;
    }

    // Attach a SigV4-authenticated streaming Function URL to that exact alias
    let functionUrl = "";
    const urlPath = `/2021-10-31/functions/${fnEncoded}/url?Qualifier=${encodeURIComponent(params.aliasName)}`;
    try {
      const urlRes = await this.request<{ FunctionUrl: string }>("POST", urlPath, {
        AuthType: "AWS_IAM",
        InvokeMode: "RESPONSE_STREAM",
      });
      functionUrl = urlRes.FunctionUrl;
    } catch (err) {
      if (!(err instanceof HostingProviderError) || err.status !== 409) throw err;
      const urlRes = await this.request<{ FunctionUrl: string }>("GET", urlPath);
      functionUrl = urlRes.FunctionUrl;
    }

    return {
      functionArn,
      version: published.Version,
      aliasName: params.aliasName,
      aliasArn,
      functionUrl,
      snapStartApplyOn: applyOn,
    };
  }

  /** Delete an expired skew-protected alias and its published version to stop SnapStart cache billing. */
  async pruneSnapStartVersion(params: {
    readonly functionName: string;
    readonly aliasName: string;
    readonly version?: string | null;
  }): Promise<void> {
    const fnEncoded = encodeURIComponent(params.functionName);
    await this.request(
      "DELETE",
      `/2015-03-31/functions/${fnEncoded}/aliases/${encodeURIComponent(params.aliasName)}`,
    ).catch(() => undefined);
    if (params.version && params.version !== "$LATEST") {
      await this.request(
        "DELETE",
        `/2015-03-31/functions/${fnEncoded}?Qualifier=${encodeURIComponent(params.version)}`,
      ).catch(() => undefined);
    }
  }
}
