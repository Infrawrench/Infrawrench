/**
 * Failing checks sent to the branch's agent, against a real Postgres: a head
 * whose checks have settled with a failure queues one `ci_failure`
 * instruction, once, whether its statuses come from the forge's status API
 * or the app's CI writer; a later head that fails replaces it, one that
 * passes answers it, and a rerun that passes withdraws it; the repository's
 * option and a page with no agent send nothing; a person sends them by
 * hand; and a T3 Code agent is told at once.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { writeGitCommitStatus } from "@infrawrench/server-core/ci/status";
import {
  checksVerdict,
  ciFailureBody,
  type HeadStatus,
} from "@infrawrench/server-core/git/ci-failures-to-agent";
import { setAgentLink } from "../../db/review";
import type { GitPushEvent } from "../../env";
import { handlePush } from "../../events/consumer";
import { watchFailedChecks } from "../../review/ci-failures";
import type { InstructionSenders } from "../../review/instructions";
import { type Person, type World, configured, makeWorld, pagePath } from "./world";

vi.mock("../../events/ci", () => ({
  announcePush: vi.fn(async () => {}),
  announcePullRequest: vi.fn(async () => {}),
}));

const ZERO = "0".repeat(40);

const status = (
  context: string,
  state: HeadStatus["state"],
  extra: Partial<HeadStatus> = {},
): HeadStatus => ({
  context,
  state,
  description: null,
  targetUrl: null,
  ciRunId: null,
  ...extra,
});

describe("what the agent is told about failing checks", () => {
  it("waits for every check to settle, and only a failure sends", () => {
    expect(checksVerdict([])).toBe("none");
    expect(checksVerdict([status("a", "failure"), status("b", "pending")])).toBe("pending");
    expect(checksVerdict([status("a", "failure"), status("b", "error")])).toBe("failed");
    expect(checksVerdict([status("a", "success"), status("b", "error")])).toBe("errored");
    expect(checksVerdict([status("a", "success")])).toBe("passed");
  });

  it("lists the failures, the checks that did not finish, and both ways out", () => {
    const body = ciFailureBody({
      headRef: "work/limits",
      headOid: "a".repeat(40),
      versionNumber: 3,
      repository: { owner: "acme", name: "infra" },
      origin: "https://git.example.test",
      statuses: [
        status("Infrawrench CI / test / unit (pull request)", "failure", {
          description: "Failed:\n2 tests failed",
          ciRunId: "run_1",
        }),
        status("lint", "failure", { targetUrl: "https://ci.example.test/7" }),
        status("deploy preview", "error", { targetUrl: "javascript:alert(1)" }),
        status("build", "success"),
      ],
    })!;
    expect(body).toContain("Checks failed: 2 checks on `work/limits` at aaaaaaaaaaaa (v3).");
    expect(body).toContain(
      "- `Infrawrench CI / test / unit (pull request)`: Failed: 2 tests failed (https://git.example.test/acme/infra/ci/runs/run_1)",
    );
    expect(body).toContain("- `lint` (https://ci.example.test/7)");
    // Not a link anyone should follow, and not a failure of the code.
    expect(body).toContain("Did not finish");
    expect(body).toContain("- `deploy preview`\n");
    expect(body).not.toContain("javascript:");
    expect(body).not.toContain("`build`");
    expect(body).toContain("GET https://git.example.test/api/repos/acme/infra/ci/runs/<run id>");
    expect(body).toContain("**It did**");
    expect(body).toContain("**It did not**");
    expect(body).toContain("mark_revision_done");
    expect(body).not.toContain(String.fromCharCode(0x2014));
  });

  it("is nothing when no check failed", () => {
    const repository = { owner: "acme", name: "infra" };
    const input = { headRef: "x", headOid: "b".repeat(40), versionNumber: null, repository };
    expect(ciFailureBody({ ...input, statuses: [status("a", "error")] })).toBeNull();
    expect(ciFailureBody({ ...input, statuses: [] })).toBeNull();
  });
});

describe.skipIf(!configured)("failing checks sent to the agent, against a real Postgres", () => {
  let world: World;
  let alice: Person, bob: Person;
  let repo: string;
  let id: string;
  let pull: string;
  let pullRequestId: string;
  let count = 0;

  /** A push of one new commit to `branch`, delivered twice as a queue may. */
  const push = async (branch: string) => {
    const at = Date.now();
    const newOid = world.storage.nextOid();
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
    await handlePush(event, world.env, world.storage.readers);
    return newOid;
  };

  const report = (sha: string, context: string, state: string, description?: string) =>
    world.call("POST", `${repo}/statuses/${sha}`, {
      as: bob,
      body: { context, state, ...(description === undefined ? {} : { description }) },
    });

  const failures = async () =>
    (
      (await world.call("GET", `${pull}/instructions`, { as: bob })).body.instructions as Array<
        Record<string, any>
      >
    ).filter((each) => each["source"] === "ci_failure");

  const link = (kind: "t3" | "mcp" = "mcp") =>
    setAgentLink({
      pullRequestId,
      repositoryId: id,
      kind,
      displayName: "An agent",
      externalRefs: {},
      t3EnvironmentId: null,
      connectedByUserId: bob.id,
    });

  const headOf = (branch: string) => world.storage.repository(id).branches.get(branch)!;

  beforeAll(async () => {
    world = makeWorld();
    [alice, bob] = (await Promise.all(["alice", "bob"].map((name) => world.person(name)))) as [
      Person,
      Person,
    ];
  });
  afterAll(() => world?.cleanup());
  beforeEach(async () => {
    const made = await world.repository(alice, alice.username, `ci-failures-${++count}`);
    repo = made.path;
    id = made.id;
    await world.call("PUT", `${repo}/collaborators/${bob.username}`, {
      as: alice,
      body: { role: "write" },
    });
    await push("feature");
    const [page] = (
      await world.call("GET", `${repo}/branch-pages?state=all&head=feature`, { as: alice })
    ).body.items as Array<Record<string, any>>;
    pull = pagePath(repo, page!["key"]);
    pullRequestId = page!["id"];
  });

  it("is on by default, and an administrator can switch it off", async () => {
    const settings = await world.call("GET", `${repo}/review-settings`, { as: alice });
    expect(settings.body.ciFailuresToAgent).toBe(true);
    const changed = await world.call("PATCH", `${repo}/review-settings`, {
      as: alice,
      body: { ciFailuresToAgent: false },
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ ciFailuresToAgent: false, conflictsToAgent: true });
  });

  it("waits for the head's checks to settle, then sends every failure once", async () => {
    await link();
    const head = headOf("feature");
    await report(head, "unit", "pending");
    await report(head, "lint", "failure", "3 problems");
    // `unit` is still running: one instruction for the whole run, not one per job.
    expect(await failures()).toEqual([]);

    await report(head, "unit", "failure", "2 tests failed");
    const [sent, ...more] = await failures();
    expect(more).toEqual([]);
    expect(sent).toMatchObject({ status: "queued", createdBy: null, findingId: null });
    expect(sent!["body"]).toContain(`on \`feature\` at ${head.slice(0, 12)} (v1)`);
    expect(sent!["body"]).toContain("- `lint`: 3 problems");
    expect(sent!["body"]).toContain("- `unit`: 2 tests failed");

    // More statuses on the same head, from either writer, are not a second one.
    await report(head, "unit", "failure", "still 2");
    await writeGitCommitStatus({
      repositoryId: id,
      sha: head,
      context: "Infrawrench CI / push",
      state: "failure",
      description: "Failed",
      targetUrl: null,
    });
    expect(await failures()).toHaveLength(1);
  });

  it("is queued by the app's CI writer too", async () => {
    await link();
    await writeGitCommitStatus({
      repositoryId: id,
      sha: headOf("feature"),
      context: "Infrawrench CI / test / unit (push)",
      state: "failure",
      description: "Failed",
      targetUrl: null,
      ciRunId: "run_app",
    });
    const [sent] = await failures();
    expect(sent).toMatchObject({ status: "queued", createdBy: null });
    expect(sent!["body"]).toContain("/ci/runs/run_app)");
  });

  it("is replaced by a newer head's failures, and answered by the head that passes", async () => {
    await link();
    await report(headOf("feature"), "unit", "failure");
    expect(await failures()).toHaveLength(1);

    // The agent pushes, and that fails too: the new failures replace the old.
    const second = await push("feature");
    await report(second, "unit", "failure", "a different test");
    expect((await failures()).map((each) => each["status"])).toEqual(["dismissed", "queued"]);

    // The agent's fix passes: the open one is answered by it.
    const third = await push("feature");
    await report(third, "unit", "success");
    expect((await failures()).map((each) => [each["status"], each["answeredInVersion"]])).toEqual([
      ["dismissed", null],
      ["answered", 3],
    ]);
  });

  it("withdraws its own when a rerun of the same head passes", async () => {
    await link();
    const head = headOf("feature");
    await report(head, "unit", "failure");
    await report(head, "unit", "success");
    expect((await failures()).map((each) => each["status"])).toEqual(["dismissed"]);
  });

  it("leaves one the agent answered without a fix alone", async () => {
    await link();
    await report(headOf("feature"), "unit", "failure");
    const [sent] = await failures();
    // The agent decided it was not the branch's: answered, nothing pushed.
    const answered = await world.call("PUT", `${pull}/instructions/${sent!["id"]}/answered`, {
      as: bob,
      body: {},
    });
    expect(answered.status).toBe(200);
    await report(headOf("feature"), "unit", "success");
    expect((await failures()).map((each) => each["status"])).toEqual(["answered"]);
  });

  it("sends nothing for a page with no agent, for a check that only errored, or with the option off", async () => {
    await report(headOf("feature"), "unit", "failure");
    expect(await failures()).toEqual([]);

    await link();
    const errored = await push("feature");
    await report(errored, "unit", "error");
    expect(await failures()).toEqual([]);

    await world.call("PATCH", `${repo}/review-settings`, {
      as: alice,
      body: { ciFailuresToAgent: false },
    });
    const failed = await push("feature");
    await report(failed, "unit", "failure");
    expect(await failures()).toEqual([]);
  });

  it("is sent by a person by hand, and the watch then sends no second one", async () => {
    await link();
    const head = headOf("feature");
    const nothing = await world.call("POST", `${pull}/instructions`, {
      as: bob,
      body: { source: "ci_failure" },
    });
    expect(nothing.status).toBe(422);

    await report(head, "lint", "pending");
    await report(head, "unit", "failure", "2 tests failed");
    const sent = await world.call("POST", `${pull}/instructions`, {
      as: bob,
      body: { source: "ci_failure", body: "The retry test is flaky on main too." },
    });
    expect(sent.status).toBe(200);
    expect(sent.body.createdBy.username).toBe(bob.username);
    expect(sent.body.body).toContain("- `unit`: 2 tests failed");
    expect(sent.body.body.endsWith("The retry test is flaky on main too.")).toBe(true);

    await report(head, "lint", "failure");
    expect(await failures()).toHaveLength(1);
    // A person's is theirs: a passing head does not settle it.
    const fixed = await push("feature");
    await report(fixed, "unit", "success");
    expect((await failures()).map((each) => each["status"])).toEqual(["queued"]);
  });

  it("tells a T3 Code agent at once", async () => {
    await link("t3");
    const head = headOf("feature");
    // Reported while the option is off, so the watch below is the one that sends.
    await world.call("PATCH", `${repo}/review-settings`, {
      as: alice,
      body: { ciFailuresToAgent: false },
    });
    await report(head, "unit", "failure", "2 tests failed");
    await world.call("PATCH", `${repo}/review-settings`, {
      as: alice,
      body: { ciFailuresToAgent: true },
    });

    // As the status API and the push consumer do, with the sender a test can see.
    const told: string[] = [];
    const senders: InstructionSenders = {
      t3: async (_env, _target, instruction) => {
        told.push(instruction.body);
      },
    };
    expect(await watchFailedChecks(world.env, id, head, { senders })).toEqual([pullRequestId]);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("Checks failed: 1 check on `feature`");
    expect(await failures()).toMatchObject([{ status: "delivered", deliveredVia: "t3" }]);
    // The same head again: already sent.
    expect(await watchFailedChecks(world.env, id, head, { senders })).toEqual([]);
    expect(told).toHaveLength(1);
  });
});
