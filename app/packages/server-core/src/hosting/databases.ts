/**
 * Database nodes: what a project can have (`listDatabaseOptions`), creating
 * or attaching one (`createDatabaseNode`), removing and moving one, and the
 * database pass that follows creation and deletion.
 *
 * Everything is read from plugin metadata, never from a list of plugin ids:
 *
 * - A resource type is a database node of a kind when its `equivalence`
 *   category is a managed database or object storage (`KIND_OF_CATEGORY`).
 *   A multi-engine type gets each engine's `createFields` when it creates.
 * - It can be created when the type `supportsCreate`, deleted when it
 *   `supportsDelete`.
 * - Its connection value is the `resourceSqlDriver.connectionStringOutputKey`
 *   output when the type declares one, else its one sensitive output whose
 *   key names a connection (`uri`, `url`, `dsn`, `connection`).
 * - It is ready when the type's `lifecycle.statusFieldKey` reads one of its
 *   `runningValues`, or, without that, once the connection value resolves.
 * - The region comes from the create form's region picker (`regions` with
 *   `place`), resolved from the project's production location.
 *
 * `provisioned` nodes live in the platform's own account (an account of the
 * organization `HOSTING_PROVISIONING_ORG_ID` names, of the node's plugin) and
 * are offered only when that organization has one. `provider` nodes are
 * created in the team's account with the plugin's form; `attached` ones are
 * recorded and never changed. A node is recorded before anything is created,
 * and nothing is deleted that the row does not prove is ours: a team
 * account's database is only ever detached.
 */
import { and, asc, count, eq, isNotNull, lte, or, isNull } from "drizzle-orm";
import {
  resolveHostingLocation,
  validateHostingVariableName,
  type HostingDatabase,
  type HostingDatabaseKind,
  type HostingRegionCandidate,
} from "@infrawrench/client-core";
import {
  equivalenceRules,
  normalizeResourceCreateResult,
  type CreateResourceConfig,
  type EquivalenceCategory,
  type ResourceTypeDefinition,
} from "@infrawrench/plugin-base";
import { db } from "../db/client.js";
import { isUniqueViolation } from "../db/errors.js";
import { hostingDatabases, hostingVariables } from "../db/hosting-schema.js";
import { resources } from "../db/schema.js";
import { upsertCreatedResource } from "../created-resource.js";
import { loadPlugins, getPlugin } from "../plugin-loader.js";
import { holdSecretWrites, setLiteralSecretState } from "../secret-states.js";
import { accountClient, requireMethod, type AccountClient } from "./accounts.js";
import { provisioningOrganizationId } from "./config.js";
import type { HostingActor, HostingDatabaseCreateInput, HostingDatabaseOption } from "./engine.js";
import { describeError, retryableError } from "./http.js";
import { organizationAccounts } from "./store-placements.js";
import {
  badRequest,
  checkName,
  conflict,
  hostingLimitsForOrganization,
  newHostingId,
  notFound,
  productionEnvironment,
  requireProject,
  toHostingDatabase,
  type HostingDatabaseRow,
} from "./store-shared.js";

/** The node kind of each equivalence category that is one. */
export const KIND_OF_CATEGORY: Partial<Record<EquivalenceCategory, HostingDatabaseKind>> = {
  "managed-postgres": "postgres",
  "managed-mysql": "mysql",
  "managed-redis": "redis",
  "managed-mongodb": "mongodb",
  "object-storage": "object-storage",
};

/** How long a deleted `provisioned` node is kept before it is removed for good. */
export const PROVISIONED_RETENTION_MS = 7 * 86_400_000;
/** How often the database pass looks at a node that is still being created. */
export const DATABASE_POLL_MS = 30_000;

/** The kinds a resource type can be, with the rule that makes it each. */
export function databaseKindsOf(
  type: Pick<ResourceTypeDefinition, "equivalence">,
): { kind: HostingDatabaseKind; createFields: Record<string, string> }[] {
  const out: { kind: HostingDatabaseKind; createFields: Record<string, string> }[] = [];
  for (const rule of equivalenceRules(type.equivalence)) {
    const kind = KIND_OF_CATEGORY[rule.category];
    if (kind && !out.some((o) => o.kind === kind))
      out.push({ kind, createFields: { ...(rule.createFields ?? {}) } });
  }
  return out;
}

const CONNECTION_KEY = /(^|_|-)(uri|url|dsn|connection)/i;

/** The output a node's connection variable reads, or null when the type has none. */
export function connectionOutputKey(
  type: Pick<ResourceTypeDefinition, "outputs" | "resourceSqlDriver">,
): string | null {
  if (type.resourceSqlDriver?.connectionStringOutputKey)
    return type.resourceSqlDriver.connectionStringOutputKey;
  const candidates = type.outputs.filter((o) => o.sensitive && CONNECTION_KEY.test(o.key));
  return candidates.length === 1 ? candidates[0]!.key : null;
}

/** A variable name for a node's connection: `ORDERS_DB` becomes `ORDERS_DB_URL`. */
export function defaultConnectionVariable(name: string): string {
  const base =
    name
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "DATABASE";
  return /^[0-9]/.test(base) ? `DB_${base}_URL` : `${base}_URL`;
}

async function typeOf(
  pluginId: string,
  resourceTypeId: string,
): Promise<ResourceTypeDefinition | null> {
  const loaded = await getPlugin(pluginId);
  return loaded?.plugin.resourceTypes.find((t) => t.id === resourceTypeId) ?? null;
}

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export async function listDatabaseOptions(
  organizationId: string,
  projectId: string,
): Promise<HostingDatabaseOption[]> {
  await requireProject(organizationId, projectId);
  const [plugins, accounts] = await Promise.all([
    loadPlugins(),
    organizationAccounts(organizationId),
  ]);
  const provisioningOrg = provisioningOrganizationId();
  const platformAccounts = provisioningOrg ? await organizationAccounts(provisioningOrg) : [];
  const options: HostingDatabaseOption[] = [];
  for (const { plugin } of plugins) {
    const manifest = plugin.manifest;
    const teamAccounts = accounts.filter((a) => a.pluginId === manifest.id);
    const provisionable = platformAccounts.some((a) => a.pluginId === manifest.id);
    for (const type of plugin.resourceTypes) {
      for (const { kind } of databaseKindsOf(type)) {
        const sources: HostingDatabaseOption["sources"] = [];
        if (provisionable && type.supportsCreate) sources.push("provisioned");
        if (teamAccounts.length > 0 && type.supportsCreate) sources.push("provider");
        if (teamAccounts.length > 0) sources.push("attached");
        if (sources.length === 0) continue;
        options.push({
          kind,
          pluginId: manifest.id,
          pluginName: manifest.displayName,
          resourceTypeId: type.id,
          resourceTypeName: type.displayName,
          sources,
          accounts: teamAccounts.map((a) => ({ id: a.id, name: a.displayName })),
          // No plugin declares database branching yet (see `NO_BRANCHING`).
          branches: false,
        });
      }
    }
  }
  return options.sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.pluginName.localeCompare(b.pluginName),
  );
}

// ---------------------------------------------------------------------------
// Creating
// ---------------------------------------------------------------------------

/** The region candidates a create form's region picker offers, with places. */
export function formRegionCandidates(
  config: CreateResourceConfig,
): { fieldKey: string; candidates: HostingRegionCandidate[] } | null {
  for (const field of config.fields) {
    if (!field.regions?.length) continue;
    const candidates: HostingRegionCandidate[] = [];
    for (const region of field.regions) {
      if (!region.place) continue;
      candidates.push({
        id: region.id,
        label: region.label,
        country: region.place.country,
        lat: region.place.lat,
        lon: region.place.lon,
        metro: region.place.metro ?? null,
        workersPlacement: region.place.workersPlacement ?? null,
      });
    }
    return { fieldKey: field.key, candidates };
  }
  return null;
}

/**
 * The fields a `provisioned` node is created with: the form's defaults, the
 * engine's `createFields`, a name, the region and the smallest size. A
 * required field none of these fills refuses, naming it.
 */
export function provisionedFields(input: {
  config: CreateResourceConfig;
  createFields: Record<string, string>;
  resourceName: string;
  region: { fieldKey: string; value: string } | null;
}): { fields: Record<string, string>; problem: string | null } {
  const fields: Record<string, string> = {};
  for (const field of input.config.fields) {
    if (field.defaultValue !== undefined) fields[field.key] = field.defaultValue;
    if (field.sizes?.length && fields[field.key] === undefined)
      fields[field.key] = field.sizes[0]!.id;
  }
  Object.assign(fields, input.createFields);
  const nameField =
    input.config.fields.find((f) => f.key === "name") ??
    input.config.fields.find((f) => /name$/i.test(f.key) && f.required);
  if (nameField) fields[nameField.key] = input.resourceName;
  if (input.region) fields[input.region.fieldKey] = input.region.value;
  const missing = input.config.fields.filter(
    (f) => f.required && !f.hidden && (fields[f.key] === undefined || fields[f.key] === ""),
  );
  return {
    fields,
    problem: missing.length
      ? `The form needs ${missing.map((f) => f.label).join(", ")}, which cannot be chosen for you.`
      : null,
  };
}

/** The deterministic provider-side name of a node: `iw-<project slug>-<node name>`. */
export function databaseResourceName(projectSlug: string, name: string): string {
  const node = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `iw-${projectSlug}-${node}`.slice(0, 63).replace(/-+$/, "");
}

async function platformAccount(
  pluginId: string,
): Promise<{ organizationId: string; accountId: string } | null> {
  const org = provisioningOrganizationId();
  if (!org) return null;
  const account = (await organizationAccounts(org)).find((a) => a.pluginId === pluginId);
  return account ? { organizationId: org, accountId: account.id } : null;
}

/**
 * The id an attached database records: the resource row's own id
 * (`{accountId}:{resourceTypeId}:{externalId}`), which is what the plugin
 * client's `getResource` and `resolveOutput` take. The picker may send either
 * that id or the provider's own (`externalId`), so both are looked up among the
 * account's live resources of the type, and anything else is refused rather
 * than recorded for the engine to fail on later.
 */
export async function attachedResource(
  organizationId: string,
  accountId: string,
  input: Pick<HostingDatabaseCreateInput, "pluginId" | "resourceTypeId" | "resourceId">,
): Promise<string> {
  const picked = input.resourceId?.trim();
  if (!picked) throw badRequest("Pick the database to attach.");
  const rows = await db
    .select({ id: resources.id })
    .from(resources)
    .where(
      and(
        eq(resources.organizationId, organizationId),
        eq(resources.accountId, accountId),
        eq(resources.pluginId, input.pluginId),
        eq(resources.resourceTypeId, input.resourceTypeId),
        isNull(resources.deletedAt),
        or(eq(resources.id, picked), eq(resources.externalId, picked)),
      ),
    )
    .limit(5);
  // An exact row id wins; an external id has to name one resource.
  const exact = rows.find((r) => r.id === picked);
  if (exact) return exact.id;
  if (rows.length === 1) return rows[0]!.id;
  throw badRequest("That database is not one of this account's resources.");
}

export async function createDatabaseNode(
  actor: HostingActor,
  projectId: string,
  input: HostingDatabaseCreateInput,
): Promise<HostingDatabase> {
  const project = await requireProject(actor.organizationId, projectId);
  const name = checkName(input.name, "Database name", 63);
  const options = await listDatabaseOptions(actor.organizationId, project.id);
  const option = options.find(
    (o) =>
      o.pluginId === input.pluginId &&
      o.resourceTypeId === input.resourceTypeId &&
      o.kind === input.kind,
  );
  if (!option)
    throw badRequest(
      `${input.pluginId} offers no ${input.kind} database of type ${input.resourceTypeId}.`,
    );
  if (!option.sources.includes(input.source)) {
    throw badRequest(
      `A ${input.kind} database from ${option.pluginName} cannot be ${input.source} here.`,
    );
  }
  const type = await typeOf(input.pluginId, input.resourceTypeId);
  if (!type) throw badRequest("Unknown resource type.");
  const output = connectionOutputKey(type);
  const variableName = input.variableName ?? defaultConnectionVariable(name);
  const variableProblem = validateHostingVariableName(variableName);
  if (variableProblem) throw badRequest(variableProblem);

  let provisioningAccountId: string | null = null;
  let accountId: string | null = null;
  if (input.source === "provisioned") {
    const limits = await hostingLimitsForOrganization(actor.organizationId);
    const [{ n } = { n: 0 }] = await db
      .select({ n: count() })
      .from(hostingDatabases)
      .where(
        and(
          eq(hostingDatabases.organizationId, actor.organizationId),
          eq(hostingDatabases.source, "provisioned"),
        ),
      );
    if (Number(n) >= limits.maxProvisionedDatabases) {
      throw conflict(`The plan allows ${limits.maxProvisionedDatabases} provisioned databases.`);
    }
    provisioningAccountId = (await platformAccount(input.pluginId))?.accountId ?? null;
    if (!provisioningAccountId) throw conflict("This server cannot provision that database.");
  } else {
    if (!input.accountId || !option.accounts.some((a) => a.id === input.accountId)) {
      throw badRequest("Pick one of your connected accounts for the database.");
    }
    accountId = input.accountId;
  }
  const attachedResourceId =
    input.source === "attached"
      ? await attachedResource(actor.organizationId, accountId!, input)
      : null;

  let row: HostingDatabaseRow;
  try {
    row = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(hostingDatabases)
        .values({
          id: newHostingId(),
          projectId: project.id,
          organizationId: actor.organizationId,
          name,
          kind: input.kind,
          source: input.source,
          pluginId: input.pluginId,
          accountId,
          provisioningAccountId,
          resourceTypeId: input.resourceTypeId,
          resourceId: attachedResourceId,
          region: null,
          previewStrategy: input.previewStrategy ?? "shared",
          status: "creating",
          statusMessage: output
            ? null
            : "The resource type names no connection value, so no variable was added.",
          nextCheckAt: new Date(),
        })
        .returning();
      if (output) {
        await tx.insert(hostingVariables).values({
          id: newHostingId(),
          projectId: project.id,
          organizationId: actor.organizationId,
          environmentId: null,
          serviceId: null,
          name: variableName,
          kind: "database",
          databaseId: inserted!.id,
          databaseOutput: output,
        });
      }
      return inserted!;
    });
  } catch (err) {
    if (isUniqueViolation(err))
      throw conflict(`${name} or the variable ${variableName} already exists in the project.`);
    throw err;
  }

  // A team's form fields exist only in this request: create now. Anything
  // else (provisioned, attached) the database pass does, from the row.
  if (input.source === "provider") {
    try {
      row = await createInTeamAccount(row, input.fields ?? {}, type);
    } catch (err) {
      row = await setDatabase(row.id, {
        status: "failed",
        statusMessage: describeError(err),
        nextCheckAt: null,
      });
    }
  }
  return toHostingDatabase(row);
}

async function setDatabase(
  id: string,
  patch: Partial<typeof hostingDatabases.$inferInsert>,
): Promise<HostingDatabaseRow> {
  const [row] = await db
    .update(hostingDatabases)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(hostingDatabases.id, id))
    .returning();
  if (!row) throw notFound("Database not found");
  return row;
}

/** Create through the plugin and record the resource; the id is on the row before anything else can throw. */
async function createResource(
  row: HostingDatabaseRow,
  account: AccountClient,
  organizationId: string,
  fields: Record<string, string>,
): Promise<HostingDatabaseRow> {
  const create = requireMethod(account, "createResource");
  const held = holdSecretWrites();
  const outcome = normalizeResourceCreateResult(
    await held.run(() => create(row.resourceTypeId, account.accountId, fields)),
  );
  const resource = outcome.resource;
  const updated = await setDatabase(row.id, {
    resourceId: resource.id,
    statusMessage: outcome.warnings.map((w) => w.message).join(" ") || null,
    nextCheckAt: new Date(Date.now() + DATABASE_POLL_MS),
  });
  await upsertCreatedResource({
    organizationId,
    pluginId: row.pluginId,
    resourceTypeId: row.resourceTypeId,
    accountId: account.accountId,
    resource,
  });
  await held.flush();
  for (const state of resource.secretStates ?? []) {
    if (state.resolution.kind !== "plaintext") continue;
    await setLiteralSecretState(resource.id, state.fieldKey, state.resolution.value).catch(
      (err: unknown) => {
        console.error(
          `[hosting] database ${row.id}: a secret state was not kept: ${describeError(err)}`,
        );
      },
    );
  }
  return updated;
}

async function createInTeamAccount(
  row: HostingDatabaseRow,
  formFields: Record<string, unknown>,
  type: ResourceTypeDefinition,
): Promise<HostingDatabaseRow> {
  if (!row.accountId) throw new Error("The database has no account.");
  const account = await accountClient(row.organizationId, row.accountId);
  const createFields = databaseKindsOf(type).find((k) => k.kind === row.kind)?.createFields ?? {};
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(formFields)) {
    if (value !== undefined && value !== null) fields[key] = String(value);
  }
  Object.assign(fields, createFields);
  return createResource(row, account, row.organizationId, fields);
}

/** Create a `provisioned` node in the platform's account, in the project's location. */
async function createProvisioned(row: HostingDatabaseRow): Promise<HostingDatabaseRow> {
  const organizationId = provisioningOrganizationId();
  if (!organizationId || !row.provisioningAccountId)
    throw new Error("This server cannot provision databases.");
  const type = await typeOf(row.pluginId, row.resourceTypeId);
  if (!type) throw new Error("The resource type is gone.");
  const account = await accountClient(organizationId, row.provisioningAccountId);
  const config = await requireMethod(account, "getCreateConfig")(row.resourceTypeId);
  const [project, production] = await Promise.all([
    requireProject(row.organizationId, row.projectId),
    productionEnvironment(row.projectId),
  ]);
  const regions = formRegionCandidates(config);
  let region: { fieldKey: string; value: string } | null = null;
  if (regions) {
    const resolution = resolveHostingLocation({
      location: production.location,
      placements: [{ placementKey: "db", candidates: regions.candidates, pluginId: row.pluginId }],
    });
    const placed = resolution.placements[0];
    if (!placed?.region) {
      throw new Error(placed?.refused ?? `${row.pluginId} has no region for this location.`);
    }
    region = { fieldKey: regions.fieldKey, value: placed.region };
  }
  const { fields, problem } = provisionedFields({
    config,
    createFields: databaseKindsOf(type).find((k) => k.kind === row.kind)?.createFields ?? {},
    resourceName: databaseResourceName(project.slug, row.name),
    region,
  });
  if (problem) throw new Error(problem);
  await setDatabase(row.id, { region: region?.value ?? null });
  return createResource(row, account, organizationId, fields);
}

/** Who holds a node's resource: the platform's account or the team's. */
function holder(row: HostingDatabaseRow): { organizationId: string; accountId: string } | null {
  if (row.source === "provisioned") {
    const org = provisioningOrganizationId();
    return org && row.provisioningAccountId
      ? { organizationId: org, accountId: row.provisioningAccountId }
      : null;
  }
  return row.accountId ? { organizationId: row.organizationId, accountId: row.accountId } : null;
}

/** Whether a created node is up: by its type's run-state field, else by its connection value. */
async function nodeReady(row: HostingDatabaseRow, account: AccountClient): Promise<boolean> {
  const type = await typeOf(row.pluginId, row.resourceTypeId);
  if (!type || !row.resourceId) return false;
  const statusKey = type.lifecycle?.statusFieldKey;
  const running = type.lifecycle?.runningValues;
  if (statusKey && running?.length) {
    const resource = await account.client.getResource(
      row.resourceTypeId,
      row.resourceId,
      account.accountId,
    );
    const value = resource?.fields?.[statusKey];
    return (
      typeof value === "string" && running.some((v) => v.toLowerCase() === value.toLowerCase())
    );
  }
  const output = connectionOutputKey(type);
  if (!output) {
    return (
      (await account.client.getResource(row.resourceTypeId, row.resourceId, account.accountId)) !==
      null
    );
  }
  const value = await account.client.resolveOutput(
    row.resourceTypeId,
    row.resourceId,
    output,
    account.accountId,
  );
  return typeof value === "string" && value.length > 0;
}

// ---------------------------------------------------------------------------
// Deleting and moving
// ---------------------------------------------------------------------------

export async function deleteDatabaseNode(
  actor: HostingActor,
  projectId: string,
  databaseId: string,
): Promise<void> {
  const project = await requireProject(actor.organizationId, projectId);
  const [row] = await db
    .select()
    .from(hostingDatabases)
    .where(and(eq(hostingDatabases.id, databaseId), eq(hostingDatabases.projectId, project.id)))
    .limit(1);
  if (!row) throw notFound("Database not found");
  if (row.status === "deleting") return;
  await setDatabase(row.id, {
    status: "deleting",
    // Ours: kept whole for the retention window, then removed. A team's: detached at once.
    finalBackupUntil:
      row.source === "provisioned" && row.resourceId
        ? new Date(Date.now() + PROVISIONED_RETENTION_MS)
        : null,
    statusMessage:
      row.source === "provisioned"
        ? "Detached. The database is kept for 7 days before it is removed."
        : "Detached. The database stays in your account.",
    nextCheckAt: new Date(),
  });
  // Nothing reads it from here on.
  await db.delete(hostingVariables).where(eq(hostingVariables.databaseId, row.id));
}

/**
 * Moving a node to another account. No plugin declares a transfer, and a
 * dump and restore between providers is not automated, so this refuses with
 * what to do instead.
 */
export async function moveDatabaseNode(
  actor: HostingActor,
  projectId: string,
  databaseId: string,
  accountId: string,
): Promise<HostingDatabase> {
  const project = await requireProject(actor.organizationId, projectId);
  const [row] = await db
    .select()
    .from(hostingDatabases)
    .where(and(eq(hostingDatabases.id, databaseId), eq(hostingDatabases.projectId, project.id)))
    .limit(1);
  if (!row) throw notFound("Database not found");
  if (row.accountId === accountId) return toHostingDatabase(row);
  throw conflict(
    "Moving a database between accounts is not automated yet: create a new node in the other account, copy the data with the engine's dump and restore, point the variable at it, then remove this one.",
  );
}

// ---------------------------------------------------------------------------
// The database pass
// ---------------------------------------------------------------------------

/** Advance one node: create, wait for ready, or finish a deletion. */
export async function advanceDatabase(row: HostingDatabaseRow, now = new Date()): Promise<void> {
  if (row.status === "creating") {
    if (!row.resourceId) {
      if (row.source === "provisioned") {
        await createProvisioned(row);
        return;
      }
      // A team's create that never recorded its id: the form is gone with its request.
      await setDatabase(row.id, {
        status: "failed",
        statusMessage: "Creating it was interrupted; remove the node and add it again.",
        nextCheckAt: null,
      });
      return;
    }
    const who = holder(row);
    if (!who) {
      await setDatabase(row.id, {
        status: "failed",
        statusMessage: "Its account is gone.",
        nextCheckAt: null,
      });
      return;
    }
    const account = await accountClient(who.organizationId, who.accountId);
    if (await nodeReady(row, account)) {
      await setDatabase(row.id, { status: "ready", nextCheckAt: null });
    } else {
      await setDatabase(row.id, { nextCheckAt: new Date(now.getTime() + DATABASE_POLL_MS) });
    }
    return;
  }
  if (row.status === "deleting") {
    if (row.source === "provisioned" && row.resourceId) {
      if (row.finalBackupUntil && row.finalBackupUntil > now) {
        await setDatabase(row.id, { nextCheckAt: row.finalBackupUntil });
        return;
      }
      const who = holder(row);
      if (who) {
        const account = await accountClient(who.organizationId, who.accountId);
        const type = await typeOf(row.pluginId, row.resourceTypeId);
        if (!type?.supportsDelete) {
          await setDatabase(row.id, {
            statusMessage: "Its plugin cannot delete it; it needs removing by hand.",
            nextCheckAt: null,
          });
          console.error(`[hosting] provisioned database ${row.id} cannot be deleted by its plugin`);
          return;
        }
        await requireMethod(account, "deleteResource")(
          row.resourceTypeId,
          row.resourceId,
          account.accountId,
        );
      }
    }
    // A team's database is detached only: the row goes, the database stays.
    await db.delete(hostingDatabases).where(eq(hostingDatabases.id, row.id));
  }
}

export async function runDatabasePass(limit = 20, now = new Date()): Promise<number> {
  const due = await db
    .select()
    .from(hostingDatabases)
    .where(
      and(
        or(eq(hostingDatabases.status, "creating"), eq(hostingDatabases.status, "deleting")),
        or(isNull(hostingDatabases.nextCheckAt), lte(hostingDatabases.nextCheckAt, now)),
      ),
    )
    .orderBy(asc(hostingDatabases.nextCheckAt))
    .limit(limit);
  let advanced = 0;
  for (const row of due) {
    // Claimed by pushing its check out first, so a second pass leaves it alone.
    const [claimed] = await db
      .update(hostingDatabases)
      .set({ nextCheckAt: new Date(now.getTime() + 5 * 60_000) })
      .where(
        and(
          eq(hostingDatabases.id, row.id),
          row.nextCheckAt
            ? eq(hostingDatabases.nextCheckAt, row.nextCheckAt)
            : isNull(hostingDatabases.nextCheckAt),
        ),
      )
      .returning({ id: hostingDatabases.id });
    if (!claimed) continue;
    try {
      await advanceDatabase(row, now);
      advanced++;
    } catch (err) {
      const message = describeError(err);
      console.error(`[hosting] database ${row.id}: ${message}`);
      if (row.status === "creating" && !row.resourceId && !retryableError(err)) {
        await setDatabase(row.id, { status: "failed", statusMessage: message, nextCheckAt: null });
      } else {
        await setDatabase(row.id, {
          statusMessage: `Retrying: ${message}`,
          nextCheckAt: new Date(now.getTime() + DATABASE_POLL_MS),
        });
      }
    }
  }
  return advanced;
}

/** Provisioned nodes with a resource, for metering. */
export async function provisionedDatabases() {
  return db
    .select()
    .from(hostingDatabases)
    .where(and(eq(hostingDatabases.source, "provisioned"), isNotNull(hostingDatabases.resourceId)));
}
