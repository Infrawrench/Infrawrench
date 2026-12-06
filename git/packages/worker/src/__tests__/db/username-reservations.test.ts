/**
 * Usernames a platform admin keeps back and gives to a person, against a real
 * Postgres: who gets in (a platform admin in a browser, nobody else and no
 * token), that a reserved name is taken on every path a name is claimed by
 * (a free claim, a rename, a payment that is started and one that settles,
 * an organisation here and in the app), and that giving one makes it the
 * person's username at no charge, a short one included, whether it is their
 * first or replaces the one they had.
 */
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GIT_SHORT_USERNAME_PRICE_CENTS } from "@infrawrench/client-core";
import {
  gitNamespaces,
  gitUsernameHolds,
  gitUsernamePurchases,
  gitUsernameReservations,
  gitUsers,
} from "@infrawrench/server-core/db/schema";
import { GitForgeError, setGitForgeNamespace } from "@infrawrench/server-core/git/forge";
import {
  completeGitUsernamePurchase,
  gitUsernameReserved,
} from "@infrawrench/server-core/git/short-usernames";
import { db } from "../../db/client";
import { claimUserNamespace } from "../../db/namespaces";
import { type Person, type World, configured, makeWorld } from "./world";

const KEY = "test-job-token-key-of-at-least-32-characters";
const BASE = "/api/admin/usernames";

describe.skipIf(!configured)("reserved usernames", () => {
  let world: World;
  /** A platform admin, with a username. */
  let root: Person;
  /** Signed in, no username yet. */
  let ada: Person, ben: Person;
  /** Have usernames already. */
  let cy: Person, dee: Person;
  let nameless: { id: string; slug: string };
  const sessions: string[] = [];
  /** Six characters or fewer, and this run's own. */
  const short = (letter: string) => `${letter}${randomUUID().slice(0, 4)}`;

  beforeAll(async () => {
    world = makeWorld();
    (world.env as { GIT_JOB_TOKEN_KEY: string }).GIT_JOB_TOKEN_KEY = KEY;
    root = await world.person("root");
    // Case and spaces are the list's to forgive, as the app's is.
    (world.env as { INFRAWRENCH_PLATFORM_ADMIN_EMAILS: string }).INFRAWRENCH_PLATFORM_ADMIN_EMAILS =
      `someone@example.test, ${root.email.toUpperCase()}`;
    [ada, ben] = (await Promise.all(
      ["ada", "ben"].map((name) => world.person(name, { username: false })),
    )) as [Person, Person];
    [cy, dee] = (await Promise.all(["cy", "dee"].map((name) => world.person(name)))) as [
      Person,
      Person,
    ];
    nameless = await world.organization("nameless", {
      paid: true,
      members: [[dee, "owner"]],
      namespace: false,
    });
  });
  afterAll(async () => {
    if (!world) return;
    await db
      .delete(gitUsernameReservations)
      .where(eq(gitUsernameReservations.reservedByUserId, root.id));
    if (sessions.length > 0) {
      await db
        .delete(gitUsernamePurchases)
        .where(inArray(gitUsernamePurchases.stripeCheckoutSessionId, sessions));
    }
    await world.cleanup();
  });

  const reserve = (username: string, as: Person = root, note?: string) =>
    world.call("POST", BASE, { as, body: note === undefined ? { username } : { username, note } });
  const give = (id: string, to: { readonly id: string }, as: Person = root) =>
    world.call("POST", `${BASE}/${id}/give`, { as, body: { userId: to.id } });
  const release = (id: string, as: Person = root) => world.call("DELETE", `${BASE}/${id}`, { as });
  const list = async () => (await world.call("GET", BASE, { as: root })).body;
  const availability = async (username: string, as: Person) =>
    (
      await world.call(
        "GET",
        `/api/session/username-availability?username=${encodeURIComponent(username)}`,
        { as },
      )
    ).body;
  const usernameOf = async (person: Person) =>
    (
      await db
        .select({ slug: gitNamespaces.slug })
        .from(gitNamespaces)
        .where(eq(gitNamespaces.userId, person.id))
    )[0]?.slug ?? null;
  /** A reservation made, or the test stops here. */
  const reserved = async (username: string, note?: string): Promise<string> => {
    const made = await reserve(username, root, note);
    expect(made, username).toMatchObject({ status: 200, body: { username } });
    return made.body.id as string;
  };

  it("lets in a platform admin in a signed-in browser, and nobody else", async () => {
    const calls = [
      ["GET", BASE, undefined],
      ["POST", BASE, { username: `gate-${world.suffix}` }],
      ["DELETE", `${BASE}/nothing`, undefined],
      ["POST", `${BASE}/nothing/give`, { userId: ada.id }],
      ["GET", `${BASE}/people?q=a`, undefined],
    ] as const;
    for (const [method, path, body] of calls) {
      const options = body === undefined ? {} : { body };
      expect((await world.call(method, path, options)).status, `${method} ${path}`).toBe(401);
      // Signed in, with a username, and not an admin.
      expect((await world.call(method, path, { ...options, as: cy })).status).toBe(403);
      // An admin's token is not the admin: whatever its scopes.
      expect(
        (
          await world.call(method, path, {
            ...options,
            as: root,
            scopes: ["repo:read", "repo:write"],
          })
        ).status,
        `${method} ${path} with a token`,
      ).toBe(403);
    }
    // Refused before anything was read or written.
    expect(await gitUsernameReserved(`gate-${world.suffix}`)).toBe(false);
    expect((await world.call("GET", BASE, { as: root })).status).toBe(200);

    // The session says who sees the page: the admin in a browser, and not their token.
    expect((await world.call("GET", "/api/session", { as: root })).body).toMatchObject({
      canReserveUsernames: true,
    });
    expect(
      (await world.call("GET", "/api/session", { as: root, scopes: ["repo:read"] })).body,
    ).toMatchObject({ canReserveUsernames: false });
    expect((await world.call("GET", "/api/session", { as: cy })).body).toMatchObject({
      canReserveUsernames: false,
    });
    expect((await world.call("GET", "/api/session")).body).toMatchObject({
      canReserveUsernames: false,
    });
  });

  it("reserves a free name only, with who it is for", async () => {
    expect(await reserve("not a name")).toMatchObject({
      status: 400,
      body: { code: "username_invalid" },
    });
    // The names nobody may have stay nobody's, for an admin too.
    expect(await reserve("admin")).toMatchObject({
      status: 400,
      body: { code: "username_reserved" },
    });
    // Someone's username, in any case.
    expect(await reserve(cy.username.toUpperCase())).toMatchObject({
      status: 409,
      body: { code: "username_taken" },
    });
    // A name someone is at the payment page for is theirs until they leave it.
    const paying = short("p");
    expect(
      (
        await world.call("POST", "/api/session/username/checkout", {
          as: ben,
          body: { username: paying },
        })
      ).status,
    ).toBe(200);
    expect(await reserve(paying)).toMatchObject({ status: 409, body: { code: "username_taken" } });
    await db.delete(gitUsernameHolds).where(eq(gitUsernameHolds.userId, ben.id));

    const name = `Kept-${world.suffix}`;
    const made = await reserve(name, root, "  Nova Labs' founder  ");
    expect(made).toMatchObject({
      status: 200,
      body: {
        username: name,
        note: "Nova Labs' founder",
        reservedBy: { id: root.id, email: root.email, username: root.username },
      },
    });
    // Once: in any case.
    expect(await reserve(name.toLowerCase())).toMatchObject({
      status: 409,
      body: { code: "username_taken" },
    });
    // A note longer than the page allows is refused by the schema.
    expect((await reserve(`long-note-${world.suffix}`, root, "x".repeat(201))).status).toBe(400);

    const listed = await list();
    expect(listed.reservations.find((item: { id: string }) => item.id === made.body.id)).toEqual(
      made.body,
    );
    expect(await release(made.body.id)).toMatchObject({ status: 200, body: { ok: true } });
  });

  it("keeps a reserved name from everyone, on every path a name is taken by", async () => {
    const long = `held-${world.suffix}`;
    const id = await reserved(long);
    const brief = short("h");
    const briefId = await reserved(brief);

    for (const who of [ada, cy, root]) {
      expect(await availability(long, who)).toMatchObject({
        available: false,
        reason: "taken",
        message: "That username is taken",
      });
      expect(await availability(long.toUpperCase(), who)).toMatchObject({ available: false });
    }
    // A first username.
    expect(
      await world.call("POST", "/api/session/username", { as: ada, body: { username: long } }),
    ).toMatchObject({ status: 409, body: { code: "username_taken" } });
    expect(await usernameOf(ada)).toBeNull();
    // A change of username, the admin's own included.
    for (const who of [cy, root]) {
      expect(
        await world.call("PUT", "/api/session/username", { as: who, body: { username: long } }),
      ).toMatchObject({ status: 409, body: { code: "username_taken" } });
      expect(await usernameOf(who)).toBe(who.username);
    }
    // A payment is not started for one.
    expect(
      await world.call("POST", "/api/session/username/checkout", {
        as: ada,
        body: { username: brief },
      }),
    ).toMatchObject({ status: 409, body: { code: "username_taken" } });
    // An organisation, here and in the app.
    expect(
      await world.call("POST", `/api/orgs/${nameless.id}/namespace`, {
        as: dee,
        body: { slug: long },
      }),
    ).toMatchObject({ status: 409, body: { code: "namespace_taken" } });
    await expect(setGitForgeNamespace(nameless.id, long, dee.id)).rejects.toBeInstanceOf(
      GitForgeError,
    );
    // The claim itself refuses, not only the handlers that ask first.
    expect(await claimUserNamespace(ada.id, long)).toEqual({ ok: false, reason: "slug_taken" });

    // A payment that settles for a name reserved since is refunded: for a first username and a change.
    for (const who of [ada, cy]) {
      const session = `cs_test_${randomUUID()}`;
      sessions.push(session);
      expect(
        await completeGitUsernamePurchase({
          userId: who.id,
          slug: brief,
          holdId: null,
          stripeCheckoutSessionId: session,
          stripePaymentIntentId: `pi_${session}`,
          amountPaidCents: GIT_SHORT_USERNAME_PRICE_CENTS,
          currency: "usd",
        }),
      ).toMatchObject({ status: "refund_due", first: true });
    }
    expect(await usernameOf(ada)).toBeNull();
    expect(await usernameOf(cy)).toBe(cy.username);

    // Released, it is anyone's again.
    expect((await release(id)).status).toBe(200);
    expect((await release(id)).status).toBe(404);
    expect(await availability(long, ada)).toMatchObject({ available: true, priceCents: null });
    expect((await release(briefId)).status).toBe(200);
    expect(await availability(brief, ada)).toMatchObject({
      available: true,
      priceCents: GIT_SHORT_USERNAME_PRICE_CENTS,
    });
  });

  it("gives a short name to someone with no username, who pays nothing", async () => {
    const name = short("G");
    const id = await reserved(name, "for ada");
    // What they were about to pay for is no longer kept for them.
    const paying = short("q");
    expect(
      (
        await world.call("POST", "/api/session/username/checkout", {
          as: ada,
          body: { username: paying },
        })
      ).status,
    ).toBe(200);

    expect(await give(id, ada)).toEqual({
      status: 200,
      body: {
        namespace: { slug: name, kind: "user", displayName: "ada", avatarUrl: null },
        kind: "claim",
        from: null,
      },
    });
    // The rows their own claim would have written.
    const [namespace] = await db
      .select()
      .from(gitNamespaces)
      .where(eq(gitNamespaces.userId, ada.id));
    expect(namespace).toMatchObject({ slug: name, kind: "user", claimedByUserId: ada.id });
    const [gitUser] = await db.select().from(gitUsers).where(eq(gitUsers.userId, ada.id));
    expect(gitUser!.onboardedAt).not.toBeNull();
    expect(
      await db.select().from(gitUsernameHolds).where(eq(gitUsernameHolds.userId, ada.id)),
    ).toEqual([]);
    // Nothing was paid for it, and nothing says it was.
    expect(
      await db.select().from(gitUsernamePurchases).where(eq(gitUsernamePurchases.slug, name)),
    ).toEqual([]);

    const me = (await world.call("GET", "/api/session", { as: ada })).body;
    expect(me.user.username).toBe(name);
    expect(me.onboarding.needsUsername).toBe(false);

    // It holds nothing now, and is the record of who was given what.
    expect(await gitUsernameReserved(name)).toBe(false);
    const listed = await list();
    expect(listed.reservations.some((item: { id: string }) => item.id === id)).toBe(false);
    expect(listed.given.find((item: { id: string }) => item.id === id)).toMatchObject({
      username: name,
      note: "for ada",
      kind: "claim",
      givenTo: { id: ada.id, email: ada.email, username: name },
      givenBy: { id: root.id },
      reservedBy: { id: root.id },
    });
    // Given once: not again, and not released.
    expect((await give(id, ben)).status).toBe(404);
    expect((await release(id)).status).toBe(404);
    expect(await usernameOf(ben)).toBeNull();
  });

  it("renames someone who has a username, as often as it is given", async () => {
    const first = short("r");
    const second = `Second-${world.suffix}`;
    const before = cy.username;
    expect(await give(await reserved(first), cy)).toMatchObject({
      status: 200,
      body: { namespace: { slug: first }, kind: "rename", from: before },
    });
    expect(await usernameOf(cy)).toBe(first);
    // Their own change is once a day; what an admin gives is not theirs to wait for.
    expect(
      (
        await world.call("PUT", "/api/session/username", {
          as: cy,
          body: { username: `own-${world.suffix}` },
        })
      ).status,
    ).toBe(429);
    const id = await reserved(second);
    expect(await give(id, cy)).toMatchObject({
      status: 200,
      body: { namespace: { slug: second }, kind: "rename", from: first },
    });
    expect(await usernameOf(cy)).toBe(second);
    // The names they left are free, the short one at its price.
    expect(await availability(before, ben)).toMatchObject({ available: true });
    expect(await availability(first, ben)).toMatchObject({
      available: true,
      priceCents: GIT_SHORT_USERNAME_PRICE_CENTS,
    });
    // The record names the person as they are now.
    expect((await list()).given.find((item: { id: string }) => item.id === id)).toMatchObject({
      kind: "rename",
      givenTo: { id: cy.id, username: second },
    });
  });

  it("gives nothing when the person or the name is not there to give", async () => {
    const name = `Gone-${world.suffix}`;
    const id = await reserved(name);
    expect(await give(id, { id: `nobody-${world.suffix}` })).toMatchObject({
      status: 404,
      body: { error: "No such person" },
    });
    expect((await give(`nothing-${world.suffix}`, ben)).status).toBe(404);
    // A claim that landed in the instant the name was reserved: the name is theirs.
    await db.insert(gitNamespaces).values({
      id: randomUUID(),
      slug: name,
      slugLower: name.toLowerCase(),
      kind: "user",
      userId: ben.id,
      claimedByUserId: ben.id,
    });
    for (const to of [dee, ada]) {
      expect(await give(id, to)).toMatchObject({ status: 409, body: { code: "username_taken" } });
    }
    expect(await usernameOf(dee)).toBe(dee.username);
    // Nothing was written: the reservation is still there to release.
    expect((await list()).reservations.some((item: { id: string }) => item.id === id)).toBe(true);
    expect((await release(id)).status).toBe(200);
    await db.delete(gitNamespaces).where(eq(gitNamespaces.userId, ben.id));
  });

  it("finds people by email, username or name, with or without a username", async () => {
    const find = async (q: string) =>
      (await world.call("GET", `${BASE}/people?q=${encodeURIComponent(q)}`, { as: root })).body
        .people as Array<{ id: string }>;
    // Someone who never chose a username, by the start of their email.
    expect(await find(`BEN-${world.suffix}`)).toEqual([
      { id: ben.id, email: ben.email, displayName: "ben", username: null, avatarUrl: null },
    ]);
    // By username.
    expect((await find(dee.username)).map((person) => person.id)).toEqual([dee.id]);
    expect(await find("   ")).toEqual([]);
    // A pattern's own characters are text.
    expect(await find(`%${world.suffix}`)).toEqual([]);
    // At most ten.
    expect((await find("test")).length).toBeLessThanOrEqual(10);
  });
});
