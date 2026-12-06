/**
 * `/api/admin/usernames`: usernames a platform admin keeps back, and gives to
 * a person.
 *
 * A reserved username reads as taken to everyone (`usernameAvailability`,
 * `claimUsername`, `renameUsername`, `startUsernameCheckout`, an
 * organisation's claim) until it is given or released. Giving it makes it a
 * person's username at once, whatever its length: the price of a short
 * username (`limits.ts`) is for a name a person takes themselves.
 *
 * Every endpoint here is for a platform admin in a signed-in browser
 * (`RequiresPlatformAdmin`), refused before its payload is read. Nobody else
 * learns from an answer here that a name is reserved rather than taken.
 */
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { RequiresPlatformAdmin, RequiresUser, SuccessDescription } from "../http/annotations";
import { Authentication } from "../http/auth";
import { BadRequest, Conflict, NotFound } from "../http/errors";
import { USERNAME_RESERVATION_NOTE_MAX_LENGTH } from "../limits";
import {
  GivenUsername,
  NamespaceRef,
  UsernamePerson,
  UsernameReservation,
} from "../schemas/people";

const ReservationId = { id: Schema.String.annotate({ description: "The reservation's id." }) };

export class UsernamesGroup extends HttpApiGroup.make("usernames")
  .add(
    HttpApiEndpoint.get("list", "/", {
      success: Schema.Struct({
        reservations: Schema.Array(UsernameReservation).annotate({
          description: "Every username kept back now, newest first.",
        }),
        given: Schema.Array(GivenUsername).annotate({
          description: "The usernames given most recently, newest first: at most fifty.",
        }),
      }),
    })
      .annotate(RequiresUser, true)
      .annotate(RequiresPlatformAdmin, true)
      .annotate(OpenApi.Summary, "List reserved and given usernames")
      .annotate(SuccessDescription, "Reserved and given usernames"),
    HttpApiEndpoint.post("reserve", "/", {
      payload: Schema.Struct({
        username: Schema.String.annotate({
          description:
            "Letters, digits, dots, dashes and underscores (`names.ts`). Case is kept: the person gets it as spelled here.",
        }),
        note: Schema.optional(
          Schema.NullOr(
            Schema.String.check(Schema.isMaxLength(USERNAME_RESERVATION_NOTE_MAX_LENGTH)),
          ),
        ).annotate({ description: "Who it is kept for. Shown on this page only." }),
      }),
      success: UsernameReservation,
      error: [BadRequest, Conflict],
    })
      .annotate(RequiresUser, true)
      .annotate(RequiresPlatformAdmin, true)
      .annotate(OpenApi.Summary, "Reserve a username")
      .annotate(
        OpenApi.Description,
        "Keeps a free username back. 400 `username_invalid` or `username_reserved` when the rules refuse the name, 409 `username_taken` when someone has it, is paying for it, or it is reserved already.",
      )
      .annotate(SuccessDescription, "The reservation"),
    HttpApiEndpoint.delete("release", "/:id", {
      params: ReservationId,
      success: Schema.Struct({ ok: Schema.Literal(true) }),
      error: NotFound,
    })
      .annotate(RequiresUser, true)
      .annotate(RequiresPlatformAdmin, true)
      .annotate(OpenApi.Summary, "Release a reserved username")
      .annotate(
        OpenApi.Description,
        "The username is free again. 404 when it is gone, or was given to someone.",
      )
      .annotate(SuccessDescription, "Released"),
    HttpApiEndpoint.post("give", "/:id/give", {
      params: ReservationId,
      payload: Schema.Struct({
        userId: Schema.String.annotate({
          description: "The Infrawrench user to give it to (`searchPeople`).",
        }),
      }),
      success: Schema.Struct({
        namespace: NamespaceRef,
        kind: Schema.Literals(["claim", "rename"]).annotate({
          description: "`claim`: their first username. `rename`: a change from `from`.",
        }),
        from: Schema.NullOr(Schema.String).annotate({
          description: "The username they had, whose URLs no longer resolve. Null for a first one.",
        }),
      }),
      error: [NotFound, Conflict],
    })
      .annotate(RequiresUser, true)
      .annotate(RequiresPlatformAdmin, true)
      .annotate(OpenApi.Summary, "Give a reserved username to a person")
      .annotate(
        OpenApi.Description,
        "It is their username at once and they pay nothing, whatever its length. Someone with a username is renamed, with no limit on how often. 404 when the reservation or the person is gone, 409 `username_taken` when someone has the name after all.",
      )
      .annotate(SuccessDescription, "The person's namespace"),
    HttpApiEndpoint.get("searchPeople", "/people", {
      query: {
        q: Schema.String.annotate({
          description: "The start of an email address, a username or a display name.",
        }),
      },
      success: Schema.Struct({ people: Schema.Array(UsernamePerson) }),
    })
      .annotate(RequiresUser, true)
      .annotate(RequiresPlatformAdmin, true)
      .annotate(OpenApi.Summary, "Find people to give a username to")
      .annotate(
        OpenApi.Description,
        "Everyone with an Infrawrench account, with or without a username, and at most ten of them.",
      )
      .annotate(SuccessDescription, "People"),
  )
  .prefix("/api/admin/usernames")
  .middleware(Authentication)
  .annotate(OpenApi.Title, "Usernames") {}
