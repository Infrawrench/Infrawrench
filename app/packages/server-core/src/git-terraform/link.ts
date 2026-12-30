// Record the same workspace rows in the forge database fixtures that
// the Pog Terraform reconciliation pass writes in production.
import { eq } from "drizzle-orm";
import type { MatchBasis } from "@infrawrench/git-terraform";
import { db } from "../db/client.js";
import { gitTerraformManagedResources, gitTerraformWorkspaces } from "../db/schema.js";

export interface ManagedRow {
  address: string;
  terraformType: string;
  provider: string | null;
  label: string | null;
  resourceId: string | null;
  matchedBy: MatchBasis | null;
}

/** Replaces a workspace's managed resources with `rows`, and records which state they are from. */
export async function replaceManagedResources(
  workspace: { id: string; organizationId: string },
  stateVersionId: string | null,
  rows: readonly ManagedRow[],
  linked: boolean,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .delete(gitTerraformManagedResources)
      .where(eq(gitTerraformManagedResources.workspaceId, workspace.id));
    // An address is unique in a state; a document that repeats one keeps the first.
    const seen = new Set<string>();
    const values = rows
      .filter((row) => (seen.has(row.address) ? false : (seen.add(row.address), true)))
      .map((row) => ({
        id: crypto.randomUUID(),
        workspaceId: workspace.id,
        organizationId: workspace.organizationId,
        stateVersionId,
        ...row,
      }));
    for (let i = 0; i < values.length; i += 500) {
      await tx.insert(gitTerraformManagedResources).values(values.slice(i, i + 500));
    }
    await tx
      .update(gitTerraformWorkspaces)
      .set({
        linkedAt: new Date(),
        ...(linked ? { linkedStateVersionId: stateVersionId } : {}),
      })
      .where(eq(gitTerraformWorkspaces.id, workspace.id));
  });
}
