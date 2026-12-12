/**
 * Claimable temporary organisations and temporary user accounts created via
 * `ombud.io/auth.md`.
 */
import { Schema } from "effect";
import { IsoDateTime, Visibility } from "./common";

export const TemporaryAccountKind = Schema.Literals(["org", "user"]).annotate({
  identifier: "TemporaryAccountKind",
});
export type TemporaryAccountKind = typeof TemporaryAccountKind.Type;

export const CreateTemporaryOrgPayload = Schema.Struct({
  name: Schema.optionalKey(
    Schema.String.annotate({
      description: "Display name for the temporary organisation (100 characters at most).",
    }),
  ),
  slug: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Optional preferred organisation namespace (7+ characters, non-OG). If omitted, an available non-OG slug is generated automatically.",
    }),
  ),
}).annotate({ identifier: "CreateTemporaryOrgPayload" });
export type CreateTemporaryOrgPayload = typeof CreateTemporaryOrgPayload.Type;

export const CreateTemporaryUserPayload = Schema.Struct({
  username: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Optional preferred username (7+ characters, non-OG). If omitted, an available username is generated automatically.",
    }),
  ),
  displayName: Schema.optionalKey(
    Schema.String.annotate({
      description: "Optional display name for the temporary user (100 characters at most).",
    }),
  ),
}).annotate({ identifier: "CreateTemporaryUserPayload" });
export type CreateTemporaryUserPayload = typeof CreateTemporaryUserPayload.Type;

export const TemporaryLimits = Schema.Struct({
  publicRepositories: Schema.Literal("unlimited"),
  privateRepositories: Schema.Int,
  privateStorageBytes: Schema.Finite,
  ciFreeVcpuMinutesPerMonth: Schema.Int,
}).annotate({ identifier: "TemporaryLimits" });
export type TemporaryLimits = typeof TemporaryLimits.Type;

export const TemporaryAccountCreated = Schema.Struct({
  id: Schema.String,
  kind: TemporaryAccountKind,
  namespace: Schema.String.annotate({
    description: "The Ombud namespace slug (`ombud.io/<namespace>`).",
  }),
  username: Schema.NullOr(Schema.String).annotate({
    description: "The user's username for a temporary user, or null for a temporary organisation.",
  }),
  organizationId: Schema.String.annotate({
    description:
      "The Infrawrench organisation id (the temporary org itself, or the free personal CI workspace for a temporary user).",
  }),
  displayName: Schema.String,
  token: Schema.String.annotate({
    description:
      "Personal access token (`iwg_...`) with `repo:read` and `repo:write`. Shown once and revoked when claimed.",
  }),
  gitUsername: Schema.String.annotate({
    description: "HTTP Basic auth username to pair with `token` when pushing over HTTPS.",
  }),
  claimCode: Schema.String.annotate({
    description: "Human-readable claim code (`XXXX-XXXX`). Share with the user to claim.",
  }),
  claimUrl: Schema.String.annotate({
    description: "Direct link to the claim page with the code prefilled.",
  }),
  expiresAt: IsoDateTime,
  ciEnabled: Schema.Boolean,
  limits: TemporaryLimits,
  notice: Schema.String,
}).annotate({ identifier: "TemporaryAccountCreated" });
export type TemporaryAccountCreated = typeof TemporaryAccountCreated.Type;

export const TemporaryAccountStatus = Schema.Struct({
  id: Schema.String,
  kind: TemporaryAccountKind,
  namespace: Schema.String,
  claimed: Schema.Boolean,
  claimedAt: Schema.NullOr(IsoDateTime),
  expiresAt: IsoDateTime,
}).annotate({ identifier: "TemporaryAccountStatus" });
export type TemporaryAccountStatus = typeof TemporaryAccountStatus.Type;

export const TemporaryClaimLookupPayload = Schema.Struct({
  code: Schema.String.annotate({ description: "Claim code (`XXXX-XXXX`)." }),
}).annotate({ identifier: "TemporaryClaimLookupPayload" });
export type TemporaryClaimLookupPayload = typeof TemporaryClaimLookupPayload.Type;

export const TemporaryClaimRepoPreview = Schema.Struct({
  name: Schema.String,
  visibility: Visibility,
}).annotate({ identifier: "TemporaryClaimRepoPreview" });
export type TemporaryClaimRepoPreview = typeof TemporaryClaimRepoPreview.Type;

export const TemporaryClaimTargetKind = Schema.Literals(["new", "user", "org"]).annotate({
  identifier: "TemporaryClaimTargetKind",
});
export type TemporaryClaimTargetKind = typeof TemporaryClaimTargetKind.Type;

export const TemporaryClaimOrgTarget = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  namespace: Schema.String,
}).annotate({ identifier: "TemporaryClaimOrgTarget" });
export type TemporaryClaimOrgTarget = typeof TemporaryClaimOrgTarget.Type;

export const TemporaryClaimLookup = Schema.Struct({
  id: Schema.String,
  kind: TemporaryAccountKind,
  namespace: Schema.String,
  displayName: Schema.NullOr(Schema.String),
  expiresAt: IsoDateTime,
  repositoryCount: Schema.Int,
  repositories: Schema.Array(TemporaryClaimRepoPreview),
  claimerHasUsername: Schema.Boolean,
  claimerUsername: Schema.NullOr(Schema.String),
  claimerOrganizations: Schema.Array(TemporaryClaimOrgTarget),
}).annotate({ identifier: "TemporaryClaimLookup" });
export type TemporaryClaimLookup = typeof TemporaryClaimLookup.Type;

export const TemporaryClaimPayload = Schema.Struct({
  code: Schema.String.annotate({ description: "Claim code (`XXXX-XXXX`)." }),
  newSlug: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Optional replacement non-OG slug (7+ characters) to apply immediately when adopting the temporary org or user.",
    }),
  ),
  targetKind: Schema.optionalKey(
    TemporaryClaimTargetKind.annotate({
      description:
        "Where to place the claimed account: `new` (keep as a new org or adopt as personal user), `user` (merge repos into the claimer's existing personal account), or `org` (merge repos into an existing organisation).",
    }),
  ),
  targetOrganizationId: Schema.optionalKey(
    Schema.String.annotate({
      description: "Target Infrawrench organisation id when `targetKind` is `org`.",
    }),
  ),
}).annotate({ identifier: "TemporaryClaimPayload" });
export type TemporaryClaimPayload = typeof TemporaryClaimPayload.Type;

export const TemporaryClaimResult = Schema.Struct({
  kind: TemporaryAccountKind,
  namespace: Schema.String,
  organizationId: Schema.NullOr(Schema.String),
  merged: Schema.Boolean,
  mergedIntoExistingUser: Schema.Boolean,
  repositoriesMoved: Schema.Int,
  renamedRepositories: Schema.Array(
    Schema.Struct({
      from: Schema.String,
      to: Schema.String,
    }),
  ),
}).annotate({ identifier: "TemporaryClaimResult" });
export type TemporaryClaimResult = typeof TemporaryClaimResult.Type;
