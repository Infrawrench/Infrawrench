/**
 * Who may read a repository's secret files and who may only add them
 * (`secretAccess`), through the API end to end against a real Postgres, with
 * the storage faked: the store and the formats have their own suites.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  auditLogs,
  gitAgentLinks,
  gitPullRequests,
  gitSecretEvents,
} from "@infrawrench/server-core/db/schema";
import type { GitPushEvent } from "../../env";
import { handlePush } from "../../events/consumer";
import { db } from "../../db/client";
import { type Person, type World, configured, makeWorld } from "./world";

vi.mock("../../events/ci", () => ({
  announcePush: vi.fn(async () => {}),
  announcePullRequest: vi.fn(async () => {}),
}));

const CANARY = "canary-secret-value-77";

describe.skipIf(!configured)("secret file access, against a real Postgres", () => {
  let world: World;
  let owner: Person, member: Person, reader: Person, outsider: Person;
  let org: { id: string; slug: string };
  let repo: { id: string; path: string };
  let personal: { id: string; path: string };

  beforeAll(async () => {
    world = makeWorld();
    [owner, member, reader, outsider] = (await Promise.all(
      ["owner", "member", "reader", "outsider"].map((name) => world.person(name)),
    )) as [Person, Person, Person, Person];
    org = await world.organization("acme", {
      paid: true,
      members: [
        [owner, "owner"],
        [member, "member"],
        [reader, "member"],
      ],
    });
    repo = await world.repository(owner, org.slug, "infra", "private");
    personal = await world.repository(outsider, outsider.username, "dotfiles", "public");
    world.storage.repository(repo.id).secretFiles.set("config/prod.yaml", `password: ${CANARY}\n`);
    world.storage.repository(personal.id).secretFiles.set("id_rsa", `${CANARY}\n`);
  });
  afterAll(() => world?.cleanup());

  const resolve = (path: string, as: Person | undefined, extra: object = {}) =>
    world.call("POST", `${path}/secrets/resolve`, {
      as,
      body: { commit: "main", paths: ["config/prod.yaml", "id_rsa"] },
      ...extra,
    });

  it("lets administrators and listed readers read, and writers only write", async () => {
    expect((await world.call("GET", `${repo.path}/secrets/access`, { as: owner })).body).toEqual({
      access: "read",
    });
    expect((await world.call("GET", `${repo.path}/secrets/access`, { as: member })).body).toEqual({
      access: "write",
    });

    const asOwner = await resolve(repo.path, owner);
    expect(asOwner.status).toBe(200);
    expect(Buffer.from(asOwner.body.files[0].content, "base64").toString()).toContain(CANARY);

    const asMember = await resolve(repo.path, member);
    expect(asMember.status).toBe(403);
    expect(JSON.stringify(asMember.body)).not.toContain(CANARY);
    expect((await world.call("GET", `${repo.path}/secrets/key`, { as: member })).status).toBe(403);

    // A writer cleans and uploads without reading.
    const cleaned = await world.call("POST", `${repo.path}/secrets/clean`, {
      as: member,
      body: { path: "new.env", content: Buffer.from("A=1\n").toString("base64") },
    });
    expect(cleaned.status).toBe(200);
    expect(cleaned.body.mode).toBe("file");

    // Only an administrator lists and changes the readers.
    expect(
      (await world.call("PUT", `${repo.path}/secrets/readers/${reader.username}`, { as: member }))
        .status,
    ).toBe(403);
    expect(
      (await world.call("PUT", `${repo.path}/secrets/readers/${outsider.username}`, { as: owner }))
        .status,
    ).toBe(422);
    expect(
      (await world.call("PUT", `${repo.path}/secrets/readers/${reader.username}`, { as: owner }))
        .status,
    ).toBe(200);
    const listed = await world.call("GET", `${repo.path}/secrets/readers`, { as: owner });
    expect(listed.body.readers.map((r: { user: { id: string } }) => r.user.id)).toEqual([
      reader.id,
    ]);

    expect((await resolve(repo.path, reader)).status).toBe(200);
    // A token of the reader's reads too, but only with a repository scope.
    expect((await resolve(repo.path, reader, { scopes: ["repo:read"] })).status).toBe(200);
    expect((await resolve(repo.path, reader, { scopes: [] })).status).toBe(404);

    // Removed: refused from the next request on.
    expect(
      (await world.call("DELETE", `${repo.path}/secrets/readers/${reader.username}`, { as: owner }))
        .status,
    ).toBe(200);
    expect((await resolve(repo.path, reader)).status).toBe(403);
  });

  it("reads an administrator's own level through their token, which repoAccess caps at write", async () => {
    expect((await resolve(repo.path, owner, { scopes: ["repo:read"] })).status).toBe(200);
  });

  it("keeps a private repository a 404 to outsiders, and gives nobody else anything", async () => {
    expect((await resolve(repo.path, outsider)).status).toBe(404);
    // Signed out: the same 404 as a repository that is not there.
    expect((await resolve(repo.path, undefined)).status).toBe(404);
    // A public repository: readable, its secrets not.
    const anonymous = await resolve(personal.path, undefined);
    expect(anonymous.status).toBe(403);
    expect(JSON.stringify(anonymous.body)).not.toContain(CANARY);
    expect((await resolve(personal.path, member)).status).toBe(403);
    // A CI job token reaches none of it.
    const job = await world.call("POST", `${repo.path}/secrets/resolve`, {
      job: { repositoryId: repo.id, write: true },
      body: { commit: "main", paths: ["config/prod.yaml"] },
    });
    expect(job.status).toBe(403);
    // The personal repository's owner reads their own.
    expect((await resolve(personal.path, outsider)).status).toBe(200);
  });

  it("records every reveal by path and commit, never a value", async () => {
    await resolve(repo.path, owner);
    const events = await db
      .select()
      .from(gitSecretEvents)
      .where(eq(gitSecretEvents.repositoryId, repo.id));
    expect(events.some((e) => e.action === "resolve" && e.path === "config/prod.yaml")).toBe(true);
    expect(JSON.stringify(events)).not.toContain(CANARY);
    const audit = await db.select().from(auditLogs).where(eq(auditLogs.organizationId, org.id));
    expect(audit.some((row) => row.action === "git.secret.resolve")).toBe(true);
    expect(JSON.stringify(audit)).not.toContain(CANARY);
    // A person's own repository has no organisation, and still a record.
    await resolve(personal.path, outsider);
    const own = await db
      .select()
      .from(gitSecretEvents)
      .where(eq(gitSecretEvents.repositoryId, personal.id));
    expect(own.length).toBeGreaterThan(0);
  });

  it("lets an agent session read while the person who started it can, and not a call longer", async () => {
    const branch = "work/agent";
    const newOid = world.storage.nextOid();
    world.storage.moveBranch(repo.id, branch, newOid, { forced: false, at: Date.now() });
    const event: GitPushEvent = {
      type: "push",
      repoId: repo.id,
      actor: { kind: "user", userId: owner.id, credentialId: null },
      updates: [{ name: `refs/heads/${branch}`, oldOid: "0".repeat(40), newOid, forced: false }],
      at: Date.now(),
    };
    await handlePush(event, world.env, world.storage.readers);
    const [pull] = await db
      .select({ id: gitPullRequests.issueId })
      .from(gitPullRequests)
      .where(eq(gitPullRequests.headRef, branch));
    await db.insert(gitAgentLinks).values({
      pullRequestId: pull!.id,
      repositoryId: repo.id,
      kind: "infrawrench",
      displayName: "Agent",
      externalRefs: { sessionId: "session-1" },
      connectedByUserId: reader.id,
    });
    const agent = (runId: string, ref = `refs/heads/${branch}`) =>
      world.call("POST", `${repo.path}/secrets/resolve`, {
        principal: { kind: "job", repositoryId: repo.id, write: true, runId, ref },
        body: { commit: "main", paths: ["config/prod.yaml"] },
      });
    await world.call("PUT", `${repo.path}/secrets/readers/${reader.username}`, { as: owner });
    const read = await agent("agent:session-1");
    expect(read.status).toBe(200);
    expect(Buffer.from(read.body.files[0].content, "base64").toString()).toContain(CANARY);
    // Another session, another branch, a CI run: nothing.
    expect((await agent("agent:session-2")).status).toBe(403);
    expect((await agent("agent:session-1", "refs/heads/other")).status).toBe(403);
    expect((await agent("run-1")).status).toBe(403);
    // Nothing else the token could not reach before.
    const key = await world.call("GET", `${repo.path}/secrets/key`, {
      principal: {
        kind: "job",
        repositoryId: repo.id,
        write: true,
        runId: "agent:session-1",
        ref: `refs/heads/${branch}`,
      },
    });
    expect(key.status).toBe(403);
    // The reader is removed mid-session: the agent's next call is refused.
    await world.call("DELETE", `${repo.path}/secrets/readers/${reader.username}`, { as: owner });
    expect((await agent("agent:session-1")).status).toBe(403);
  });

  it("stores an agent's trace entry with a secret file's value masked, and says so", async () => {
    world.storage.repository(repo.id).secretFiles.set("config/prod.yaml", `password: ${CANARY}\n`);
    const recorded = await world.call("POST", `${repo.path}/traces`, {
      as: owner,
      body: {
        branch: "work/agent",
        agent: { kind: "claude-code", name: "Claude Code" },
        entries: [
          {
            kind: "evidence",
            body: `ran it: the value was ${CANARY}`,
            evidence: { command: `echo ${CANARY}`, exitCode: 0, output: CANARY },
          },
        ],
      },
    });
    expect(recorded.status, JSON.stringify(recorded.body)).toBe(200);
    expect(JSON.stringify(recorded.body), JSON.stringify(recorded.body)).not.toContain(CANARY);
    expect(recorded.body.entries[0].body).toContain("masked a value from a secret file");
  });

  it("purges for administrators only", async () => {
    const body = { commit: "main", path: "config/prod.yaml" };
    expect(
      (await world.call("POST", `${repo.path}/secrets/purge`, { as: member, body })).status,
    ).toBe(403);
    const purged = await world.call("POST", `${repo.path}/secrets/purge`, { as: owner, body });
    expect(purged).toEqual({ status: 200, body: { purged: 1 } });
  });
});
