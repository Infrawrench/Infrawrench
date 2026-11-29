/**
 * A repository's secret files (`/api/repos/:owner/:repo/secrets`). Who may
 * read them is decided by the forge's `secretAccess` in the handler, on top
 * of the repository level each endpoint names: a reader is an administrator
 * or a listed reader, and anyone else with `write` may add and replace a
 * secret file's contents without reading them. Every answer that carries
 * plaintext is recorded with the path and the commit.
 */
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import {
  AllowedWhenArchived,
  HandlerGate,
  RequiredAccess,
  RequiresUser,
  SuccessDescription,
} from "../http/annotations";
import { Authentication, RepositoryAccess } from "../http/auth";
import { BadRequest, Conflict, Forbidden, NotFound, UnprocessableEntity } from "../http/errors";
import { Ok, RepoParams } from "../schemas/common";
import { NamespaceSlug } from "../schemas/common";
import {
  SecretAccessAnswer,
  SecretCiLend,
  SecretCiLendRequest,
  SecretCiLendsAnswer,
  SecretCleanAnswer,
  SecretCleanRequest,
  SecretDiffAnswer,
  SecretKeyAnswer,
  SecretPurgeAnswer,
  SecretPurgeRequest,
  SecretReadersAnswer,
  SecretResolveAnswer,
  SecretResolveRequest,
  SecretSmudgeAnswer,
  SecretSmudgeRequest,
  SecretUploadAnswer,
  SecretUploadRequest,
} from "../schemas/secrets";

const READER = "A secret reader of the repository: an administrator or someone on its list.";

export class SecretsGroup extends HttpApiGroup.make("secrets")
  .add(
    HttpApiEndpoint.get("access", "/secrets/access", {
      params: RepoParams,
      success: SecretAccessAnswer,
    })
      .annotate(RequiredAccess, "read")
      .annotate(OpenApi.Summary, "What the caller may do with secret files")
      .annotate(SuccessDescription, "`read`, `write` or `none`"),
    HttpApiEndpoint.get("key", "/secrets/key", {
      params: RepoParams,
      success: SecretKeyAnswer,
      error: [Forbidden],
    })
      .annotate(RequiredAccess, "read")
      .annotate(RequiresUser, true)
      .annotate(HandlerGate, READER)
      .annotate(OpenApi.Summary, "The key a reader's CLI cleans with")
      .annotate(SuccessDescription, "The repository's HMAC key"),
    HttpApiEndpoint.post("clean", "/secrets/clean", {
      params: RepoParams,
      payload: SecretCleanRequest,
      success: SecretCleanAnswer,
      error: [BadRequest, Forbidden, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "write")
      .annotate(OpenApi.Summary, "Clean a secret file on the server")
      .annotate(
        OpenApi.Description,
        "Stores what the file holds and answers the pointer or skeleton to commit. For anyone who may write the repository, readers or not; a value that is already a token is kept, so a skeleton can be added to without reading it.",
      )
      .annotate(SuccessDescription, "The blob to commit"),
    HttpApiEndpoint.post("upload", "/secrets/objects", {
      params: RepoParams,
      payload: SecretUploadRequest,
      success: SecretUploadAnswer,
      error: [BadRequest, Forbidden],
    })
      .annotate(RequiredAccess, "write")
      .annotate(OpenApi.Summary, "Upload objects a client cleaned")
      .annotate(
        OpenApi.Description,
        "The pre-push hook's upload. Each id is computed again under the repository's key and refused when it does not match.",
      )
      .annotate(SuccessDescription, "What was stored and what was refused"),
    HttpApiEndpoint.post("resolve", "/secrets/resolve", {
      params: RepoParams,
      payload: SecretResolveRequest,
      success: SecretResolveAnswer,
      error: [BadRequest, Forbidden, NotFound, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "read")
      .annotate(OpenApi.Summary, "The plaintext of secret files at a commit")
      .annotate(
        OpenApi.Description,
        `${READER} What a checkout's filter asks for, also with an app agent session's branch token while the person who started the session is a reader. Recorded.`,
      )
      .annotate(SuccessDescription, "Each path's contents"),
    HttpApiEndpoint.post("smudge", "/secrets/smudge", {
      params: RepoParams,
      payload: SecretSmudgeRequest,
      success: SecretSmudgeAnswer,
      error: [BadRequest, Forbidden],
    })
      .annotate(RequiredAccess, "read")
      .annotate(OpenApi.Summary, "The plaintext for committed pointers and skeletons")
      .annotate(
        OpenApi.Description,
        `${READER} What a checkout's filter asks with the blobs it was given, so it needs no commit; also an app agent session's branch token while the person who started the session is a reader. Only this repository's ids answer. Recorded by path.`,
      )
      .annotate(SuccessDescription, "Each file's contents"),
    HttpApiEndpoint.get("diff", "/secrets/diff", {
      params: RepoParams,
      query: {
        base: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255)),
        head: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255)),
        path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
      },
      success: SecretDiffAnswer,
      error: [BadRequest, Forbidden, NotFound, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "read")
      .annotate(RequiresUser, true)
      .annotate(HandlerGate, READER)
      .annotate(OpenApi.Summary, "A secret file's plaintext diff")
      .annotate(OpenApi.Description, "Between the file at `base` and at `head`. Recorded.")
      .annotate(SuccessDescription, "The diff's hunks"),
    HttpApiEndpoint.get("readers", "/secrets/readers", {
      params: RepoParams,
      success: SecretReadersAnswer,
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(AllowedWhenArchived, true)
      .annotate(OpenApi.Summary, "Who may read the repository's secret files")
      .annotate(SuccessDescription, "The listed readers, and the administrators"),
    HttpApiEndpoint.put("addReader", "/secrets/readers/:username", {
      params: { ...RepoParams, username: NamespaceSlug },
      success: Ok,
      error: [Conflict, NotFound, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Let someone read the secret files")
      .annotate(
        OpenApi.Description,
        "422 when the person cannot read the repository itself; 409 when the list is full.",
      )
      .annotate(SuccessDescription, "Added"),
    HttpApiEndpoint.delete("removeReader", "/secrets/readers/:username", {
      params: { ...RepoParams, username: NamespaceSlug },
      success: Ok,
      error: [NotFound],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(AllowedWhenArchived, true)
      .annotate(OpenApi.Summary, "Stop someone reading the secret files")
      .annotate(
        OpenApi.Description,
        "From the next request, theirs and their agents'. What their checkout already has stays there: rotate the secret.",
      )
      .annotate(SuccessDescription, "Removed"),
    HttpApiEndpoint.get("ciLends", "/secrets/ci", {
      params: RepoParams,
      success: SecretCiLendsAnswer,
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(AllowedWhenArchived, true)
      .annotate(OpenApi.Summary, "Where secret files are lent to CI")
      .annotate(
        OpenApi.Description,
        "The branch patterns on which a trusted Infrawrench CI run may be lent the secret files its jobs name (`secret-files:`). None means off.",
      )
      .annotate(SuccessDescription, "The patterns"),
    HttpApiEndpoint.post("addCiLend", "/secrets/ci", {
      params: RepoParams,
      payload: SecretCiLendRequest,
      success: SecretCiLend,
      error: [Conflict, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Lend secret files to CI on a branch pattern")
      .annotate(
        OpenApi.Description,
        "A run from a fork is never lent them. 422 for a pattern that is not one; 409 when the repository has it already or has as many as it may.",
      )
      .annotate(SuccessDescription, "Added"),
    HttpApiEndpoint.delete("removeCiLend", "/secrets/ci/:id", {
      params: { ...RepoParams, id: Schema.String },
      success: Ok,
      error: [NotFound],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(AllowedWhenArchived, true)
      .annotate(OpenApi.Summary, "Stop lending secret files to CI on a branch pattern")
      .annotate(
        OpenApi.Description,
        "From the next run. A run already sent has its files: rotate the secret.",
      )
      .annotate(SuccessDescription, "Removed"),
    HttpApiEndpoint.post("purge", "/secrets/purge", {
      params: RepoParams,
      payload: SecretPurgeRequest,
      success: SecretPurgeAnswer,
      error: [BadRequest, NotFound, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(AllowedWhenArchived, true)
      .annotate(OpenApi.Summary, "Purge a version of a secret file")
      .annotate(
        OpenApi.Description,
        "Forgets everything the file at that commit names, for good, values it shares with other versions included. The commits stay; checking them out leaves the pointer or tokens. Recorded.",
      )
      .annotate(SuccessDescription, "How many objects were purged"),
  )
  .prefix("/api/repos/:owner/:repo")
  .middleware(RepositoryAccess)
  .middleware(Authentication)
  .annotate(OpenApi.Title, "Secret files") {}
