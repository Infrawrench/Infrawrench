/**
 * The system role rows (owner, admin, member) of an organisation: making
 * sure they exist and reading one. Apart from the resolver so that what
 * only needs a role row (creating an organisation, which the forge's
 * workspace checkout does) does not load the resolver's break-glass,
 * approvals and alerting graph, which reaches every provider plugin.
 */
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { db } from "../db/client";
import { roles } from "../db/schema";
import { SYSTEM_ROLE_DEFINITIONS, type SystemRoleKey, systemRolePermissions } from "./system-roles";

export interface ResolvedRole {
  id: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  systemKey: SystemRoleKey | null;
  permissions: readonly string[];
}

/**
 * Idempotently ensure the three system role rows (owner/admin/member) exist
 * for the given org. Safe to call on every membership change.
 */
export async function ensureSystemRoles(organizationId: string): Promise<void> {
  const existing = await db
    .select({ systemKey: roles.systemKey })
    .from(roles)
    .where(and(eq(roles.organizationId, organizationId), eq(roles.isSystem, true)));
  const present = new Set(existing.map((r) => r.systemKey));
  const toInsert = (Object.keys(SYSTEM_ROLE_DEFINITIONS) as SystemRoleKey[])
    .filter((key) => !present.has(key))
    .map((key) => {
      const def = SYSTEM_ROLE_DEFINITIONS[key];
      return {
        id: randomUUID(),
        organizationId,
        name: def.name,
        description: def.description,
        isSystem: true,
        systemKey: key,
        permissions: [],
      };
    });
  if (toInsert.length > 0) {
    await db.insert(roles).values(toInsert).onConflictDoNothing();
  }
}

/** Returns the system role row for `(orgId, systemKey)`, ensuring it exists first. */
export async function getSystemRole(
  organizationId: string,
  systemKey: SystemRoleKey,
): Promise<ResolvedRole> {
  await ensureSystemRoles(organizationId);
  const rows = await db
    .select()
    .from(roles)
    .where(and(eq(roles.organizationId, organizationId), eq(roles.systemKey, systemKey)))
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error(`System role ${systemKey} missing for org ${organizationId}`);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    isSystem: true,
    systemKey,
    permissions: systemRolePermissions(systemKey) ?? [],
  };
}
