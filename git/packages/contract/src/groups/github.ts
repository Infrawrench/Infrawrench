/**
 * GitHub sync. `GithubAccountGroup` is the viewer's own connection to
 * GitHub through the forge's GitHub App (`connect` answers where to send the
 * browser; GitHub sends it back to `AUTH_PATHS.githubCallback`, a redirect,
 * not an endpoint). `GithubLinkGroup` is a repository's link to one on
 * GitHub: `admin`, and a signed-in person only, since making one acts on
 * GitHub with the person's own authorization. Session only, like the rest
 * of a person's credentials.
 */
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import {
  AllowedWhenArchived,
  RequiredAccess,
  RequiresUser,
  SuccessDescription,
} from "../http/annotations";
import { Authentication, RepositoryAccess } from "../http/auth";
import { BadRequest, Conflict, Forbidden, NotFound, UnprocessableEntity } from "../http/errors";
import { Ok, RepoParams } from "../schemas/common";
import {
  GithubBulkLinkRequest,
  GithubBulkLinkResult,
  GithubConnection,
  GithubLink,
  GithubLinkCreate,
  GithubLinkState,
  GithubLinkUpdate,
  GithubRepositoryChoice,
} from "../schemas/github";

export class GithubAccountGroup extends HttpApiGroup.make("githubAccount")
  .add(
    HttpApiEndpoint.get("get", "/github", { success: GithubConnection })
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "The viewer's GitHub connection")
      .annotate(SuccessDescription, "Whether the site can connect, and the account connected"),
    HttpApiEndpoint.post("connect", "/github/connect", {
      payload: Schema.Struct({
        returnTo: Schema.optionalKey(
          Schema.String.check(Schema.isMaxLength(512)).annotate({
            description: "A path on this site to come back to. Anything else is ignored.",
          }),
        ),
      }),
      success: Schema.Struct({
        authorizeUrl: Schema.String.annotate({
          description: "Where to send the browser to authorize the forge's GitHub App.",
        }),
      }),
      error: UnprocessableEntity,
    })
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Start connecting a GitHub account")
      .annotate(
        OpenApi.Description,
        "422 when this site has no GitHub App. Connecting again replaces the account connected.",
      )
      .annotate(SuccessDescription, "The address to open"),
    HttpApiEndpoint.delete("disconnect", "/github", { success: Ok })
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Disconnect the viewer's GitHub account")
      .annotate(
        OpenApi.Description,
        "Its tokens are deleted. Links made with it keep working: they act through the app.",
      )
      .annotate(SuccessDescription, "Disconnected"),
    HttpApiEndpoint.get("repositories", "/github/repositories", {
      success: Schema.Struct({ repositories: Schema.Array(GithubRepositoryChoice) }),
      error: UnprocessableEntity,
    })
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "GitHub repositories the viewer can link")
      .annotate(
        OpenApi.Description,
        "Those the forge's GitHub App is installed on that the viewer's GitHub account reaches. 422 when no account is connected, or GitHub refuses its token.",
      )
      .annotate(SuccessDescription, "Repositories, by installation"),
    HttpApiEndpoint.post("bulkLink", "/github/bulk-link", {
      payload: GithubBulkLinkRequest,
      success: GithubBulkLinkResult,
      error: [BadRequest, UnprocessableEntity],
    })
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Enable two-way GitHub sync for multiple repositories at once")
      .annotate(
        OpenApi.Description,
        "Links up to 200 repositories in one Ombud namespace to matching GitHub repositories in a single step, enforcing Ombud admin and GitHub admin on every pair. Queues an initial sync for each newly linked repository.",
      )
      .annotate(SuccessDescription, "Per-repository link results"),
  )
  .prefix("/api/user")
  .middleware(Authentication)
  .annotate(OpenApi.Title, "GitHub account") {}

export class GithubLinkGroup extends HttpApiGroup.make("githubLink")
  .add(
    HttpApiEndpoint.get("get", "/github", {
      params: RepoParams,
      success: GithubLinkState,
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(AllowedWhenArchived, true)
      .annotate(OpenApi.Summary, "A repository's link to GitHub")
      .annotate(SuccessDescription, "The link and its last run, or null"),
    HttpApiEndpoint.put("create", "/github", {
      params: RepoParams,
      payload: GithubLinkCreate,
      success: GithubLink,
      error: [BadRequest, Conflict, Forbidden, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Link a repository to one on GitHub")
      .annotate(
        OpenApi.Description,
        "The first run starts at once. The viewer's connected GitHub account must administer the GitHub repository and reach it through the installation named. 422 when it does not, or no account is connected; 409 when either repository is linked already.",
      )
      .annotate(SuccessDescription, "The link"),
    HttpApiEndpoint.patch("update", "/github", {
      params: RepoParams,
      payload: GithubLinkUpdate,
      success: GithubLink,
      error: [BadRequest, Forbidden, NotFound, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Change what a link keeps in step")
      .annotate(OpenApi.Description, "A change asks for a run.")
      .annotate(SuccessDescription, "The link"),
    HttpApiEndpoint.delete("delete", "/github", {
      params: RepoParams,
      success: Ok,
      error: [Forbidden, NotFound],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(AllowedWhenArchived, true)
      .annotate(OpenApi.Summary, "Unlink a repository from GitHub")
      .annotate(
        OpenApi.Description,
        "Both sides keep what they have. Which thread is which on the other side is forgotten.",
      )
      .annotate(SuccessDescription, "Unlinked"),
    HttpApiEndpoint.post("sync", "/github/sync", {
      params: RepoParams,
      success: GithubLink,
      error: [Forbidden, NotFound],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(AllowedWhenArchived, true)
      .annotate(OpenApi.Summary, "Run a repository's GitHub sync now")
      .annotate(SuccessDescription, "The link, owed a run"),
  )
  .prefix("/api/repos/:owner/:repo")
  .middleware(RepositoryAccess)
  .middleware(Authentication)
  .annotate(OpenApi.Title, "GitHub link") {}
