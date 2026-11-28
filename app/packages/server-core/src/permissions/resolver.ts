import { and, eq } from "drizzle-orm";
import { activeElevations, type ActiveElevation } from "../access/break-glass";

export type { ActiveElevation };
import { db } from "../db/client";
import { organizationMembers, roles } from "../db/schema";
import { type SystemRoleKey, isSystemRoleKey, systemRolePermissions } from "./system-roles";
import { getSystemRole, type ResolvedRole } from "./system-role-rows";

export { ensureSystemRoles, getSystemRole, type ResolvedRole } from "./system-role-rows";

/**
 * Permissions for one role row. System rows resolve from code (the stored
 * array is ignored); custom rows are their stored list, verbatim.
 *
 * Nothing is expanded here, deliberately. Grants written before workflows had
 * permissions of their own were rewritten in place by migration
 * `0055_grandfather_workflow_permissions`, so a stored array already says
 * everything the role grants, and a role written after that means exactly
 * what it says, including one that hands out `workflows:write` while
 * withholding `workflows:approve`.
 */
function rolePermissions(row: {
  isSystem: boolean;
  systemKey: string | null;
  permissions: string[] | null;
}): readonly string[] {
  const systemKey = isSystemRoleKey(row.systemKey) ? row.systemKey : null;
  if (row.isSystem && systemKey) return systemRolePermissions(systemKey) ?? [];
  return row.permissions ?? [];
}

export type Principal =
  { kind: "user"; userId: string } | { kind: "apiKey"; scopes: readonly string[] };

export interface EffectiveAccess {
  permissions: readonly string[];
  role: ResolvedRole | null;
  /**
   * Live break-glass grants folded into `permissions`, or `[]`.
   *
   * Surfaced separately so a caller can say *why* someone can do something:
   * "you have this until 14:32 because you asked for it" is a materially
   * different statement from "your role grants this", and an interface that
   * cannot tell them apart quietly normalises elevation.
   */
  elevations: readonly ActiveElevation[];
}

export interface ResolveOptions {
  /**
   * Fold in live break-glass grants. Default true, for a person at a keyboard
   * their elevation *is* part of what they can currently do.
   *
   * **API keys pass false.** A break-glass grant is authority handed to a human
   * for a bounded window on a stated reason; letting it flow into unattended
   * credentials the human minted earlier is exactly the failure this feature
   * exists to prevent. `auth/effective-permissions.ts` is the caller that sets
   * it, and it is the only one that should.
   */
  includeElevation?: boolean;
}

/**
 * Resolve the effective permissions for a principal in an organization.
 *
 * - For session users, returns the permissions of their assigned role
 *   (falling back to the legacy `organization_members.role` text column if
 *   `roleId` is not yet backfilled).
 * - For API keys, returns the key's stored scopes verbatim.
 */
export async function resolveEffectivePermissions(
  organizationId: string,
  principal: Principal,
  opts: ResolveOptions = {},
): Promise<EffectiveAccess> {
  if (principal.kind === "apiKey") {
    return { permissions: principal.scopes, role: null, elevations: [] };
  }

  // Resolved alongside the role rather than after it: the two reads are
  // independent, and a person's effective set is the union, so serializing
  // them would add a round-trip to every authenticated request for nothing.
  const elevationsPromise =
    opts.includeElevation === false
      ? Promise.resolve([] as ActiveElevation[])
      : activeElevations(organizationId, principal.userId);

  const memberships = await db
    .select({
      roleId: organizationMembers.roleId,
      legacyRole: organizationMembers.role,
    })
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.userId, principal.userId),
        eq(organizationMembers.organizationId, organizationId),
      ),
    )
    .limit(1);
  const m = memberships[0];
  const elevations = await elevationsPromise;
  // A non-member gets nothing, elevation or not: a grant is scoped to a
  // membership, and honouring one after the membership went would be a way for
  // a removed member to keep access.
  if (!m) return { permissions: [], role: null, elevations: [] };

  /**
   * Role permissions plus any live grants. Union, never intersection: the
   * point of an elevation is to hold something the role does not.
   */
  const withElevation = (rolePerms: readonly string[]): readonly string[] => {
    if (elevations.length === 0) return rolePerms;
    const out = [...rolePerms];
    for (const elevation of elevations) {
      for (const permission of elevation.permissions) {
        if (!out.includes(permission)) out.push(permission);
      }
    }
    return out;
  };

  if (m.roleId) {
    const rows = await db.select().from(roles).where(eq(roles.id, m.roleId)).limit(1);
    const r = rows[0];
    if (r) {
      const isSystem = r.isSystem;
      const systemKey = isSystemRoleKey(r.systemKey) ? r.systemKey : null;
      const permissions = rolePermissions(r);
      return {
        permissions: withElevation(permissions),
        role: {
          id: r.id,
          name: r.name,
          description: r.description,
          isSystem,
          systemKey,
          // The role reports what the *role* grants. Folding the elevation in
          // here too would make the role editor show a permission nobody
          // assigned and that vanishes on its own an hour later.
          permissions,
        },
        elevations,
      };
    }
  }

  // Fallback: legacy text role column. Treat as a system role.
  if (isSystemRoleKey(m.legacyRole)) {
    const role = await getSystemRole(organizationId, m.legacyRole);
    return { permissions: withElevation(role.permissions), role, elevations };
  }
  return { permissions: withElevation([]), role: null, elevations };
}

/**
 * Ensure the membership row points at a real role row. If the user has no
 * `roleId`, looks up the matching system role (creating system rows if needed)
 * and assigns it. Returns the assigned role.
 */
export async function backfillMembershipRole(
  organizationId: string,
  userId: string,
): Promise<ResolvedRole | null> {
  const rows = await db
    .select({
      id: organizationMembers.id,
      roleId: organizationMembers.roleId,
      legacyRole: organizationMembers.role,
    })
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.userId, userId),
        eq(organizationMembers.organizationId, organizationId),
      ),
    )
    .limit(1);
  const m = rows[0];
  if (!m) return null;
  if (m.roleId) {
    const existing = await db.select().from(roles).where(eq(roles.id, m.roleId)).limit(1);
    const r = existing[0];
    if (r) {
      const systemKey = isSystemRoleKey(r.systemKey) ? r.systemKey : null;
      const permissions = rolePermissions(r);
      return {
        id: r.id,
        name: r.name,
        description: r.description,
        isSystem: r.isSystem,
        systemKey,
        permissions,
      };
    }
  }
  const key: SystemRoleKey = isSystemRoleKey(m.legacyRole) ? m.legacyRole : "member";
  const role = await getSystemRole(organizationId, key);
  await db
    .update(organizationMembers)
    .set({ roleId: role.id })
    .where(eq(organizationMembers.id, m.id));
  return role;
}
