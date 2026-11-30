/**
 * `#12` and the branches that close an issue, against a real Postgres: what
 * `issues.references` answers by number and by what was typed, the branch
 * pages an issue shows and the issues a page closes, and a merge (not only a
 * squash) closing what its description closes.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type Person, type World, configured, makeWorld, pagePath } from "./world";

vi.mock("../../events/ci", () => ({
  announcePush: vi.fn(async () => {}),
  announcePullRequest: vi.fn(async () => {}),
}));

describe.skipIf(!configured)("thread references, against a real Postgres", () => {
  let world: World;
  let alice: Person;

  beforeAll(async () => {
    world = makeWorld();
    alice = await world.person("alice");
  });
  afterAll(() => world?.cleanup());

  /** A repository of alice's with an issue, and a page from `branch` whose body is `body`. */
  const scene = async (name: string, body: (issue: number) => string, branch = "feature") => {
    const made = await world.repository(alice, alice.username, name);
    const repo = made.path;
    const issue = (
      await world.call("POST", `${repo}/issues`, {
        as: alice,
        body: { title: "Rate limits for the public API", body: "Nothing stops a script." },
      })
    ).body;
    world.storage.repository(made.id).branches.set(branch, world.storage.nextOid());
    const page = (
      await world.call("POST", `${repo}/branch-pages`, {
        as: alice,
        body: { title: "Add rate limits", base: "main", head: branch, body: body(issue.number) },
      })
    ).body;
    return {
      repo,
      issue: issue.number as number,
      page: page.number as number,
      path: pagePath(repo, page.key),
    };
  };

  it("names issues and branches by number, and finds them by what was typed", async () => {
    const s = await scene("named", (issue) => `Closes #${issue}.`, "work/rate-limits");
    const byNumber = await world.call(
      "GET",
      `${s.repo}/references?numbers=${s.issue},${s.page},9999`,
      { as: alice },
    );
    expect(byNumber.status).toBe(200);
    expect(byNumber.body.items).toEqual([
      {
        number: s.issue,
        title: "Rate limits for the public API",
        branch: null,
        state: "open",
        stateReason: null,
        draft: false,
      },
      {
        number: s.page,
        title: "Add rate limits",
        branch: "work/rate-limits",
        state: "open",
        stateReason: null,
        draft: false,
      },
    ]);

    const titled = await world.call("GET", `${s.repo}/references?q=public`, { as: alice });
    expect(titled.body.items.map((item: { number: number }) => item.number)).toEqual([s.issue]);
    const branched = await world.call("GET", `${s.repo}/references?q=work%2Frate`, { as: alice });
    expect(branched.body.items.map((item: { number: number }) => item.number)).toEqual([s.page]);
    const numbered = await world.call("GET", `${s.repo}/references?q=${s.page}`, { as: alice });
    expect(numbered.body.items[0].number).toBe(s.page);

    expect((await world.call("GET", `${s.repo}/references`, { as: alice })).status).toBe(400);
    expect(
      (await world.call("GET", `${s.repo}/references?numbers=1,two`, { as: alice })).status,
    ).toBe(400);
  });

  it("shows an issue the branch that closes it, and the branch the issue it closes", async () => {
    const s = await scene("linked", (issue) => `Throttles each key.\n\nCloses #${issue}.`);
    const issue = (await world.call("GET", `${s.repo}/issues/${s.issue}`, { as: alice })).body;
    expect(issue.linkedBranches).toHaveLength(1);
    expect(issue.linkedBranches[0]).toMatchObject({
      key: "feature",
      title: "Add rate limits",
      state: "open",
    });
    const page = (await world.call("GET", s.path, { as: alice })).body;
    expect(page.closes).toEqual([
      {
        number: s.issue,
        title: "Rate limits for the public API",
        branch: null,
        state: "open",
        stateReason: null,
        draft: false,
      },
    ]);

    // A description that only mentions it, or that drops the line, links nothing.
    const edited = await world.call("PATCH", s.path, {
      as: alice,
      body: { body: `Related to #${s.issue}.` },
    });
    expect(edited.status).toBe(200);
    expect(edited.body.closes).toEqual([]);
    expect(
      (await world.call("GET", `${s.repo}/issues/${s.issue}`, { as: alice })).body.linkedBranches,
    ).toEqual([]);
  });

  it("closes what the description closes on a merge commit, whose message is the title", async () => {
    const s = await scene("merged", (issue) => `Closes #${issue}.`);
    const merged = await world.call("POST", `${s.path}/merge`, {
      as: alice,
      body: { method: "merge" },
    });
    expect(merged.status).toBe(200);
    const issue = (await world.call("GET", `${s.repo}/issues/${s.issue}`, { as: alice })).body;
    expect(issue).toMatchObject({ state: "closed", stateReason: "completed" });
    expect(issue.linkedBranches[0]).toMatchObject({ key: "feature", state: "merged" });
    const timeline = (
      await world.call("GET", `${s.repo}/issues/${s.issue}/timeline?limit=100`, { as: alice })
    ).body.items as Array<{ type: string; commitOid?: string | null }>;
    const closed = timeline.filter((item) => item.type === "closed");
    expect(closed).toHaveLength(1);
    expect(closed[0]!.commitOid).toBe(merged.body.commitOid);
  });
});
