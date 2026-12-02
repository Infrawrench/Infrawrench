/**
 * The provision step: what has to exist before anything uploads.
 *
 * - Database nodes the release's variables reference are `ready` (the
 *   database pass creates them; this step waits, and fails the release when
 *   one failed).
 * - A preview environment's copy of each database whose preview strategy is
 *   not `shared`: a `hosting_database_branches` row, recorded before anything
 *   is created. No plugin declares database branching yet, so the row is
 *   recorded `failed` with the reason and the preview runs without that
 *   database (never on production's data); the plan says so.
 * - The environment's custom hostnames exist at Cloudflare (the domain pass
 *   does the same; doing it here means a first deploy does not wait for it).
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "../db/client.js";
import { hostingDatabaseBranches, hostingDatabases, hostingDomains } from "../db/hosting-schema.js";
import { describeError } from "./http.js";
import { createPendingHostname } from "./domains.js";
import { releaseScope } from "./scope.js";
import { newHostingId } from "./store-shared.js";
import type { StepContext, StepOutcome } from "./steps.js";

export const PROVISION_POLL_MS = 20_000;

/** Why a preview gets no copy of a database, when it does not. */
export const NO_BRANCHING =
  "No plugin declares database branching yet, so this preview has no copy of the database. Set the node's preview strategy to shared to use the same database, or attach one for previews.";

export async function provisionStep({ release }: StepContext): Promise<StepOutcome> {
  const scope = await releaseScope(release);
  if (!scope) return { kind: "fail", message: "The project or environment is gone." };
  const { environment } = scope;

  const ids = release.variables.flatMap((v) =>
    v.ref.startsWith("database:") ? [v.ref.split(":")[1] ?? ""] : [],
  );
  const databases = ids.length
    ? await db
        .select()
        .from(hostingDatabases)
        .where(
          and(eq(hostingDatabases.projectId, release.projectId), inArray(hostingDatabases.id, ids)),
        )
    : [];
  const failed = databases.filter((d) => d.status === "failed");
  if (failed.length > 0) {
    return {
      kind: "fail",
      message: failed
        .map((d) => `The database ${d.name} failed: ${d.statusMessage ?? "unknown"}`)
        .join("; "),
    };
  }
  const waiting = databases.filter((d) => d.status !== "ready");
  if (waiting.length > 0) {
    return {
      kind: "wait",
      afterMs: PROVISION_POLL_MS,
      message: `Waiting for ${waiting.map((d) => d.name).join(", ")}`,
    };
  }

  if (environment.kind === "preview") {
    for (const database of databases) {
      if (database.previewStrategy === "shared") continue;
      await db
        .insert(hostingDatabaseBranches)
        .values({
          id: newHostingId(),
          databaseId: database.id,
          environmentId: environment.id,
          organizationId: environment.organizationId,
          resourceId: null,
          status: "failed",
          statusMessage: NO_BRANCHING,
        })
        .onConflictDoNothing();
    }
  }

  const pending = await db
    .select()
    .from(hostingDomains)
    .where(
      and(
        eq(hostingDomains.environmentId, environment.id),
        eq(hostingDomains.kind, "custom"),
        eq(hostingDomains.status, "pending"),
        isNull(hostingDomains.providerId),
      ),
    );
  for (const domain of pending) {
    try {
      await createPendingHostname(domain);
    } catch (err) {
      // The domain pass tries again; a custom hostname never holds up a deploy.
      console.error(
        `[hosting] custom hostname ${domain.id} not created yet: ${describeError(err)}`,
      );
    }
  }
  return { kind: "done", message: null };
}
