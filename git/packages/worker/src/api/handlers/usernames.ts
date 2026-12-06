/**
 * `/api/admin/usernames`: usernames a platform admin keeps back and gives to
 * a person (server-core `git/username-reservations.ts`, which the app's
 * tables and the paid short usernames share).
 *
 * Who may call is the middleware's (`RequiresPlatformAdmin`): a platform
 * admin in a signed-in browser, refused before a payload is read. Nothing
 * here asks again, and nothing here is reachable with a token.
 */
import { HttpApiBuilder } from "effect/http-api";
import {
  GitApi,
  NAME_MAX_LENGTH,
  type UsernamePerson,
  badRequest,
  conflict,
  nameProblemMessage,
  namespaceSlugProblem,
  notFound,
} from "@infrawrench/git-contract";
import {
  GIT_USERNAME_RESERVATION_LIMIT,
  type GitUsernamePerson,
  type GitUsernameReservationView,
  applyGitUsernameReservation,
  gitUsernamePerson,
  listGitUsernameReservations,
  releaseGitUsernameReservation,
  reserveGitUsername,
  searchGitUsernamePeople,
} from "@infrawrench/server-core/git/username-reservations";
import { op } from "../context";
import { iso } from "../views/repositories";

const personView = (person: GitUsernamePerson | null): UsernamePerson | null =>
  person === null
    ? null
    : {
        id: person.id,
        email: person.email,
        displayName: person.displayName,
        username: person.username,
        avatarUrl: person.avatarUrl,
      };

const reservationView = (reservation: GitUsernameReservationView) => ({
  id: reservation.id,
  username: reservation.username,
  note: reservation.note,
  reservedBy: personView(reservation.reservedBy),
  createdAt: iso(reservation.createdAt),
});

export const UsernamesHandlers = HttpApiBuilder.group(GitApi, "usernames", (handlers) =>
  handlers
    .handle(
      "list",
      op(async () => {
        const { reservations, given } = await listGitUsernameReservations();
        return {
          reservations: reservations.map(reservationView),
          given: given.map((item) => ({
            ...reservationView(item),
            givenTo: personView(item.givenTo),
            givenBy: personView(item.givenBy),
            kind: item.kind,
            givenAt: iso(item.givenAt),
          })),
        };
      }),
    )
    .handle(
      "reserve",
      op(async (cx, { payload }) => {
        // The names nobody may have (`names.ts`) stay nobody's: a person
        // called `admin` or `settings` is what that list is there to prevent.
        const problem = namespaceSlugProblem(payload.username);
        if (problem !== null) {
          throw badRequest(
            nameProblemMessage(problem, NAME_MAX_LENGTH),
            problem === "reserved" ? "username_reserved" : "username_invalid",
          );
        }
        const note = payload.note?.trim() ?? "";
        const reserved = await reserveGitUsername({
          slug: payload.username,
          note: note === "" ? null : note,
          reservedByUserId: cx.userId!,
        });
        if (!reserved.ok) {
          throw reserved.reason === "limit"
            ? conflict(
                `${GIT_USERNAME_RESERVATION_LIMIT} usernames are reserved. Release one to reserve another`,
              )
            : conflict(
                reserved.reason === "reserved"
                  ? "That username is reserved already"
                  : "That username is taken",
                "username_taken",
              );
        }
        return reservationView({
          id: reserved.reservation.id,
          username: reserved.reservation.slug,
          note: reserved.reservation.note,
          reservedBy: await gitUsernamePerson(cx.userId!),
          createdAt: reserved.reservation.createdAt,
        });
      }),
    )
    .handle(
      "release",
      op(async (_cx, { params }) => {
        if (!(await releaseGitUsernameReservation(params.id))) {
          throw notFound("That reservation is gone");
        }
        return { ok: true as const };
      }),
    )
    .handle(
      "give",
      op(async (cx, { params, payload }) => {
        const given = await applyGitUsernameReservation({
          reservationId: params.id,
          userId: payload.userId,
          appliedByUserId: cx.userId!,
        });
        if (!given.ok) {
          throw given.reason === "taken"
            ? conflict("That username is taken", "username_taken")
            : notFound(given.reason === "no_user" ? "No such person" : "That reservation is gone");
        }
        return {
          namespace: {
            slug: given.namespace.slug,
            kind: given.namespace.kind,
            displayName: given.namespace.displayName,
            avatarUrl: given.namespace.avatarUrl,
          },
          kind: given.kind,
          from: given.from,
        };
      }),
    )
    .handle(
      "searchPeople",
      op(async (_cx, { query }) => ({
        people: (await searchGitUsernamePeople(query.q)).flatMap(
          (person) => personView(person) ?? [],
        ),
      })),
    ),
);
