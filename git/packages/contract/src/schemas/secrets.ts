/**
 * Secret files (`filter=iwsecret`): what the API says about them, and the
 * routes that move their contents. The formats themselves are client-core's
 * (`git-secret-files.ts`); bytes travel here as base64.
 */
import { Schema } from "effect";
import { IsoDateTime } from "./common";
import { DiffHunk } from "./git";
import { SecretMode } from "./secret-info";
import { UserRef } from "./people";

export const SECRET_API_LIMITS = {
  /** A file's contents, base64: the formats' 1 MiB. */
  maxContentBase64: Math.ceil((1024 * 1024) / 3) * 4,
  /** Objects one upload carries: a structured file's 10 000 values and one more. */
  maxObjects: 10_001,
  /** Paths one resolve asks for. */
  maxPaths: 100,
  maxPathLength: 4096,
} as const;

const Base64 = Schema.String.check(
  Schema.isMaxLength(SECRET_API_LIMITS.maxContentBase64),
  Schema.isPattern(/^[A-Za-z0-9+/]*={0,2}$/),
).annotate({ description: "Bytes, base64." });

const SecretPath = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(SECRET_API_LIMITS.maxPathLength),
).annotate({ description: "A path in the repository, from its root." });

export const SecretAccessLevel = Schema.Literals(["none", "write", "read"]).annotate({
  identifier: "SecretAccessLevel",
  description:
    "`read`: may read the repository's secret files (an administrator or a listed reader). `write`: may add and replace them without reading them. `none`: neither.",
});
export type SecretAccessLevel = typeof SecretAccessLevel.Type;

export const SecretKeyAnswer = Schema.Struct({
  key: Schema.String.annotate({
    description:
      "The repository's HMAC-SHA256 key, base64 (32 bytes), for a reader's CLI to clean files locally. Never rotated.",
  }),
});

export const SecretAccessAnswer = Schema.Struct({ access: SecretAccessLevel });

export const SecretCleanRequest = Schema.Struct({
  path: SecretPath,
  content: Base64,
  whole: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "`iwsecret=whole` in `.gitattributes`: store the file whole whatever its type.",
    }),
  ),
});

export const SecretCleanAnswer = Schema.Struct({
  mode: SecretMode,
  blob: Base64.annotate({ description: "The pointer or skeleton to commit, base64." }),
});

export const SecretObjectUpload = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  kind: Schema.Literals(["file", "value"]),
  content: Base64,
  pointer: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(SECRET_API_LIMITS.maxPathLength)).annotate({
      description: "A value's JSON pointer in its file: part of its id.",
    }),
  ),
});

export const SecretUploadRequest = Schema.Struct({
  objects: Schema.Array(SecretObjectUpload).check(Schema.isMaxLength(SECRET_API_LIMITS.maxObjects)),
});

export const SecretRefusalReason = Schema.Literals([
  "invalid",
  "id_mismatch",
  "too_large",
  "purged",
]);

export const SecretUploadAnswer = Schema.Struct({
  stored: Schema.Array(Schema.String).annotate({ description: "Ids held now." }),
  refused: Schema.Array(Schema.Struct({ id: Schema.String, reason: SecretRefusalReason })).annotate(
    {
      description:
        "Ids not stored: `id_mismatch` when the id is not this repository's HMAC of the content, `purged` when an administrator purged it.",
    },
  ),
});

const CommitRef = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255)).annotate({
  description: "A commit id, a branch or a tag.",
});

export const SecretResolveRequest = Schema.Struct({
  commit: CommitRef,
  paths: Schema.Array(SecretPath).check(Schema.isMaxLength(SECRET_API_LIMITS.maxPaths)),
});

export const ResolvedSecretFile = Schema.Struct({
  path: Schema.String,
  mode: Schema.NullOr(SecretMode).annotate({
    description: "Null when the file there is not a pointer or a skeleton, or there is none.",
  }),
  content: Schema.NullOr(Base64).annotate({
    description:
      "The file as a reader's checkout has it, base64. Values the store does not hold stay tokens; null when nothing of the file can be read.",
  }),
  purged: Schema.Boolean,
  missing: Schema.Boolean.annotate({
    description: "Something the file names is not in this repository's store.",
  }),
}).annotate({ identifier: "ResolvedSecretFile" });

export const SecretResolveAnswer = Schema.Struct({
  commitOid: Schema.String,
  files: Schema.Array(ResolvedSecretFile),
});

export const SecretSmudgeRequest = Schema.Struct({
  files: Schema.Array(
    Schema.Struct({
      path: SecretPath,
      blob: Base64.annotate({ description: "The committed pointer or skeleton, base64." }),
    }),
  ).check(Schema.isMaxLength(SECRET_API_LIMITS.maxPaths)),
});

export const SecretSmudgeAnswer = Schema.Struct({ files: Schema.Array(ResolvedSecretFile) });

export const SecretDiffAnswer = Schema.Struct({
  path: Schema.String,
  baseOid: Schema.String,
  headOid: Schema.String,
  hunks: Schema.Array(DiffHunk),
  truncated: Schema.Boolean,
}).annotate({ identifier: "SecretDiff" });

export const SecretReader = Schema.Struct({
  user: UserRef,
  addedBy: Schema.NullOr(UserRef),
  addedAt: IsoDateTime,
}).annotate({ identifier: "SecretReader" });
export type SecretReader = typeof SecretReader.Type;

export const SecretReadersAnswer = Schema.Struct({
  readers: Schema.Array(SecretReader),
  administrators: Schema.Array(UserRef).annotate({
    description: "The repository's administrators, who can always read its secret files.",
  }),
});

export const SecretPurgeRequest = Schema.Struct({ commit: CommitRef, path: SecretPath });
export const SecretPurgeAnswer = Schema.Struct({
  purged: Schema.Finite.annotate({ description: "Objects purged." }),
});

/**
 * "Lend secret files to CI": a branch pattern on which a trusted CI run (never
 * a fork's) may be lent the secret files its jobs name in `secret-files:`, and
 * a Terraform run its root's secret `*.tfvars`. None means off.
 */
export const SecretCiLend = Schema.Struct({
  id: Schema.String,
  pattern: Schema.String.annotate({
    description: "A branch name or glob: `*` within a path segment, `**` across them.",
  }),
  addedBy: Schema.NullOr(UserRef),
  addedAt: IsoDateTime,
}).annotate({ identifier: "SecretCiLend" });
export type SecretCiLend = typeof SecretCiLend.Type;

export const SecretCiLendsAnswer = Schema.Struct({
  lends: Schema.Array(SecretCiLend),
  limit: Schema.Finite.annotate({ description: "The most patterns a repository may list." }),
});

export const SecretCiLendRequest = Schema.Struct({
  pattern: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)).annotate({
    description: "A branch name or glob, such as `main` or `release/*`.",
  }),
});
