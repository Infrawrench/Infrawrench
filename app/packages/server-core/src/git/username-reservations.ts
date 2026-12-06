/**
 * Usernames on git.infrawrench.com that a platform admin keeps back and then
 * gives to a person, who pays nothing for it (`git_username_reservations`).
 *
 * Two steps, because the person a name is for often has no account yet:
 *
 * - **Reserving** ({@link reserveGitUsername}) keeps a free name out of
 *   everyone's reach. It reads as taken wherever a name is claimed, changed
 *   to, held or paid for (`short-usernames.ts` `gitUsernameReserved`), for
 *   people and organisations alike, for as long as the row is not given.
 * - **Giving** ({@link applyGitUsernameReservation}) makes it a person's
 *   username: their first one, or a change from the one they have. The short
 *   username price is never asked and the once-a-day rename limit does not
 *   apply: both are rules for what a person does to their own name.
 *
 * Three things to know before changing it:
 *
 * - **A reservation never takes a name from anyone.** It is refused for a
 *   name somebody has, and for one somebody is paying for right now. Those
 *   are checked, not indexed: a claim that lands in the same instant leaves
 *   a reservation on a taken name, which giving then refuses and an admin
 *   releases.
 * - **Giving marks the row first**, in the transaction that writes the
 *   namespace, so the name is no longer reserved when `insertGitUserNamespace`
 *   asks. A refusal rolls both back.
 * - **A given row is the record.** It holds nothing (the namespace row does)
 *   and is kept, so who was given which name, by whom, outlives a later
 *   rename. The name can be reserved again once it is free.
 *
 * Who may call these is the caller's to decide: the forge's Worker lets only
 * a platform admin in a signed-in browser through.
 *
 * Postgres only, and imported by the forge's Worker: nothing here may reach
 * plugin code, a socket driver or Stripe.
 */
import { and, desc, eq, gt, ilike, isNotNull, isNull, or, sql } from "drizzle-orm";
import { type AnyPgColumn, alias } from "drizzle-orm/pg-core";

import { db } from "../db/client.js";
import { users } from "../db/core-schema.js";
import {
  gitNamespaces,
  gitUsernameHolds,
  gitUsernameReservations,
  gitUsers,
} from "../db/schema.js";
import { insertGitUserNamespace } from "./short-usernames.js";

type NamespaceRow = typeof gitNamespaces.$inferSelect;
export type GitUsernameReservationRow = typeof gitUsernameReservations.$inferSelect;

/** How many reservations may be live at once: the page lists them all. */
export const GIT_USERNAME_RESERVATION_LIMIT = 500;
/** How many given names the page shows, newest first. */
export const GIT_USERNAME_GIVEN_LIMIT = 50;
/** How many people a search answers. */
export const GIT_USERNAME_PERSON_LIMIT = 10;

/** Postgres's unique violation, as the driver or drizzle's wrapper reports it. */
function isUniqueViolation(error: unknown): boolean {
  for (let e = error, depth = 0; e !== null && typeof e === "object" && depth < 5; depth++) {
    if ("code" in e && e.code === "23505") return true;
    e = "cause" in e ? e.cause : null;
  }
  return false;
}

/** A person as the admin page names them: by email, since they may have no username. */
export interface GitUsernamePerson {
  readonly id: string;
  readonly email: string;
  readonly displayName: string | null;
  /** Their username now, or null while they have none. */
  readonly username: string | null;
  readonly avatarUrl: string | null;
}

export interface GitUsernameReservationView {
  readonly id: string;
  readonly username: string;
  readonly note: string | null;
  /** Null when that admin's account is gone. */
  readonly reservedBy: GitUsernamePerson | null;
  readonly createdAt: Date;
}

export interface GitUsernameGivenView extends GitUsernameReservationView {
  /** Null when the person's account is gone. */
  readonly givenTo: GitUsernamePerson | null;
  readonly givenBy: GitUsernamePerson | null;
  readonly kind: "claim" | "rename";
  readonly givenAt: Date;
}

/**
 * The columns of a person, read through `u` and their namespace and forge
 * rows. Each is spelled as SQL so that the same list reads the tables under
 * any alias, and so that a left join that finds nobody is a row of nulls.
 */
const personColumns = (
  u: { readonly id: AnyPgColumn; readonly email: AnyPgColumn; readonly displayName: AnyPgColumn },
  namespace: {
    readonly slug: AnyPgColumn;
    readonly displayName: AnyPgColumn;
    readonly avatarUrl: AnyPgColumn;
  },
  forge: { readonly avatarUrl: AnyPgColumn },
) => ({
  id: sql<string | null>`${u.id}`,
  email: sql<string | null>`${u.email}`,
  displayName: sql<string | null>`coalesce(${namespace.displayName}, ${u.displayName})`,
  username: sql<string | null>`${namespace.slug}`,
  avatarUrl: sql<string | null>`coalesce(${namespace.avatarUrl}, ${forge.avatarUrl})`,
});

type PersonColumns = {
  readonly id: string | null;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly username: string | null;
  readonly avatarUrl: string | null;
};

/** A left-joined person: null when the join found nobody. */
const personOf = (row: PersonColumns): GitUsernamePerson | null =>
  row.id === null || row.email === null
    ? null
    : {
        id: row.id,
        email: row.email,
        displayName: row.displayName,
        username: row.username,
        avatarUrl: row.avatarUrl,
      };

/**
 * Every live reservation and the names given most recently, newest first,
 * each with the people it names as they are now.
 */
export async function listGitUsernameReservations(): Promise<{
  readonly reservations: GitUsernameReservationView[];
  readonly given: GitUsernameGivenView[];
}> {
  const reserver = alias(users, "reserver");
  const reserverNamespace = alias(gitNamespaces, "reserver_namespace");
  const reserverForge = alias(gitUsers, "reserver_forge");
  const receiver = alias(users, "receiver");
  const receiverNamespace = alias(gitNamespaces, "receiver_namespace");
  const receiverForge = alias(gitUsers, "receiver_forge");
  const giver = alias(users, "giver");
  const giverNamespace = alias(gitNamespaces, "giver_namespace");
  const giverForge = alias(gitUsers, "giver_forge");

  const [live, given] = await Promise.all([
    db
      .select({
        row: gitUsernameReservations,
        reservedBy: personColumns(reserver, reserverNamespace, reserverForge),
      })
      .from(gitUsernameReservations)
      .leftJoin(reserver, eq(reserver.id, gitUsernameReservations.reservedByUserId))
      .leftJoin(reserverNamespace, eq(reserverNamespace.userId, reserver.id))
      .leftJoin(reserverForge, eq(reserverForge.userId, reserver.id))
      .where(isNull(gitUsernameReservations.appliedAt))
      .orderBy(desc(gitUsernameReservations.createdAt), gitUsernameReservations.slugLower)
      .limit(GIT_USERNAME_RESERVATION_LIMIT),
    db
      .select({
        row: gitUsernameReservations,
        reservedBy: personColumns(reserver, reserverNamespace, reserverForge),
        givenTo: personColumns(receiver, receiverNamespace, receiverForge),
        givenBy: personColumns(giver, giverNamespace, giverForge),
      })
      .from(gitUsernameReservations)
      .leftJoin(reserver, eq(reserver.id, gitUsernameReservations.reservedByUserId))
      .leftJoin(reserverNamespace, eq(reserverNamespace.userId, reserver.id))
      .leftJoin(reserverForge, eq(reserverForge.userId, reserver.id))
      .leftJoin(receiver, eq(receiver.id, gitUsernameReservations.appliedToUserId))
      .leftJoin(receiverNamespace, eq(receiverNamespace.userId, receiver.id))
      .leftJoin(receiverForge, eq(receiverForge.userId, receiver.id))
      .leftJoin(giver, eq(giver.id, gitUsernameReservations.appliedByUserId))
      .leftJoin(giverNamespace, eq(giverNamespace.userId, giver.id))
      .leftJoin(giverForge, eq(giverForge.userId, giver.id))
      .where(isNotNull(gitUsernameReservations.appliedAt))
      .orderBy(desc(gitUsernameReservations.appliedAt))
      .limit(GIT_USERNAME_GIVEN_LIMIT),
  ]);

  const view = (
    row: GitUsernameReservationRow,
    reservedBy: PersonColumns,
  ): GitUsernameReservationView => ({
    id: row.id,
    username: row.slug,
    note: row.note,
    reservedBy: personOf(reservedBy),
    createdAt: row.createdAt,
  });
  return {
    reservations: live.map((item) => view(item.row, item.reservedBy)),
    given: given.map((item) => ({
      ...view(item.row, item.reservedBy),
      givenTo: personOf(item.givenTo),
      givenBy: personOf(item.givenBy),
      kind: item.row.appliedKind ?? "claim",
      givenAt: item.row.appliedAt!,
    })),
  };
}

export type ReserveGitUsernameResult =
  | { readonly ok: true; readonly reservation: GitUsernameReservationRow }
  /**
   * `taken`: someone has the name, or is paying for it. `reserved`: it is
   * reserved already. `limit`: {@link GIT_USERNAME_RESERVATION_LIMIT} are live.
   */
  | { readonly ok: false; readonly reason: "taken" | "reserved" | "limit" };

/**
 * Keep `slug` back until it is given or released. The caller has checked the
 * name's shape and that the person asking is a platform admin.
 */
export async function reserveGitUsername(input: {
  readonly slug: string;
  readonly note: string | null;
  readonly reservedByUserId: string;
  readonly now?: Date;
}): Promise<ReserveGitUsernameResult> {
  const now = input.now ?? new Date();
  const slugLower = input.slug.toLowerCase();
  try {
    return await db.transaction(async (tx): Promise<ReserveGitUsernameResult> => {
      const [taken] = await tx
        .select({ id: gitNamespaces.id })
        .from(gitNamespaces)
        .where(eq(gitNamespaces.slugLower, slugLower))
        .limit(1);
      if (taken) return { ok: false, reason: "taken" };
      // Someone at Checkout for it keeps it: their payment would otherwise be refunded.
      const [held] = await tx
        .select({ id: gitUsernameHolds.id })
        .from(gitUsernameHolds)
        .where(and(eq(gitUsernameHolds.slugLower, slugLower), gt(gitUsernameHolds.expiresAt, now)))
        .limit(1);
      if (held) return { ok: false, reason: "taken" };
      const [count] = await tx
        .select({ live: sql<number>`count(*)::int` })
        .from(gitUsernameReservations)
        .where(isNull(gitUsernameReservations.appliedAt));
      if ((count?.live ?? 0) >= GIT_USERNAME_RESERVATION_LIMIT) {
        return { ok: false, reason: "limit" };
      }
      const [reservation] = await tx
        .insert(gitUsernameReservations)
        .values({
          id: crypto.randomUUID(),
          slug: input.slug,
          slugLower,
          note: input.note,
          reservedByUserId: input.reservedByUserId,
          createdAt: now,
        })
        .returning();
      return { ok: true, reservation: reservation! };
    });
  } catch (error) {
    // The live index: the name is reserved already.
    if (!isUniqueViolation(error)) throw error;
    return { ok: false, reason: "reserved" };
  }
}

/** Give a reservation up: the name is free again. False when it is gone, or was given. */
export async function releaseGitUsernameReservation(reservationId: string): Promise<boolean> {
  const [row] = await db
    .delete(gitUsernameReservations)
    .where(
      and(eq(gitUsernameReservations.id, reservationId), isNull(gitUsernameReservations.appliedAt)),
    )
    .returning({ id: gitUsernameReservations.id });
  return row !== undefined;
}

export type ApplyGitUsernameReservationResult =
  | {
      readonly ok: true;
      readonly namespace: NamespaceRow;
      /** `claim`: their first username. `rename`: a change from `from`. */
      readonly kind: "claim" | "rename";
      readonly from: string | null;
    }
  /**
   * `not_found`: no such live reservation. `no_user`: no such person.
   * `taken`: someone has the name after all.
   */
  | { readonly ok: false; readonly reason: "not_found" | "no_user" | "taken" };

/** Thrown inside the transaction so that what it wrote is rolled back. */
class Refused extends Error {
  constructor(readonly reason: "not_found" | "no_user" | "taken") {
    super(reason);
  }
}

/**
 * Give a reserved name to a person: it is their username from here on, at no
 * charge. Someone with no username gets their first one, exactly the rows
 * their own claim writes; someone with one is renamed, and their old URLs
 * stop resolving as after any rename. Whatever name they were about to pay
 * for is no longer kept for them.
 */
export async function applyGitUsernameReservation(input: {
  readonly reservationId: string;
  readonly userId: string;
  readonly appliedByUserId: string;
  readonly now?: Date;
}): Promise<ApplyGitUsernameReservationResult> {
  const now = input.now ?? new Date();
  try {
    return await db.transaction(async (tx): Promise<ApplyGitUsernameReservationResult> => {
      const [user] = await tx
        .select({ id: users.id, displayName: users.displayName })
        .from(users)
        .where(eq(users.id, input.userId))
        .limit(1);
      if (!user) throw new Refused("no_user");
      const [current] = await tx
        .select()
        .from(gitNamespaces)
        .where(eq(gitNamespaces.userId, user.id))
        .limit(1);
      const kind = current ? ("rename" as const) : ("claim" as const);
      // Marked first, and only while it is live: two admins giving the same
      // name at once, the second finds nothing to mark.
      const [reservation] = await tx
        .update(gitUsernameReservations)
        .set({
          appliedToUserId: user.id,
          appliedByUserId: input.appliedByUserId,
          appliedKind: kind,
          appliedAt: now,
        })
        .where(
          and(
            eq(gitUsernameReservations.id, input.reservationId),
            isNull(gitUsernameReservations.appliedAt),
          ),
        )
        .returning();
      if (!reservation) throw new Refused("not_found");

      let namespace: NamespaceRow | null = null;
      if (current) {
        const [taken] = await tx
          .select({ id: gitNamespaces.id })
          .from(gitNamespaces)
          .where(eq(gitNamespaces.slugLower, reservation.slugLower))
          .limit(1);
        if (taken) throw new Refused("taken");
        const [renamed] = await tx
          .update(gitNamespaces)
          .set({
            slug: reservation.slug,
            slugLower: reservation.slugLower,
            renamedAt: now,
            updatedAt: now,
          })
          .where(eq(gitNamespaces.id, current.id))
          .returning();
        namespace = renamed ?? null;
      } else {
        namespace = await insertGitUserNamespace(tx, {
          userId: user.id,
          slug: reservation.slug,
          displayName: user.displayName,
        });
      }
      if (!namespace) throw new Refused("taken");
      await tx.delete(gitUsernameHolds).where(eq(gitUsernameHolds.userId, user.id));
      return { ok: true, namespace, kind, from: current?.slug ?? null };
    });
  } catch (error) {
    if (error instanceof Refused) return { ok: false, reason: error.reason };
    // The slug's own index: a claim landed between the read and the write.
    if (!isUniqueViolation(error)) throw error;
    return { ok: false, reason: "taken" };
  }
}

/** One person as the admin page names them, or null when there is no such account. */
export async function gitUsernamePerson(userId: string): Promise<GitUsernamePerson | null> {
  const [row] = await db
    .select(personColumns(users, gitNamespaces, gitUsers))
    .from(users)
    .leftJoin(gitNamespaces, eq(gitNamespaces.userId, users.id))
    .leftJoin(gitUsers, eq(gitUsers.userId, users.id))
    .where(eq(users.id, userId))
    .limit(1);
  return row ? personOf(row) : null;
}

/**
 * People to give a name to, for the admin page's picker: by the start of
 * their email, their username or their name. Unlike the forge's own search
 * this finds people who have no username yet, and answers their email, so it
 * is for a platform admin only.
 */
export async function searchGitUsernamePeople(query: string): Promise<GitUsernamePerson[]> {
  const q = query.trim();
  if (q === "") return [];
  const pattern = `${q.replace(/[\\%_]/g, "\\$&")}%`;
  const rows = await db
    .select(personColumns(users, gitNamespaces, gitUsers))
    .from(users)
    .leftJoin(gitNamespaces, eq(gitNamespaces.userId, users.id))
    .leftJoin(gitUsers, eq(gitUsers.userId, users.id))
    .where(
      or(
        ilike(users.email, pattern),
        ilike(users.displayName, pattern),
        sql`${gitNamespaces.slugLower} like ${pattern.toLowerCase()}`,
        ilike(gitNamespaces.displayName, pattern),
      ),
    )
    .orderBy(users.email)
    .limit(GIT_USERNAME_PERSON_LIMIT);
  return rows.flatMap((row) => personOf(row) ?? []);
}
