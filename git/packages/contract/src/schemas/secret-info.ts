/**
 * What a listed file, a diff's file or a blob says about a secret file: in
 * a module of its own so the Git shapes (`git.ts`) can name it without the
 * secret routes' schemas, which name theirs.
 */
import { Schema } from "effect";

export const SecretMode = Schema.Literals(["file", "structured"]).annotate({
  identifier: "SecretMode",
  description:
    "`file`: the committed blob is a pointer and the whole file is secret. `structured`: a YAML or JSON skeleton whose keys and comments are visible and whose values are tokens.",
});
export type SecretMode = typeof SecretMode.Type;

/**
 * What a listed file, a diff's file or a blob says about a secret file. Null
 * on an entry that is not one. Never carries plaintext.
 */
export const SecretFileInfo = Schema.Struct({
  mode: SecretMode,
  readable: Schema.Boolean.annotate({
    description: "The caller may reveal it (`/secrets/resolve`, `/secrets/diff`).",
  }),
  purged: Schema.Boolean.annotate({
    description: "An administrator purged this version: nobody can read it any more.",
  }),
}).annotate({ identifier: "SecretFileInfo" });
export type SecretFileInfo = typeof SecretFileInfo.Type;

/** A secret file at a branch's head, as an agent working on it is told. */
export const AgentSecretFile = Schema.Struct({
  path: Schema.String,
  mode: SecretMode,
  readable: Schema.Boolean.annotate({
    description:
      "Whether the caller (for an agent, the person it works for) can read it. An unreadable one stays a pointer in the checkout.",
  }),
}).annotate({ identifier: "AgentSecretFile" });
export type AgentSecretFile = typeof AgentSecretFile.Type;
