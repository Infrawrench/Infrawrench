/**
 * Infrawrench Hosting on a branch page, against a real Postgres: the
 * environments come from the organisation that owns the repository and no
 * other, a private repository answers 404 to whoever cannot read it, and the
 * plan's lines and the link into the app are kept from callers they are not
 * for.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { HostingDeployPlan } from "@infrawrench/client-core";
import {
  hostingEnvironments,
  hostingProjects,
  hostingReleases,
} from "@infrawrench/server-core/db/schema";
import { db, newId } from "../../db/client";
import { type Person, type World, configured, makeWorld, pagePath } from "./world";

vi.mock("../../events/ci", () => ({
  announcePush: vi.fn(async () => {}),
  announcePullRequest: vi.fn(async () => {}),
}));

const plan: HostingDeployPlan = {
  services: [
    { serviceId: "s1", name: "web", change: "change", runtime: "vm", placements: [], detail: null },
  ],
  routes: [],
  variables: [{ name: "STRIPE_KEY", change: "add" }],
  domains: [],
  resources: [],
  migrations: [],
  location: null,
  issues: [],
};

async function project(input: {
  organizationId: string;
  repository: string;
  name: string;
  suffix: string;
}): Promise<{ id: string; production: string; preview: string }> {
  const id = newId();
  const slug = `${input.name}-${input.suffix}`.toLowerCase();
  await db.insert(hostingProjects).values({
    id,
    organizationId: input.organizationId,
    name: input.name,
    slug,
    repository: input.repository,
    productionBranch: "main",
  });
  const production = newId();
  const preview = newId();
  const location = { kind: "metro", metro: "london" } as never;
  await db.insert(hostingEnvironments).values([
    {
      id: production,
      projectId: id,
      organizationId: input.organizationId,
      name: "production",
      branch: null,
      kind: "production",
      location,
      hostname: `${slug}.hosting.example.test`,
    },
    {
      id: preview,
      projectId: id,
      organizationId: input.organizationId,
      name: "feature/a",
      branch: "feature/a",
      kind: "preview",
      location,
      hostname: `${slug}--feature-a.hosting.example.test`,
    },
  ]);
  for (const [environmentId, number] of [
    [preview, 1],
    [preview, 2],
  ] as const) {
    await db.insert(hostingReleases).values({
      id: newId(),
      environmentId,
      projectId: id,
      organizationId: input.organizationId,
      number,
      status: number === 2 ? "live" : "retained",
      trigger: "push",
      commitSha: String(number).repeat(40),
      commitMessage: `Release ${number}`,
      branch: "feature/a",
      steps: [{ step: "build", status: "done", startedAt: null, finishedAt: null, message: null }],
      targets: [],
      plan,
      liveAt: new Date(),
    });
  }
  return { id, production, preview };
}

describe.skipIf(!configured)("hosting on a branch page, against a real Postgres", () => {
  let world: World;
  let erin: Person, bob: Person, mallory: Person;
  let acme: { id: string; slug: string };
  let evil: { id: string; slug: string };
  let shop: { id: string };
  let publicPath: string, privatePath: string, emptyPath: string;

  beforeAll(async () => {
    world = makeWorld();
    [erin, bob, mallory] = (await Promise.all(
      ["erin", "bob", "mallory"].map((name) => world.person(name)),
    )) as [Person, Person, Person];
    acme = await world.organization("acme", { paid: true, members: [[erin, "admin"]] });
    evil = await world.organization("evil", { paid: true, members: [[mallory, "admin"]] });
    publicPath = (await world.repository(erin, acme.slug, "shop", "public")).path;
    privatePath = (await world.repository(erin, acme.slug, "vault", "private")).path;
    emptyPath = (await world.repository(erin, acme.slug, "plain", "public")).path;
    shop = await project({
      organizationId: acme.id,
      repository: `${acme.slug}/shop`,
      name: "Shop",
      suffix: world.suffix,
    });
    await project({
      organizationId: acme.id,
      repository: `${acme.slug}/vault`,
      name: "Vault",
      suffix: world.suffix,
    });
    // Another organisation's project naming acme's repositories.
    await project({
      organizationId: evil.id,
      repository: `${acme.slug.toUpperCase()}/shop`,
      name: "Intruder",
      suffix: world.suffix,
    });
    await project({
      organizationId: evil.id,
      repository: `${acme.slug}/plain`,
      name: "Squatter",
      suffix: world.suffix,
    });
  });
  afterAll(() => world?.cleanup());

  const hostingOf = (repo: string, branch: string) => `${pagePath(repo, branch)}/hosting`;

  it("answers an empty list for a repository nothing of its owner deploys", async () => {
    const answer = await world.call("GET", hostingOf(emptyPath, "feature/a"), { as: erin });
    expect(answer).toEqual({ status: 200, body: { deployments: [] } });
    const stranger = await world.call("GET", hostingOf(emptyPath, "feature/a"), { as: mallory });
    expect(stranger).toEqual({ status: 200, body: { deployments: [] } });
  });

  it("shows only the owning organisation's projects", async () => {
    const answer = await world.call("GET", hostingOf(publicPath, "feature/a"), { as: mallory });
    expect(answer.status).toBe(200);
    expect(answer.body.deployments.map((d: { projectName: string }) => d.projectName)).toEqual([
      "Shop",
    ]);
  });

  it("answers the preview's newest release, and production for the production branch", async () => {
    const preview = await world.call("GET", hostingOf(publicPath, "feature/a"), { as: erin });
    const [deployment] = preview.body.deployments;
    expect(deployment.environmentKind).toBe("preview");
    expect(deployment.url).toBe(`https://shop-${world.suffix}--feature-a.hosting.example.test`);
    expect(deployment.release.number).toBe(2);
    expect(deployment.release.status).toBe("live");
    expect(deployment.release.planSummary).toBe("1 service changed, 1 variable added");

    const main = await world.call("GET", hostingOf(publicPath, "main"), { as: erin });
    expect(main.body.deployments).toHaveLength(1);
    expect(main.body.deployments[0].environmentKind).toBe("production");
    expect(main.body.deployments[0].release).toBe(null);

    const other = await world.call("GET", hostingOf(publicPath, "feature/b"), { as: erin });
    expect(other.body).toEqual({ deployments: [] });
  });

  it("keeps the plan's lines and the app link to members who may see them", async () => {
    const member = await world.call("GET", hostingOf(publicPath, "feature/a"), { as: erin });
    expect(member.body.deployments[0].release.planLines).toEqual([
      "Service web changed",
      "Variable STRIPE_KEY added",
    ]);
    expect(member.body.deployments[0].appUrl).toBe(
      `https://app.example.test/org/${acme.id}/hosting/${shop.id}`,
    );

    for (const as of [bob, undefined]) {
      const reader = await world.call("GET", hostingOf(publicPath, "feature/a"), { as });
      expect(reader.status).toBe(200);
      expect(reader.body.deployments[0].release.planLines).toBe(null);
      expect(reader.body.deployments[0].appUrl).toBe(null);
    }
  });

  it("answers a private repository 404 to a stranger, exactly as a missing one", async () => {
    const hidden = await world.call("GET", hostingOf(privatePath, "feature/a"), { as: bob });
    const missing = await world.call(
      "GET",
      hostingOf(`/api/repos/${acme.slug}/nothing`, "feature/a"),
      { as: bob },
    );
    expect(hidden.status).toBe(404);
    expect(hidden).toEqual(missing);
    expect((await world.call("GET", hostingOf(privatePath, "feature/a"))).status).toBe(404);
    const member = await world.call("GET", hostingOf(privatePath, "feature/a"), { as: erin });
    expect(member.body.deployments.map((d: { projectName: string }) => d.projectName)).toEqual([
      "Vault",
    ]);
  });

  it("answers nothing for a fork's branch or an earlier page of a name", async () => {
    for (const key of ["someone/fork:feature/a", "feature/a~1"]) {
      const answer = await world.call("GET", hostingOf(publicPath, key), { as: erin });
      expect(answer).toEqual({ status: 200, body: { deployments: [] } });
    }
  });
});
