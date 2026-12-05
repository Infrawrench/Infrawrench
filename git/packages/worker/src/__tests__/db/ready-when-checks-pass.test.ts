/**
 * "Ready for review once the checks pass", against a real Postgres: the
 * branch's agent (or a person) asks, and the draft leaves draft by itself
 * when the last check on its head succeeds, whether that status comes from
 * the forge's status API or from the app's CI writer. A failing, missing
 * required or stale check keeps it a draft, and a hand on the draft toggle
 * cancels the request.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { writeGitCommitStatus } from "@infrawrench/server-core/ci/status";
import { checksPassed } from "@infrawrench/server-core/git/ready-when-checks-pass";
import { verifyJobToken } from "../../auth/job-token";
import type { GitPushEvent } from "../../env";
import { handlePush } from "../../events/consumer";
import { type Person, type World, configured, makeWorld, pagePath } from "./world";

vi.mock("../../events/ci", () => ({
  announcePush: vi.fn(async () => {}),
  announcePullRequest: vi.fn(async () => {}),
}));

const ZERO = "0".repeat(40);
const KEY = "a-job-token-key-of-at-least-thirty-two-characters";

describe("checksPassed", () => {
  it("needs every status to succeed, at least one, and every required context", () => {
    expect(checksPassed([], [])).toBe(false);
    expect(checksPassed([{ context: "ci", state: "success" }], [])).toBe(true);
    expect(
      checksPassed(
        [
          { context: "ci", state: "success" },
          { context: "lint", state: "pending" },
        ],
        [],
      ),
    ).toBe(false);
    expect(checksPassed([{ context: "ci", state: "error" }], [])).toBe(false);
    expect(checksPassed([{ context: "ci", state: "success" }], ["deploy"])).toBe(false);
    expect(
      checksPassed(
        [
          { context: "ci", state: "success" },
          { context: "deploy", state: "success" },
        ],
        ["deploy"],
      ),
    ).toBe(true);
    // A skipped check passes, a required one included.
    expect(
      checksPassed(
        [
          { context: "ci", state: "success" },
          { context: "deploy", state: "skipped" },
        ],
        ["deploy"],
      ),
    ).toBe(true);
  });
});

describe.skipIf(!configured)("ready when checks pass, against a real Postgres", () => {
  let world: World;
  let alice: Person, bob: Person, carol: Person;
  let organization: { id: string; slug: string };
  let repo: string;
  let id: string;
  let count = 0;
  const heads = new Map<string, string>();

  beforeAll(async () => {
    world = makeWorld();
    Object.assign(world.env, { GIT_JOB_TOKEN_KEY: KEY });
    [alice, bob, carol] = (await Promise.all(
      ["alice", "bob", "carol"].map((name) => world.person(name)),
    )) as [Person, Person, Person];
    organization = await world.organization("acme", { paid: true, members: [[alice, "owner"]] });
  });
  afterAll(() => world?.cleanup());
  beforeEach(async () => {
    const made = await world.repository(alice, organization.slug, `green-${++count}`, "private");
    repo = made.path;
    id = made.id;
    for (const [person, role] of [
      [bob, "write"],
      [carol, "read"],
    ] as const) {
      await world.call("PUT", `${repo}/collaborators/${person.username}`, {
        as: alice,
        body: { role },
      });
    }
    await push("work/a");
    await push("work/b");
  });

  /** Move a branch as a push does and deliver its event; the new head. */
  const push = async (branch: string, to?: string) => {
    const at = Date.now();
    const newOid = to ?? world.storage.nextOid();
    world.storage.commits.set(newOid, { message: "A change", email: alice.email });
    const oldOid = world.storage.moveBranch(id, branch, newOid, { forced: false, at }) ?? ZERO;
    const event: GitPushEvent = {
      type: "push",
      repoId: id,
      actor: { kind: "user", userId: alice.id, credentialId: null },
      updates: [{ name: `refs/heads/${branch}`, oldOid, newOid, forced: false }],
      at,
    };
    await handlePush(event, world.env, world.storage.readers);
    heads.set(branch, newOid);
    return newOid;
  };

  const page = (branch: string) => pagePath(repo, branch);
  const read = async (branch: string) => (await world.call("GET", page(branch), { as: bob })).body;
  const status = (sha: string, context: string, state: string) =>
    world.call("POST", `${repo}/statuses/${sha}`, { as: bob, body: { context, state } });

  /** An agent's token for a branch's markers, as the principal the Worker makes of it. */
  const agentFor = async (branch: string) => {
    const given = await world.call("POST", `${page(branch)}/agent/token`, { as: bob });
    const claims = await verifyJobToken(KEY, given.body.token, undefined, { agent: true });
    if (!claims) throw new Error("The token did not verify");
    return {
      principal: {
        kind: "job" as const,
        repositoryId: claims.repositoryId,
        write: claims.write,
        runId: claims.runId,
        workspaceId: claims.workspaceId,
        ref: claims.ref,
        agentRef: claims.agentRef,
      },
    };
  };
  const ask = (branch: string, options: Parameters<World["call"]>[2], enabled = true) =>
    world.call("PUT", `${page(branch)}/ready-when-checks-pass`, {
      ...options,
      body: { enabled },
    });

  const readyEvents = async (branch: string) => {
    const { number } = await read(branch);
    const items = (
      await world.call("GET", `${repo}/issues/${number}/timeline?limit=100`, { as: bob })
    ).body.items as Array<Record<string, any>>;
    return items.filter((item) => item["type"] === "ready_for_review");
  };

  it("lets the branch's agent ask, and marks the draft ready once its checks pass", async () => {
    expect(await read("work/a")).toMatchObject({ draft: true, readyWhenChecksPass: false });
    const agent = await agentFor("work/a");
    const asked = await ask("work/a", agent);
    expect(asked.status).toBe(200);
    expect(asked.body).toMatchObject({ draft: true, readyWhenChecksPass: true });
    // Its token asks for its own branch and no other.
    expect((await ask("work/b", agent)).status).toBe(403);
    expect(await read("work/b")).toMatchObject({ readyWhenChecksPass: false });
    // Nor does it mark the page ready itself.
    expect(
      (await world.call("PUT", `${page("work/a")}/draft`, { ...agent, body: { draft: false } }))
        .status,
    ).toBe(403);

    const head = heads.get("work/a")!;
    await status(head, "ci", "pending");
    await status(head, "lint", "success");
    expect(await read("work/a")).toMatchObject({ draft: true, readyWhenChecksPass: true });
    await status(head, "ci", "success");
    expect(await read("work/a")).toMatchObject({ draft: false, readyWhenChecksPass: false });

    const [fired] = await readyEvents("work/a");
    expect(fired).toMatchObject({ actor: null, whenChecksPassed: true });
    // A later success marks nothing twice.
    await status(head, "lint", "success");
    expect(await readyEvents("work/a")).toHaveLength(1);
  });

  it("waits for a failing check's fix, on the new head only", async () => {
    await ask("work/a", { as: bob });
    const first = heads.get("work/a")!;
    await status(first, "ci", "failure");
    expect(await read("work/a")).toMatchObject({ draft: true, readyWhenChecksPass: true });

    const fixed = await push("work/a");
    // The old head passing late is not the page's head passing.
    await status(first, "ci", "success");
    expect(await read("work/a")).toMatchObject({ draft: true, readyWhenChecksPass: true });
    await status(fixed, "ci", "success");
    expect(await read("work/a")).toMatchObject({ draft: false });
  });

  it("waits for the base branch's required checks to report", async () => {
    await world.call("POST", `${repo}/protected-branches`, {
      as: alice,
      body: { pattern: "main", requiredStatusContexts: ["deploy"] },
    });
    await ask("work/a", { as: bob });
    const head = heads.get("work/a")!;
    await status(head, "ci", "success");
    expect(await read("work/a")).toMatchObject({ draft: true, readyWhenChecksPass: true });
    await status(head, "deploy", "success");
    expect(await read("work/a")).toMatchObject({ draft: false });
  });

  it("marks it now when its checks have already passed", async () => {
    await status(heads.get("work/a")!, "ci", "success");
    const asked = await ask("work/a", { as: bob });
    expect(asked.body).toMatchObject({ draft: false, readyWhenChecksPass: false });
    expect(await readyEvents("work/a")).toMatchObject([{ whenChecksPassed: true }]);
  });

  it("marks it when the app's CI writes the last status", async () => {
    await ask("work/a", { as: bob });
    await writeGitCommitStatus({
      repositoryId: id,
      sha: heads.get("work/a")!,
      context: "Infrawrench CI / push",
      state: "success",
      description: "Passed",
      targetUrl: null,
    });
    expect(await read("work/a")).toMatchObject({ draft: false });
  });

  it("marks it when a push moves the head onto a commit that already passed", async () => {
    await ask("work/a", { as: bob });
    // `work/b`'s head passed; `work/a` is pushed to the same commit.
    const passed = heads.get("work/b")!;
    await status(passed, "ci", "success");
    await push("work/a", passed);
    expect(await read("work/a")).toMatchObject({ draft: false });
  });

  it("is cancelled by marking the page by hand, and withdrawn with enabled: false", async () => {
    await ask("work/a", { as: bob });
    await world.call("PUT", `${page("work/a")}/draft`, { as: bob, body: { draft: true } });
    expect(await read("work/a")).toMatchObject({ draft: true, readyWhenChecksPass: false });

    await ask("work/b", { as: bob });
    expect((await ask("work/b", { as: bob }, false)).body).toMatchObject({
      readyWhenChecksPass: false,
    });
    await status(heads.get("work/a")!, "ci", "success");
    await status(heads.get("work/b")!, "ci", "success");
    expect(await read("work/a")).toMatchObject({ draft: true });
    expect(await read("work/b")).toMatchObject({ draft: true });
  });

  it("is asked by someone who can write, and does nothing to a page already ready", async () => {
    expect((await ask("work/a", { as: carol })).status).toBe(403);
    expect((await ask("work/a", {})).status).toBe(404);
    await world.call("PUT", `${page("work/a")}/draft`, { as: bob, body: { draft: false } });
    expect((await ask("work/a", { as: bob })).body).toMatchObject({
      draft: false,
      readyWhenChecksPass: false,
    });
  });
});
