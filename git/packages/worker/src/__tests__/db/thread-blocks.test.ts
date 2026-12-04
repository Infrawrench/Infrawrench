/**
 * One thread waiting on another, against a real Postgres: across
 * repositories, holding a branch page's merge until the blocker closes or
 * merges, refusing a link that would leave two threads waiting on each other,
 * who may add and remove one, and that a thread in a repository the reader
 * cannot read is never named to them.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type Person, type World, configured, makeWorld, pagePath } from "./world";

vi.mock("../../events/ci", () => ({
  announcePush: vi.fn(async () => {}),
  announcePullRequest: vi.fn(async () => {}),
}));

describe.skipIf(!configured)("threads blocking threads, against a real Postgres", () => {
  let world: World;
  let alice: Person, bob: Person, carol: Person, dave: Person;
  let api: { id: string; path: string };
  let web: { id: string; path: string };
  let vault: { id: string; path: string };

  beforeAll(async () => {
    world = makeWorld();
    [alice, bob, carol, dave] = (await Promise.all(
      ["alice", "bob", "carol", "dave"].map((name) => world.person(name)),
    )) as [Person, Person, Person, Person];
    api = await world.repository(alice, alice.username, "api");
    web = await world.repository(alice, alice.username, "web");
    // Private: dave can read `web` but not this one.
    vault = await world.repository(alice, alice.username, "vault", "private");
    for (const repo of [api, web]) {
      await world.call("PUT", `${repo.path}/collaborators/${bob.username}`, {
        as: alice,
        body: { role: "write" },
      });
    }
    await world.call("PUT", `${web.path}/collaborators/${dave.username}`, {
      as: alice,
      body: { role: "write" },
    });
  });
  afterAll(() => world?.cleanup());

  const openPage = async (repo: { id: string; path: string }, head: string, who: Person) => {
    world.storage.repository(repo.id).branches.set(head, world.storage.nextOid());
    const page = (
      await world.call("POST", `${repo.path}/branch-pages`, {
        as: who,
        body: { title: `Change ${head}`, base: "main", head },
      })
    ).body;
    return { number: page.number as number, key: page.key as string };
  };
  const blocks = async (repo: { path: string }, number: number, who: Person = alice) =>
    (await world.call("GET", `${repo.path}/issues/${number}/blocks`, { as: who })).body;
  const block = (
    repo: { path: string },
    number: number,
    body: Record<string, unknown>,
    who: Person = alice,
  ) => world.call("POST", `${repo.path}/issues/${number}/blocks`, { as: who, body });
  const codes = (mergeability: { blockers: Array<{ code: string }> }) =>
    mergeability.blockers.map((blocker) => blocker.code);
  const types = async (repo: { path: string }, number: number, who: Person = alice) =>
    (
      await world.call("GET", `${repo.path}/issues/${number}/timeline?limit=100`, { as: who })
    ).body.items.map((item: { type: string }) => item.type);

  it("holds a branch page's merge until the page it waits on in another repository merges", async () => {
    const schema = await openPage(api, "schema", bob);
    const client = await openPage(web, "client", bob);

    // Named by its branch, as the UI names a page: the number is never shown.
    const added = await block(
      web,
      client.number,
      {
        repository: `${alice.username}/api`,
        branch: schema.key,
      },
      bob,
    );
    expect(added.status).toBe(200);
    expect(added.body).toMatchObject({
      openBlockers: 1,
      hiddenOpenBlockers: 0,
      canEdit: true,
      blockedBy: [
        {
          thread: {
            repository: { owner: alice.username, name: "api" },
            number: schema.number,
            branch: schema.key,
            state: "open",
          },
          addedBy: { username: bob.username },
        },
      ],
      blocking: [],
    });
    // The other end says what waits on it.
    expect(await blocks(api, schema.number)).toMatchObject({
      blockedBy: [],
      blocking: [{ thread: { repository: { name: "web" }, number: client.number } }],
    });
    // The page carries it, and so does each timeline.
    const page = (await world.call("GET", pagePath(web.path, client.key), { as: alice })).body;
    expect(page.blocks.openBlockers).toBe(1);
    expect(codes(page.mergeability)).toContain("blocked");
    expect(await types(web, client.number)).toContain("blocked_by_added");
    expect(await types(api, schema.number)).toContain("blocking_added");

    // The merge is refused while it waits.
    const merge = () =>
      world.call("POST", `${pagePath(web.path, client.key)}/merge`, {
        as: alice,
        body: { method: "merge" },
      });
    expect(await merge()).toMatchObject({ status: 422, body: { code: "blocked" } });

    // Once the blocker merges, it no longer holds anything.
    expect(
      (
        await world.call("POST", `${pagePath(api.path, schema.key)}/merge`, {
          as: alice,
          body: { method: "merge" },
        })
      ).status,
    ).toBe(200);
    const after = await blocks(web, client.number);
    expect(after).toMatchObject({ openBlockers: 0, blockedBy: [{ thread: { state: "merged" } }] });
    const mergeability = (
      await world.call("GET", `${pagePath(web.path, client.key)}/mergeability`, { as: alice })
    ).body;
    expect(codes(mergeability)).not.toContain("blocked");
    expect((await merge()).status).toBe(200);
  });

  it("lets an issue block a page and a page block an issue, by number, in one repository", async () => {
    const issue = (
      await world.call("POST", `${api.path}/issues`, {
        as: carol,
        body: { title: "Decide the format" },
      })
    ).body;
    const page = await openPage(api, "format", bob);
    expect((await block(api, page.number, { number: issue.number }, bob)).status).toBe(200);
    let mergeability = (
      await world.call("GET", `${pagePath(api.path, page.key)}/mergeability`, { as: alice })
    ).body;
    expect(codes(mergeability)).toContain("blocked");
    // Closing the issue lets the page go.
    await world.call("PATCH", `${api.path}/issues/${issue.number}`, {
      as: carol,
      body: { state: "closed" },
    });
    mergeability = (
      await world.call("GET", `${pagePath(api.path, page.key)}/mergeability`, { as: alice })
    ).body;
    expect(codes(mergeability)).not.toContain("blocked");
    // The issue's own page lists what waits on it.
    const shown = (await world.call("GET", `${api.path}/issues/${issue.number}`, { as: carol }))
      .body;
    expect(shown.blocks.blocking).toMatchObject([{ thread: { number: page.number } }]);
  });

  it("refuses a link that would leave threads waiting on each other, and a repeat", async () => {
    const a = await openPage(api, "cycle-a", bob);
    const b = await openPage(api, "cycle-b", bob);
    const c = await openPage(web, "cycle-c", bob);
    expect((await block(api, a.number, { number: b.number })).status).toBe(200);
    expect(
      (await block(api, b.number, { repository: `${alice.username}/web`, number: c.number }))
        .status,
    ).toBe(200);
    // c waits on a would close the ring a -> b -> c -> a.
    expect(
      await block(web, c.number, { repository: `${alice.username}/api`, number: a.number }),
    ).toMatchObject({ status: 422, body: { code: "blocks_cycle" } });
    expect(await block(api, a.number, { number: a.number })).toMatchObject({
      status: 422,
      body: { code: "blocks_cycle" },
    });
    expect((await block(api, a.number, { number: b.number })).status).toBe(409);
    expect((await block(api, a.number, {})).status).toBe(400);
    expect(await block(api, a.number, { number: 9999 })).toMatchObject({
      status: 422,
      body: { code: "issue_not_found" },
    });
  });

  it("lets only the thread's author or someone who triages change what it waits on", async () => {
    const issue = (
      await world.call("POST", `${api.path}/issues`, {
        as: carol,
        body: { title: "Carol's issue" },
      })
    ).body;
    const other = (
      await world.call("POST", `${api.path}/issues`, { as: alice, body: { title: "Another" } })
    ).body;
    // dave reads `api` (it is public) but neither wrote the issue nor triages there.
    expect((await block(api, issue.number, { number: other.number }, dave)).status).toBe(403);
    expect((await blocks(api, issue.number, dave)).canEdit).toBe(false);
    // Its author may.
    const added = await block(api, issue.number, { number: other.number }, carol);
    expect(added.status).toBe(200);
    const link = added.body.blockedBy[0].id as string;
    expect(
      (
        await world.call("DELETE", `${api.path}/issues/${issue.number}/blocks/${link}`, {
          as: dave,
        })
      ).status,
    ).toBe(403);
    const removed = await world.call(
      "DELETE",
      `${api.path}/issues/${issue.number}/blocks/${link}`,
      { as: bob },
    );
    expect(removed).toMatchObject({ status: 200, body: { blockedBy: [], openBlockers: 0 } });
    expect(await types(api, issue.number)).toEqual(
      expect.arrayContaining(["blocked_by_added", "blocked_by_removed"]),
    );
    expect(await types(api, other.number)).toEqual(
      expect.arrayContaining(["blocking_added", "blocking_removed"]),
    );
  });

  it("never names a thread in a repository the reader cannot read", async () => {
    const secret = (
      await world.call("POST", `${vault.path}/issues`, {
        as: alice,
        body: { title: "Rotate the signing key" },
      })
    ).body;
    const page = await openPage(web, "uses-vault", bob);
    // dave cannot read `vault`: to him it does not exist.
    expect(
      await block(
        web,
        page.number,
        {
          repository: `${alice.username}/vault`,
          number: secret.number,
        },
        dave,
      ),
    ).toMatchObject({ status: 422, body: { code: "ref_not_found" } });
    // alice can, and links it.
    const added = await block(web, page.number, {
      repository: `${alice.username}/vault`,
      number: secret.number,
    });
    expect(added.body.blockedBy[0].thread.title).toBe("Rotate the signing key");

    // dave sees that something open holds the merge, and nothing about it.
    const seen = await blocks(web, page.number, dave);
    expect(seen).toMatchObject({ openBlockers: 1, hiddenOpenBlockers: 1, canEdit: true });
    expect(seen.blockedBy).toEqual([
      {
        id: added.body.blockedBy[0].id,
        thread: null,
        addedBy: null,
        createdAt: expect.any(String),
      },
    ]);
    expect(JSON.stringify(seen)).not.toContain("vault");
    expect(JSON.stringify(seen)).not.toContain("signing");
    const timeline = await world.call(
      "GET",
      `${web.path}/issues/${page.number}/timeline?limit=100`,
      {
        as: dave,
      },
    );
    expect(JSON.stringify(timeline.body)).not.toContain("vault");
    expect(timeline.body.items.map((item: { type: string }) => item.type)).not.toContain(
      "blocked_by_added",
    );
    const mergeability = (
      await world.call("GET", `${pagePath(web.path, page.key)}/mergeability`, { as: dave })
    ).body;
    expect(codes(mergeability)).toContain("blocked");

    // He may still take the link away, as someone who writes the waiting page's repository.
    const removed = await world.call(
      "DELETE",
      `${web.path}/issues/${page.number}/blocks/${seen.blockedBy[0].id}`,
      { as: dave },
    );
    expect(removed).toMatchObject({ status: 200, body: { blockedBy: [], openBlockers: 0 } });
  });
});
