/**
 * The hosting store against a real Postgres: a project with its production
 * environment and platform domain, services within the plan, a preview
 * environment, a route table checked against its placements, a secret sealed
 * in its row and masked in every answer, a routed service kept, and the
 * `hosting` live topic's signal running on the tables it reads.
 *
 * Skipped unless DATABASE_URL is set, migrations applied, scratch databases
 * only: it writes one organisation (and through it every hosting row) and
 * deletes it after.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const configured = !!process.env["DATABASE_URL"];

const suffix = randomUUID().slice(0, 8);
const org = `test-org-hosting-${suffix}`;
const actor = { organizationId: org, userId: null, displayName: "test" };
const otherOrg = `test-org-hosting-other-${suffix}`;
const owner = `acme-${suffix}`;
const location = { kind: "area" as const, area: "western-europe", jurisdiction: null };
const ours = { kind: "infrawrench" as const };

describe.skipIf(!configured)("the hosting store", () => {
  async function modules() {
    const { db } = await import("../../db/client");
    const schema = await import("../../db/schema");
    const store = await import("../../hosting/store");
    const { HostingError } = await import("../../hosting/errors");
    const { LIVE_TOPIC_DEFINITIONS } = await import("../../live/topics");
    return { db, schema, store, HostingError, LIVE_TOPIC_DEFINITIONS };
  }

  beforeAll(async () => {
    process.env["HOSTING_APP_DOMAIN"] ??= "apps.example.test";
    process.env["ENCRYPTION_MASTER_KEY"] ??= Buffer.alloc(32, 5).toString("base64");
    const { db, schema } = await modules();
    await db.insert(schema.organizations).values([
      { id: org, displayName: "Hosting test" },
      { id: otherOrg, displayName: "Hosting test (other)" },
    ]);
    // The forge namespace `acme-<suffix>` is this organisation's.
    await db.insert(schema.gitNamespaces).values({
      id: `ns-${suffix}`,
      slug: owner,
      slugLower: owner,
      kind: "org",
      organizationId: org,
    });
  });

  afterAll(async () => {
    if (!configured) return;
    const { db, schema } = await modules();
    const { eq } = await import("drizzle-orm");
    // Every hosting table cascades from the organisation.
    await db.delete(schema.organizations).where(eq(schema.organizations.id, org));
    await db.delete(schema.organizations).where(eq(schema.organizations.id, otherOrg));
  });

  it("creates a project, its services, a preview and a checked route table", async () => {
    const { db, schema, store, HostingError, LIVE_TOPIC_DEFINITIONS } = await modules();
    const { eq } = await import("drizzle-orm");

    const detail = await store.createHostingProject(actor, {
      name: "Shop",
      slug: `shop-${suffix}`,
      repository: `${owner}/shop`,
      location,
    });
    const projectId = detail.project.id;
    expect(detail.project).toMatchObject({ slug: `shop-${suffix}`, productionBranch: "main" });
    expect(detail.environments).toHaveLength(1);
    const production = detail.environments[0]!;
    expect(production).toMatchObject({ kind: "production", branch: "main" });
    expect(production.url).toBe(`https://shop-${suffix}.apps.example.test`);
    expect(detail.domains.map((d) => d.hostname)).toEqual([`shop-${suffix}.apps.example.test`]);

    // The same slug again is the organisation's already.
    await expect(
      store.createHostingProject(actor, { name: "Shop", slug: `shop-${suffix}`, location }),
    ).rejects.toMatchObject({ kind: "conflict" });

    const web = await store.createHostingService(actor, projectId, {
      name: "web",
      shape: "request",
      placement: ours,
    });
    const api = await store.createHostingService(actor, projectId, {
      name: "api",
      shape: "request",
      placement: ours,
    });
    expect(web.scaling.policy).toBe("fluid");

    // A persistent policy is a paid plan's, and this organisation has none.
    await expect(
      store.updateHostingService(actor, projectId, web.id, {
        scaling: { ...web.scaling, policy: "persistent", minInstances: 1 },
      }),
    ).rejects.toMatchObject({ kind: "forbidden" });

    const preview = await store.createHostingEnvironment(actor, projectId, {
      name: "feature-x",
      branch: "feature/x",
    });
    expect(preview).toMatchObject({ kind: "preview", location });
    await expect(
      store.createHostingEnvironment(actor, projectId, { name: "again", branch: "feature/x" }),
    ).rejects.toBeInstanceOf(HostingError);

    // A route to a service of another project, or a host this environment
    // does not serve, is refused with every problem named.
    const refused = await store
      .replaceHostingRoutes(actor, projectId, production.id, [
        {
          host: "elsewhere.example.com",
          path: "/*",
          targets: [{ serviceId: web.id, placement: ours, weight: 100 }],
        },
        { path: "/api/*", targets: [] },
      ])
      .then(
        () => null,
        (err: unknown) => err,
      );
    expect(refused).toBeInstanceOf(HostingError);
    expect((refused as Error).message).toContain("elsewhere.example.com");
    expect((refused as Error).message).toContain("a route needs a target");

    const routes = await store.replaceHostingRoutes(actor, projectId, production.id, [
      { path: "/api/*", targets: [{ serviceId: api.id, placement: ours, weight: 100 }] },
      { path: "/*", targets: [{ serviceId: web.id, placement: ours, weight: 100 }] },
    ]);
    expect(routes.map((r) => r.path)).toEqual(["/api/*", "/*"]);

    // A routed service stays until its route goes.
    await expect(store.deleteHostingService(actor, projectId, api.id)).rejects.toMatchObject({
      kind: "conflict",
    });

    // A secret is sealed in its row and shown only as set.
    const SECRET = `sk_test_${suffix}`;
    const variable = await store.upsertHostingVariable(actor, projectId, {
      name: "API_KEY",
      value: { kind: "secret", value: SECRET },
    });
    expect(variable.value).toEqual({ kind: "secret", set: true });
    const [row] = await db
      .select()
      .from(schema.hostingVariables)
      .where(eq(schema.hostingVariables.id, variable.id));
    expect(row?.sealedValue).toBeTruthy();
    expect(row?.sealedValue).not.toContain(SECRET);
    expect(row?.plainValue).toBeNull();
    expect(await store.openHostingSecret(variable.id, row!.sealedValue!)).toBe(SECRET);
    // The same name in the same scope replaces it.
    const again = await store.upsertHostingVariable(actor, projectId, {
      name: "API_KEY",
      value: { kind: "plain", value: "visible" },
    });
    expect(again.id).toBe(variable.id);
    expect(again.value).toEqual({ kind: "plain", value: "visible" });

    const full = await store.getHostingProjectDetail(org, projectId);
    expect(full.services.map((s) => s.name).sort()).toEqual(["api", "web"]);
    expect(full.environments).toHaveLength(2);
    expect(full.routes).toHaveLength(2);
    expect(JSON.stringify(full)).not.toContain(SECRET);

    const list = await store.listHostingProjects(org);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ serviceCount: 2, environmentCount: 2 });
    expect(list[0]!.production?.environmentId).toBe(production.id);

    // Another organisation's id is a 404, never a peek.
    await expect(store.getHostingProjectDetail("someone-else", projectId)).rejects.toMatchObject({
      kind: "not-found",
    });

    // The live topic's signal runs, binds the org and sees what is there.
    const signal = LIVE_TOPIC_DEFINITIONS.hosting.signal(org, {});
    const rows = (await db.$client.unsafe(signal.sql, [...signal.params] as never[])) as Array<{
      kind: string;
    }>;
    expect(rows.filter((r) => r.kind === "environment")).toHaveLength(2);
    expect(rows.filter((r) => r.kind === "domain")).toHaveLength(2);
  });

  it("deploys a repository only into the organisation that owns its namespace", async () => {
    const { db, schema, store } = await modules();
    const { eq } = await import("drizzle-orm");
    const { enqueuePushDeploys } = await import("../../hosting/push");
    const other = { organizationId: otherOrg, userId: null, displayName: "other" };

    // Another organisation cannot claim this organisation's repository...
    await expect(
      store.createHostingProject(other, {
        name: "Thief",
        slug: `thief-${suffix}`,
        repository: `${owner}/shop`,
        location,
      }),
    ).rejects.toMatchObject({ kind: "bad-request" });
    // ...nor a repository in a namespace nobody (or a person) owns.
    await expect(
      store.createHostingProject(actor, {
        name: "Nowhere",
        slug: `nowhere-${suffix}`,
        repository: `nobody-${suffix}/shop`,
        location,
      }),
    ).rejects.toMatchObject({ kind: "bad-request" });

    // A row written past the store (an older project) still gets no pushes.
    const stray = `stray-${suffix}`;
    const own = await store.createHostingProject(other, { name: "Stray", slug: stray, location });
    await db
      .update(schema.hostingProjects)
      .set({ repository: `${owner}/shop` })
      .where(eq(schema.hostingProjects.id, own.project.id));
    await enqueuePushDeploys({
      repository: `${owner.toUpperCase()}/shop`,
      branch: "main",
      commitSha: "a".repeat(40),
      commitMessage: null,
      pusher: null,
    });
    const strayReleases = await db
      .select()
      .from(schema.hostingReleases)
      .where(eq(schema.hostingReleases.projectId, own.project.id));
    expect(strayReleases).toHaveLength(0);
    const ownReleases = await db
      .select()
      .from(schema.hostingReleases)
      .where(eq(schema.hostingReleases.organizationId, org));
    expect(ownReleases.some((r) => r.commitSha === "a".repeat(40))).toBe(true);
  });
});
