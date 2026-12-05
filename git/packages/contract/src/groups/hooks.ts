/**
 * A repository's push hooks (`/api/repos/:owner/:repo/hooks`): one document
 * of rules and tools. Anyone who can read the repository may see what a push
 * to it runs; an administrator changes it.
 */
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { RequiredAccess, RequiresUser, SuccessDescription } from "../http/annotations";
import { Authentication, RepositoryAccess } from "../http/auth";
import { BadRequest, Forbidden, UnprocessableEntity } from "../http/errors";
import { RepoParams } from "../schemas/common";
import { HookSettings, HookSettingsUpdate } from "../schemas/hooks";

export class HooksGroup extends HttpApiGroup.make("hooks")
  .add(
    HttpApiEndpoint.get("get", "/hooks", { params: RepoParams, success: HookSettings })
      .annotate(RequiredAccess, "read")
      .annotate(OpenApi.Summary, "A repository's push hooks")
      .annotate(
        OpenApi.Description,
        "Every built-in check, with whether this server can run it, and the repository's rules and tools.",
      )
      .annotate(SuccessDescription, "The hooks"),
    HttpApiEndpoint.put("update", "/hooks", {
      params: RepoParams,
      payload: HookSettingsUpdate,
      success: HookSettings,
      error: [BadRequest, Forbidden, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Replace a repository's push hooks")
      .annotate(
        OpenApi.Description,
        "The rules and tools as a whole. A tool from an address is fetched here and checked against its digest, so a push never fetches anything. 422 for a rule that uses nothing this repository has, a pattern that is not one, a builtin that is not published or not WASI, or a module that does not match its digest.",
      )
      .annotate(SuccessDescription, "The hooks"),
  )
  .prefix("/api/repos/:owner/:repo")
  .middleware(RepositoryAccess)
  .middleware(Authentication)
  .annotate(OpenApi.Title, "Push hooks") {}
