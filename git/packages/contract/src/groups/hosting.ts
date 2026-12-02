/**
 * `/api/repos/:owner/:repo/branches/:branch/hosting`: the Infrawrench Hosting
 * environment a branch deploys to, read from the app's tables. Read-only:
 * deploys start on push, merging into the production branch promotes, and
 * rollback lives in the app.
 */
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { RequiredAccess, SuccessDescription } from "../http/annotations";
import { Authentication, RepositoryAccess } from "../http/auth";
import { BranchParams } from "../schemas/common";
import { BranchDeployments } from "../schemas/hosting";

export class HostingGroup extends HttpApiGroup.make("hosting")
  .add(
    HttpApiEndpoint.get("branchDeployments", "/branches/:branch/hosting", {
      params: BranchParams,
      success: BranchDeployments,
    })
      .annotate(RequiredAccess, "read")
      .annotate(OpenApi.Summary, "Where a branch is deployed")
      .annotate(
        OpenApi.Description,
        "The hosting environments of the branch in the key (a preview, or production for the production branch) among the projects of the organisation that owns the repository, each with its URL and newest release. A fork's branch, a repository in a personal namespace and a branch nothing deploys answer an empty list. `planLines` is null for a caller without `write`.",
      )
      .annotate(SuccessDescription, "The branch's environments"),
  )
  .prefix("/api/repos/:owner/:repo")
  .middleware(RepositoryAccess)
  .middleware(Authentication)
  .annotate(OpenApi.Title, "Hosting") {}
