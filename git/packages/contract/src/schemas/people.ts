/**
 * People and namespaces as the forge shows them.
 */
import { Schema } from "effect";
import { GIT_PERMISSIONS } from "../http/annotations";
import { AVATAR_MAX_BASE64_LENGTH, BIO_MAX_LENGTH } from "../profile";
import { IsoDateTime, Visibility } from "./common";

/**
 * A person, wherever one is named: an author, an assignee, a reviewer. `id`
 * is the Infrawrench user id. `username` is null until they claim one, which
 * only happens for people named by the app's own tables (an organisation
 * member who has never opened the forge).
 *
 * A commit's author, committer or co-author may be a bot account instead
 * (`bots.ts`): `kind` is `bot`, `id` is `bot:<username>` and `avatarUrl` is a
 * path on this site. Nothing else names a bot.
 */
export const UserRef = Schema.Struct({
  id: Schema.String,
  username: Schema.NullOr(Schema.String),
  displayName: Schema.NullOr(Schema.String),
  avatarUrl: Schema.NullOr(Schema.String),
  kind: Schema.optionalKey(Schema.Literals(["user", "bot"])).annotate({
    description: "`bot` for a bot account. Absent for a person.",
  }),
}).annotate({ identifier: "UserRef" });
export type UserRef = typeof UserRef.Type;

export const NamespaceKind = Schema.Literals(["user", "org"]).annotate({
  identifier: "NamespaceKind",
});
export type NamespaceKind = typeof NamespaceKind.Type;

/** A namespace where one is named beside something else (a repository's owner). */
export const NamespaceRef = Schema.Struct({
  slug: Schema.String,
  kind: NamespaceKind,
  displayName: Schema.NullOr(Schema.String),
  avatarUrl: Schema.NullOr(Schema.String),
}).annotate({ identifier: "NamespaceRef" });
export type NamespaceRef = typeof NamespaceRef.Type;

/** What the viewer may do in a namespace, for the buttons its page shows. */
export const NamespaceViewer = Schema.Struct({
  isOwner: Schema.Boolean.annotate({
    description: "The viewer's own namespace, or an organisation they hold `git:admin` in.",
  }),
  canCreateRepository: Schema.Boolean,
  canAdminister: Schema.Boolean.annotate({
    description: "May edit the profile and rename the namespace.",
  }),
  permissions: Schema.Array(Schema.Literals(GIT_PERMISSIONS)).annotate({
    description:
      "The viewer's `git:*` permissions in the organisation. Empty for a user namespace and for non-members.",
  }),
}).annotate({ identifier: "NamespaceViewer" });
export type NamespaceViewer = typeof NamespaceViewer.Type;

/** A user's or an organisation's page. */
export const Namespace = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  kind: NamespaceKind,
  displayName: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String).annotate({
    description: "The bio: plain text, shown as one paragraph with its web addresses linked.",
  }),
  avatarUrl: Schema.NullOr(Schema.String).annotate({
    description:
      "An organisation's uploaded picture (a path on this site, `/-/avatar/...`), or a person's from their Infrawrench account.",
  }),
  websiteUrl: Schema.NullOr(Schema.String),
  location: Schema.NullOr(Schema.String),
  userId: Schema.NullOr(Schema.String).annotate({
    description: "The Infrawrench user, for a user namespace.",
  }),
  organizationId: Schema.NullOr(Schema.String).annotate({
    description:
      "The Infrawrench organisation, for an organisation's namespace. Only sent to its members.",
  }),
  appUrl: Schema.NullOr(Schema.String).annotate({
    description: "The organisation in the Infrawrench app. Only sent to its members.",
  }),
  repositoryCount: Schema.Int.annotate({
    description: "Repositories the viewer can see.",
  }),
  openSource: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      "An organisation on Infrawrench for Open Source: its plan is complimentary because it runs a large open source project. Sent to everyone, without the GitHub organisation it was verified through. Absent from an older server, and false for a person.",
  }),
  createdAt: IsoDateTime,
  viewer: NamespaceViewer,
}).annotate({ identifier: "Namespace" });
export type Namespace = typeof Namespace.Type;

export const NamespaceUpdate = Schema.Struct({
  displayName: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(100)))),
  description: Schema.optionalKey(
    Schema.NullOr(Schema.String.check(Schema.isMaxLength(BIO_MAX_LENGTH))),
  ),
  websiteUrl: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(500)))),
  location: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(100)))),
}).annotate({ identifier: "NamespaceUpdate" });
export type NamespaceUpdate = typeof NamespaceUpdate.Type;

/** An organisation's picture, as the bytes of the file in base64. */
export const NamespaceAvatarUpload = Schema.Struct({
  image: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(AVATAR_MAX_BASE64_LENGTH),
  ).annotate({
    description:
      "A PNG, JPEG or WebP file in base64, 1 MB at most and 16 to 2048 pixels on each side. What it is is read from its bytes.",
  }),
}).annotate({ identifier: "NamespaceAvatarUpload" });
export type NamespaceAvatarUpload = typeof NamespaceAvatarUpload.Type;

/** An Infrawrench organisation the signed-in person belongs to. */
export const SessionOrganization = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  namespace: Schema.NullOr(Schema.String).annotate({
    description: "Its namespace's slug, or null while nobody has claimed one.",
  }),
  permissions: Schema.Array(Schema.Literals(GIT_PERMISSIONS)).annotate({
    description: "The person's `git:*` permissions there.",
  }),
  namespacePlanRefusal: Schema.NullOr(Schema.String).annotate({
    description:
      "Why the organisation's plan does not let it claim a namespace, as the sentence the claim would refuse with: an organisation's namespace needs a paid plan. Null when the plan allows it, and for one that has a namespace.",
  }),
  canClaimNamespace: Schema.Boolean.annotate({
    description:
      "Holds `git:admin` in a signed-in browser, Git is on for the organisation, its plan allows it and it has no namespace yet.",
  }),
  privateRepositories: Schema.Boolean.annotate({
    description: "One more private repository fits the organisation's plan.",
  }),
  privateRepositoryRefusal: Schema.NullOr(Schema.String).annotate({
    description:
      "Why not, as the sentence `create` would refuse with. Null when `privateRepositories` is true.",
  }),
  defaultVisibility: Visibility.annotate({
    description:
      "What a new repository in its namespace starts as, set in the app (Settings > Git).",
  }),
  paid: Schema.Boolean.annotate({
    description:
      "On a paid plan, which CI needs. Read when a person chooses where their own repositories run (`Session.personal.workspace`).",
  }),
}).annotate({ identifier: "SessionOrganization" });
export type SessionOrganization = typeof SessionOrganization.Type;

export const SessionUser = Schema.Struct({
  id: Schema.String,
  email: Schema.String,
  username: Schema.NullOr(Schema.String),
  displayName: Schema.NullOr(Schema.String),
  avatarUrl: Schema.NullOr(Schema.String),
}).annotate({ identifier: "SessionUser" });
export type SessionUser = typeof SessionUser.Type;

/** The organisation a person's own repositories run in. */
export const PersonalWorkspace = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
}).annotate({ identifier: "PersonalWorkspace" });
export type PersonalWorkspace = typeof PersonalWorkspace.Type;

/**
 * Who is signed in. `user` is null for a signed-out browser, which every page
 * of a public repository still renders for.
 */
export const Session = Schema.Struct({
  user: Schema.NullOr(SessionUser),
  onboarding: Schema.NullOr(
    Schema.Struct({
      needsUsername: Schema.Boolean.annotate({
        description:
          "Signed in without a username yet: send them to the username page before anything that writes.",
      }),
      suggestedUsername: Schema.NullOr(Schema.String).annotate({
        description: "A free, valid username derived from their name or email, to prefill.",
      }),
    }),
  ).annotate({ description: "Null when signed out." }),
  personal: Schema.NullOr(
    Schema.Struct({
      privateRepositories: Schema.Boolean.annotate({
        description: "One more private repository fits the person's own namespace.",
      }),
      privateRepositoryRefusal: Schema.NullOr(Schema.String).annotate({
        description: "Why not, as a sentence. Null when `privateRepositories` is true.",
      }),
      defaultVisibility: Visibility,
      workspace: Schema.NullOr(PersonalWorkspace).annotate({
        description:
          "The organisation the person's own repositories run CI and review agents in, and are billed to. Null when they chose none, and once they are no longer a member of it. One of `organizations`; changed with `setWorkspace`.",
      }),
    }),
  ).annotate({
    description:
      "What the person's own namespace may take. Null when signed out or without a username.",
  }),
  organizations: Schema.Array(SessionOrganization),
  signInUrl: Schema.String.annotate({
    description: "Where to send a signed-out browser (`/auth/sign-in`); add `?returnTo=`.",
  }),
  appUrl: Schema.String.annotate({ description: "The Infrawrench app's origin, for links back." }),
  reservedNamesAllowed: Schema.Boolean.annotate({
    description: "A platform admin: may give an organisation a reserved name.",
  }),
  canReserveUsernames: Schema.Boolean.annotate({
    description:
      "A platform admin in a signed-in browser: may keep usernames back and give them to people (`usernames`).",
  }),
  sshEnabled: Schema.Boolean.annotate({
    description: "Whether Git over SSH is offered: SSH clone URLs, SSH keys and deploy keys.",
  }),
}).annotate({ identifier: "Session" });
export type Session = typeof Session.Type;

export const UsernameAvailability = Schema.Struct({
  username: Schema.String,
  available: Schema.Boolean,
  reason: Schema.NullOr(Schema.Literals(["taken", "reserved", "invalid"])),
  message: Schema.NullOr(Schema.String).annotate({
    description: "Why not, as a sentence. Null when available.",
  }),
  priceCents: Schema.NullOr(Schema.Finite).annotate({
    description:
      "What the caller pays to take it, once, in US cents: a username of 6 characters or fewer. Null when it is free, or not available.",
  }),
}).annotate({ identifier: "UsernameAvailability" });
export type UsernameAvailability = typeof UsernameAvailability.Type;

/**
 * A person as the usernames admin page names them: by email, since the
 * person a name is for may have no username yet. Sent to platform admins only.
 */
export const UsernamePerson = Schema.Struct({
  id: Schema.String.annotate({ description: "The Infrawrench user id." }),
  email: Schema.String,
  displayName: Schema.NullOr(Schema.String),
  username: Schema.NullOr(Schema.String).annotate({
    description: "Their username now. Null while they have none.",
  }),
  avatarUrl: Schema.NullOr(Schema.String),
}).annotate({ identifier: "UsernamePerson" });
export type UsernamePerson = typeof UsernamePerson.Type;

/** A username a platform admin is keeping back: nobody can claim it, change to it or pay for it. */
export const UsernameReservation = Schema.Struct({
  id: Schema.String,
  username: Schema.String.annotate({ description: "As it will be given: case is kept." }),
  note: Schema.NullOr(Schema.String).annotate({ description: "Who it is kept for." }),
  reservedBy: Schema.NullOr(UsernamePerson).annotate({
    description: "The admin who reserved it. Null when their account is gone.",
  }),
  createdAt: Schema.String,
}).annotate({ identifier: "UsernameReservation" });
export type UsernameReservation = typeof UsernameReservation.Type;

/** A reserved username that was given to a person: the record of it, which holds nothing. */
export const GivenUsername = Schema.Struct({
  ...UsernameReservation.fields,
  givenTo: Schema.NullOr(UsernamePerson).annotate({
    description:
      "The person, as they are now: their username may have changed since. Null when their account is gone.",
  }),
  givenBy: Schema.NullOr(UsernamePerson),
  kind: Schema.Literals(["claim", "rename"]).annotate({
    description: "`claim`: it was their first username. `rename`: it replaced the one they had.",
  }),
  givenAt: Schema.String,
}).annotate({ identifier: "GivenUsername" });
export type GivenUsername = typeof GivenUsername.Type;

export const UsernameCheckoutStart = Schema.Struct({
  username: Schema.String,
  checkoutUrl: Schema.String.annotate({
    description: "Where to send the browser to pay. Good for a few minutes.",
  }),
  expiresAt: Schema.String.annotate({
    description: "Until when the username is kept for the caller.",
  }),
}).annotate({ identifier: "UsernameCheckoutStart" });
export type UsernameCheckoutStart = typeof UsernameCheckoutStart.Type;

export const UsernameCheckout = Schema.Struct({
  hold: Schema.NullOr(
    Schema.Struct({ username: Schema.String, expiresAt: Schema.String }),
  ).annotate({ description: "The username kept for the caller while they pay, if any." }),
  purchase: Schema.NullOr(
    Schema.Struct({
      username: Schema.String,
      status: Schema.Literals(["claimed", "refund_due", "refunded"]).annotate({
        description:
          "`claimed`: the username is theirs. `refund_due` and `refunded`: it was taken before the payment settled, and the payment is being or has been refunded.",
      }),
      amountCents: Schema.NullOr(Schema.Finite),
      at: Schema.String,
    }),
  ).annotate({ description: "The caller's most recent payment for a username, if any." }),
}).annotate({ identifier: "UsernameCheckout" });
export type UsernameCheckout = typeof UsernameCheckout.Type;

export const WorkspaceCheckoutStart = Schema.Struct({
  checkoutUrl: Schema.String.annotate({
    description: "Where to send the browser to pay. Good for a few minutes.",
  }),
}).annotate({ identifier: "WorkspaceCheckoutStart" });
export type WorkspaceCheckoutStart = typeof WorkspaceCheckoutStart.Type;
