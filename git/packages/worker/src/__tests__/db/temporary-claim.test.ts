/**
 * Claimable temporary organisations and users merging into existing orgs or
 * users, against a real Postgres.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gitNamespaces, gitRepositories, organizations } from "@infrawrench/server-core/db/schema";
import { verifyAccessToken } from "../../auth/tokens";
import { db } from "../../db/client";
import { findAccessTokenByHash } from "../../db/tokens";
import { type Person, type World, configured, makeWorld } from "./world";

describe.skipIf(!configured)("temporary account claim merging", () => {
  let world: World;
  let alice: Person, bob: Person;
  let acme: { id: string; slug: string };
  let others: { id: string; slug: string };
  const cleanupOrgIds: string[] = [];

  beforeAll(async () => {
    world = makeWorld();
    [alice, bob] = (await Promise.all(["alice", "bob"].map((name) => world.person(name)))) as [
      Person,
      Person,
    ];
    acme = await world.organization("acme", { paid: true, members: [[alice, "owner"]] });
    others = await world.organization("others", { paid: true, members: [[bob, "owner"]] });
    await world.repository(alice, acme.slug, "shared");
  });

  afterAll(async () => {
    if (!world) return;
    for (const id of cleanupOrgIds) {
      await db.delete(organizations).where(eq(organizations.id, id));
    }
    await world.cleanup();
  });

  const createRepoWithTempToken = async (token: string, owner: string, name: string) => {
    const verified = await verifyAccessToken(token, findAccessTokenByHash);
    if (!verified) return { status: 401, body: null };
    return world.call("POST", "/api/repos", {
      principal: {
        kind: "user",
        via: "token",
        userId: verified.userId,
        tokenId: verified.tokenId,
        scopes: verified.scopes,
      },
      body: { owner, name, visibility: "public" },
    });
  };

  it("merges a temporary org into an existing org, disambiguates collisions, and refuses non-members", async () => {
    const created = await world.call("POST", "/api/temporary/orgs", {
      body: { name: "Temp Merge Org" },
    });
    expect(created.status).toBe(200);
    cleanupOrgIds.push(created.body.organizationId);
    const { claimCode, token, namespace } = created.body;

    expect((await createRepoWithTempToken(token, namespace, "shared")).status).toBe(200);
    expect((await createRepoWithTempToken(token, namespace, "fresh")).status).toBe(200);

    // Lookup lists orgs alice can merge into, not bob's org.
    const lookup = await world.call("POST", "/api/temporary/claim/lookup", {
      as: alice,
      body: { code: claimCode },
    });
    expect(lookup.status).toBe(200);
    expect(lookup.body.claimerOrganizations).toEqual([
      { id: acme.id, name: "acme", namespace: acme.slug },
    ]);

    // Merging into an org the caller does not belong to is forbidden.
    const forbidden = await world.call("POST", "/api/temporary/claim", {
      as: alice,
      body: { code: claimCode, targetKind: "org", targetOrganizationId: others.id },
    });
    expect(forbidden.status).toBe(403);

    // Merge into alice's existing org acme.
    const merged = await world.call("POST", "/api/temporary/claim", {
      as: alice,
      body: { code: claimCode, targetKind: "org", targetOrganizationId: acme.id },
    });
    expect(merged.status).toBe(200);
    expect(merged.body).toMatchObject({
      kind: "org",
      namespace: acme.slug,
      organizationId: acme.id,
      merged: true,
      mergedIntoExistingUser: false,
      repositoriesMoved: 2,
      renamedRepositories: [{ from: "shared", to: "shared-migrated" }],
    });

    // Temporary slug is freed and temp token is revoked.
    expect(
      await db
        .select()
        .from(gitNamespaces)
        .where(eq(gitNamespaces.slugLower, namespace.toLowerCase())),
    ).toEqual([]);
    expect((await createRepoWithTempToken(token, acme.slug, "after-claim")).status).toBe(401);

    const moved = await db
      .select({ name: gitRepositories.name })
      .from(gitRepositories)
      .innerJoin(gitNamespaces, eq(gitNamespaces.id, gitRepositories.namespaceId))
      .where(eq(gitNamespaces.organizationId, acme.id));
    expect(moved.map((r) => r.name).sort()).toEqual(["fresh", "shared", "shared-migrated"]);
  });

  it("merges a temporary org into an existing personal user account", async () => {
    const created = await world.call("POST", "/api/temporary/orgs", {
      body: { name: "Temp Org To User" },
    });
    expect(created.status).toBe(200);
    cleanupOrgIds.push(created.body.organizationId);
    const { claimCode, token, namespace } = created.body;

    expect((await createRepoWithTempToken(token, namespace, "from-org")).status).toBe(200);

    const merged = await world.call("POST", "/api/temporary/claim", {
      as: alice,
      body: { code: claimCode, targetKind: "user" },
    });
    expect(merged.status).toBe(200);
    expect(merged.body).toMatchObject({
      kind: "user",
      namespace: alice.username,
      merged: true,
      mergedIntoExistingUser: true,
      repositoriesMoved: 1,
    });
    expect(
      (await world.call("GET", `/api/repos/${alice.username}/from-org`, { as: alice })).status,
    ).toBe(200);
  });

  it("merges a temporary user into an existing organisation", async () => {
    const created = await world.call("POST", "/api/temporary/users", {
      body: { displayName: "Temp User To Org" },
    });
    expect(created.status).toBe(200);
    cleanupOrgIds.push(created.body.organizationId);
    const { claimCode, token, namespace } = created.body;

    expect((await createRepoWithTempToken(token, namespace, "from-user")).status).toBe(200);

    const merged = await world.call("POST", "/api/temporary/claim", {
      as: bob,
      body: { code: claimCode, targetKind: "org", targetOrganizationId: others.id },
    });
    expect(merged.status).toBe(200);
    expect(merged.body).toMatchObject({
      kind: "org",
      namespace: others.slug,
      organizationId: others.id,
      merged: true,
      mergedIntoExistingUser: false,
      repositoriesMoved: 1,
    });
    expect(
      (await world.call("GET", `/api/repos/${others.slug}/from-user`, { as: bob })).status,
    ).toBe(200);
  });
});
