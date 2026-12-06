/**
 * Settings > Usernames in the mock: a few usernames kept back, one given, and
 * a handful of people to give one to, two of whom have no username yet. Only
 * the `admin` scenario is let in, as only a platform admin is.
 */
import {
  NAME_MAX_LENGTH,
  nameProblemMessage,
  namespaceSlugProblem,
  type GivenUsername,
  type UsernamePerson,
  type UsernameReservation,
} from "@infrawrench/git-contract";
import {
  badRequest,
  conflict,
  defineMockHandlers,
  mockError,
  notFound,
  ok,
  type Mutable,
} from "../define";
import { claimUsername, namespaces, requireUser, session } from "../db";
import { FIXTURE_PEOPLE } from "../git";

const hoursAgo = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString();

/** Everyone with an account: the fixtures' people, and two who have not chosen a username. */
const people: Array<Mutable<UsernamePerson>> = [
  ...Object.entries(FIXTURE_PEOPLE).map(([email, person]) => ({
    id: person.id,
    email,
    displayName: person.displayName,
    username: person.username,
    avatarUrl: person.avatarUrl,
  })),
  {
    id: "user_lena",
    email: "lena@northwind.example",
    displayName: "Lena Okafor",
    username: null,
    avatarUrl: null,
  },
  {
    id: "user_tomas",
    email: "tomas@harbour.example",
    displayName: "Tomás Rey",
    username: null,
    avatarUrl: null,
  },
];

/** A person as they are now: the signed-in one's username is the session's. */
const personNow = (person: UsernamePerson): UsernamePerson =>
  person.id === session().user?.id
    ? { ...person, username: session().user?.username ?? null }
    : person;

const admin = (): UsernamePerson => {
  const user = requireUser();
  if (!session().canReserveUsernames) {
    throw mockError(403, "This is for the site's operators, from a signed-in browser");
  }
  return personNow(people.find((person) => person.id === user.id)!);
};

let nextId = 1;
const newId = (): string => `reservation_${nextId++}`;

const mara = people.find((person) => person.id === "user_mara")!;
const jonas = people.find((person) => person.id === "user_jonas")!;

const reservations: UsernameReservation[] = [
  {
    id: newId(),
    username: "nova",
    note: "Nova Labs, until their founder signs up",
    reservedBy: mara,
    createdAt: hoursAgo(5),
  },
  {
    id: newId(),
    username: "kit",
    note: null,
    reservedBy: mara,
    createdAt: hoursAgo(30),
  },
];

const given: GivenUsername[] = [
  {
    id: newId(),
    username: "jonas",
    note: "Maintainer of the importer",
    reservedBy: mara,
    createdAt: hoursAgo(24 * 9),
    givenTo: jonas,
    givenBy: mara,
    kind: "claim",
    givenAt: hoursAgo(24 * 8),
  },
];

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** Whether the mock's own username answers should read a name as taken. */
export const usernameIsReserved = (username: string): boolean =>
  reservations.some((reservation) => same(reservation.username, username));

export default defineMockHandlers({
  usernames: {
    list: () => {
      admin();
      return {
        reservations: reservations.map((item) => ({
          ...item,
          reservedBy: item.reservedBy ? personNow(item.reservedBy) : null,
        })),
        given: given.map((item) => ({
          ...item,
          givenTo: item.givenTo ? personNow(item.givenTo) : null,
        })),
      };
    },
    reserve: ({ payload }) => {
      const by = admin();
      const problem = namespaceSlugProblem(payload.username);
      if (problem !== null) {
        throw badRequest(
          nameProblemMessage(problem, NAME_MAX_LENGTH),
          problem === "reserved" ? "username_reserved" : "username_invalid",
        );
      }
      if (
        namespaces.some((namespace) => same(namespace.slug, payload.username)) ||
        people.some((person) => person.username !== null && same(person.username, payload.username))
      ) {
        throw conflict("That username is taken", "username_taken");
      }
      if (usernameIsReserved(payload.username)) {
        throw conflict("That username is reserved already", "username_taken");
      }
      const note = payload.note?.trim() ?? "";
      const reservation: UsernameReservation = {
        id: newId(),
        username: payload.username,
        note: note === "" ? null : note,
        reservedBy: by,
        createdAt: new Date().toISOString(),
      };
      reservations.unshift(reservation);
      return reservation;
    },
    release: ({ params }) => {
      admin();
      const index = reservations.findIndex((item) => item.id === params.id);
      if (index === -1) throw notFound("That reservation is gone");
      reservations.splice(index, 1);
      return ok;
    },
    give: ({ params, payload }) => {
      const by = admin();
      const index = reservations.findIndex((item) => item.id === params.id);
      if (index === -1) throw notFound("That reservation is gone");
      const person = people.find((item) => item.id === payload.userId);
      if (person === undefined) throw notFound("No such person");
      const reservation = reservations[index]!;
      const from = personNow(person).username;
      reservations.splice(index, 1);
      person.username = reservation.username;
      if (person.id === session().user?.id) claimUsername(reservation.username);
      given.unshift({
        ...reservation,
        givenTo: person,
        givenBy: by,
        kind: from === null ? "claim" : "rename",
        givenAt: new Date().toISOString(),
      });
      return {
        namespace: {
          slug: reservation.username,
          kind: "user",
          displayName: person.displayName,
          avatarUrl: person.avatarUrl,
        },
        kind: from === null ? "claim" : "rename",
        from,
      };
    },
    searchPeople: ({ query }) => {
      admin();
      const q = query.q.trim().toLowerCase();
      if (q === "") return { people: [] };
      return {
        people: people
          .map(personNow)
          .filter((person) =>
            [person.email, person.username ?? "", person.displayName ?? ""].some((text) =>
              text.toLowerCase().startsWith(q),
            ),
          )
          .slice(0, 10),
      };
    },
  },
});
