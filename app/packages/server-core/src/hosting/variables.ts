/**
 * Resolving a service's variables at upload: plain values, secrets opened
 * from their sealed column, and database references resolved through the
 * database's plugin (`resolveOutput`). The values exist only in memory on
 * their way to the target; release records keep references
 * (`release.variables`), and nothing here logs a value.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db/client.js";
import { hostingDatabaseBranches, hostingDatabases } from "../db/hosting-schema.js";
import { accountClient } from "./accounts.js";
import { provisioningOrganizationId } from "./config.js";
import { environmentVariables, variablesForService } from "./scope.js";
import type { HostingEnvironmentRow, HostingReleaseRow } from "./store-shared.js";
import { openHostingSecret } from "./store-variables.js";

type DatabaseRow = typeof hostingDatabases.$inferSelect;

/** Which account and resource a database variable reads in this environment; null: none. */
export async function databaseTarget(
  database: DatabaseRow,
  environment: Pick<HostingEnvironmentRow, "id" | "kind" | "organizationId">,
): Promise<{ organizationId: string; accountId: string; resourceId: string } | null> {
  const account =
    database.source === "provisioned"
      ? database.provisioningAccountId
        ? {
            organizationId: provisioningOrganizationId() ?? "",
            accountId: database.provisioningAccountId,
          }
        : null
      : database.accountId
        ? { organizationId: environment.organizationId, accountId: database.accountId }
        : null;
  if (!account || !account.organizationId) return null;
  let resourceId = database.resourceId;
  if (environment.kind === "preview" && database.previewStrategy !== "shared") {
    const [branch] = await db
      .select()
      .from(hostingDatabaseBranches)
      .where(
        and(
          eq(hostingDatabaseBranches.databaseId, database.id),
          eq(hostingDatabaseBranches.environmentId, environment.id),
        ),
      )
      .limit(1);
    // A preview without its own copy gets no connection: never production's data.
    resourceId = branch?.status === "ready" ? branch.resourceId : null;
  }
  return resourceId ? { ...account, resourceId } : null;
}

/** One resolved variable: secrets and database values are sent as secrets wherever a target tells them apart. */
export interface ResolvedVariable {
  value: string;
  secret: boolean;
}

/** The environment variables one service runs with, as plain strings. */
export async function serviceEnvironment(
  release: Pick<HostingReleaseRow, "projectId" | "variables">,
  environment: HostingEnvironmentRow,
  serviceId: string,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [name, v] of Object.entries(await serviceVariables(release, environment, serviceId))) {
    out[name] = v.value;
  }
  return out;
}

/** The environment variables one service runs with. Throws when a reference cannot resolve. */
export async function serviceVariables(
  release: Pick<HostingReleaseRow, "projectId" | "variables">,
  environment: HostingEnvironmentRow,
  serviceId: string,
): Promise<Record<string, ResolvedVariable>> {
  const names = new Set(
    release.variables
      .filter((v) => v.serviceId === serviceId || v.serviceId === null)
      .map((v) => v.name),
  );
  const rows = variablesForService(
    await environmentVariables(release.projectId, environment.id),
    serviceId,
  );
  const databaseIds = [...rows.values()].flatMap((r) =>
    r.kind === "database" && r.databaseId ? [r.databaseId] : [],
  );
  const databases = databaseIds.length
    ? await db.select().from(hostingDatabases).where(inArray(hostingDatabases.id, databaseIds))
    : [];
  const env: Record<string, ResolvedVariable> = {};
  for (const [name, row] of rows) {
    if (!names.has(name)) continue;
    if (row.kind === "plain") env[name] = { value: row.plainValue ?? "", secret: false };
    else if (row.kind === "secret") {
      if (row.sealedValue) {
        env[name] = { value: await openHostingSecret(row.id, row.sealedValue), secret: true };
      }
    } else {
      const database = databases.find((d) => d.id === row.databaseId);
      if (!database || !row.databaseOutput) continue;
      const target = await databaseTarget(database, environment);
      if (!target) continue;
      const account = await accountClient(target.organizationId, target.accountId);
      const value = await account.client.resolveOutput(
        database.resourceTypeId,
        target.resourceId,
        row.databaseOutput,
        target.accountId,
      );
      if (typeof value === "string") env[name] = { value, secret: true };
    }
  }
  return env;
}
