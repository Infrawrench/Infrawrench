/**
 * Ombud one-click hosting endpoints (`/api/repos/:owner/:repo/hosting/*`).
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
  HostingAnalysisResult,
  HostingCustomDomainView,
  HostingDatabaseCreateInput,
  HostingDatabaseView,
  HostingDeployInput,
  HostingDeploymentView,
  HostingDomainCreateInput,
  HostingEjectAccount,
  HostingEjectPlanView,
  HostingEjectResult,
  HostingEjectSelection,
  HostingEnableInput,
  HostingEnvVarSetInput,
  HostingEnvVarView,
  HostingOverview,
  HostingProjectView,
  HostingSqlQueryInput,
  HostingSqlQueryResult,
  HostingSqlSchema,
  HostingUpdateInput,
} from "../schemas/hosting";

const DeploymentParams = { ...RepoParams, deploymentId: Schema.String } as const;
const DatabaseParams = { ...RepoParams, databaseId: Schema.String } as const;
const DomainParams = { ...RepoParams, domainId: Schema.String } as const;
const EnvVarParams = { ...RepoParams, envVarId: Schema.String } as const;

export class HostingGroup extends HttpApiGroup.make("hosting")
  .add(
    HttpApiEndpoint.get("overview", "/hosting", {
      params: RepoParams,
      success: HostingOverview,
    })
      .annotate(RequiredAccess, "read")
      .annotate(OpenApi.Summary, "Repository hosting overview")
      .annotate(
        SuccessDescription,
        "Hosting project, previews, deployments, domains, databases, and container images",
      ),

    HttpApiEndpoint.post("analyze", "/hosting/analyze", {
      params: RepoParams,
      payload: Schema.Struct({
        useAi: Schema.optionalKey(Schema.Boolean),
        branch: Schema.optionalKey(Schema.String),
      }),
      success: HostingAnalysisResult,
      error: [BadRequest, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "write")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Analyze repository and generate .infrawrench/deploy.yml"),

    HttpApiEndpoint.post("enable", "/hosting/enable", {
      params: RepoParams,
      payload: HostingEnableInput,
      success: HostingOverview,
      error: [BadRequest, Conflict, Forbidden, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Enable one-click hosting for a repository"),

    HttpApiEndpoint.patch("update", "/hosting", {
      params: RepoParams,
      payload: HostingUpdateInput,
      success: HostingProjectView,
      error: [BadRequest, Forbidden, NotFound, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Update repository hosting settings and limits"),

    HttpApiEndpoint.post("deploy", "/hosting/deploy", {
      params: RepoParams,
      payload: HostingDeployInput,
      success: HostingDeploymentView,
      error: [BadRequest, Conflict, Forbidden, NotFound, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "write")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Trigger a production or branch preview deployment"),

    HttpApiEndpoint.post("approveDeployment", "/hosting/deployments/:deploymentId/approve", {
      params: DeploymentParams,
      success: HostingDeploymentView,
      error: [Conflict, Forbidden, NotFound],
    })
      .annotate(RequiredAccess, "write")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Approve an external branch preview deployment for its commit"),

    HttpApiEndpoint.post("promoteDeployment", "/hosting/deployments/:deploymentId/promote", {
      params: DeploymentParams,
      success: HostingDeploymentView,
      error: [Conflict, Forbidden, NotFound],
    })
      .annotate(RequiredAccess, "write")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Promote or roll back to a retained deployment version"),

    HttpApiEndpoint.post("addDatabase", "/hosting/databases", {
      params: RepoParams,
      payload: HostingDatabaseCreateInput,
      success: HostingDatabaseView,
      error: [BadRequest, Conflict, Forbidden, NotFound, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(
        OpenApi.Summary,
        "Provision a Neon database or connect an external database via Hyperdrive",
      ),

    HttpApiEndpoint.delete("deleteDatabase", "/hosting/databases/:databaseId", {
      params: DatabaseParams,
      success: Ok,
      error: [Forbidden, NotFound],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Remove a Hyperdrive database connection"),

    HttpApiEndpoint.get("sqlSchema", "/hosting/sql/schema", {
      params: RepoParams,
      query: {
        branchName: Schema.optionalKey(Schema.String),
        databaseId: Schema.optionalKey(Schema.String),
      },
      success: HostingSqlSchema,
      error: [BadRequest, Conflict, Forbidden, NotFound, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(AllowedWhenArchived, true)
      .annotate(
        OpenApi.Summary,
        "Introspect tables and columns on a managed (non-ejected) Neon database",
      ),

    HttpApiEndpoint.post("sqlQuery", "/hosting/sql/query", {
      params: RepoParams,
      payload: HostingSqlQueryInput,
      success: HostingSqlQueryResult,
      error: [BadRequest, Conflict, Forbidden, NotFound, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Run a SQL query against a managed (non-ejected) Neon database"),

    HttpApiEndpoint.post("addDomain", "/hosting/domains", {
      params: RepoParams,
      payload: HostingDomainCreateInput,
      success: HostingCustomDomainView,
      error: [BadRequest, Conflict, Forbidden, NotFound, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Attach a custom domain via Cloudflare for SaaS"),

    HttpApiEndpoint.post("verifyDomain", "/hosting/domains/:domainId/verify", {
      params: DomainParams,
      success: HostingCustomDomainView,
      error: [Forbidden, NotFound, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Refresh custom domain SSL and DNS verification status"),

    HttpApiEndpoint.delete("deleteDomain", "/hosting/domains/:domainId", {
      params: DomainParams,
      success: Ok,
      error: [Forbidden, NotFound],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Detach a custom domain"),

    HttpApiEndpoint.post("setEnvVar", "/hosting/env", {
      params: RepoParams,
      payload: HostingEnvVarSetInput,
      success: HostingEnvVarView,
      error: [BadRequest, Forbidden, NotFound, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Set an encrypted hosting environment variable"),

    HttpApiEndpoint.delete("deleteEnvVar", "/hosting/env/:envVarId", {
      params: EnvVarParams,
      success: Ok,
      error: [Forbidden, NotFound],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Delete a hosting environment variable"),

    HttpApiEndpoint.get("ejectAccounts", "/hosting/eject/accounts", {
      params: RepoParams,
      success: Schema.Struct({ accounts: Schema.Array(HostingEjectAccount) }),
      error: [Forbidden, NotFound],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(AllowedWhenArchived, true)
      .annotate(
        OpenApi.Summary,
        "List connected Infrawrench accounts eligible for hosting ejection",
      ),

    HttpApiEndpoint.post("ejectPlan", "/hosting/eject/plan", {
      params: RepoParams,
      payload: HostingEjectSelection,
      success: HostingEjectPlanView,
      error: [BadRequest, Forbidden, NotFound, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Preview an ejection plan to connected Infrawrench accounts"),

    HttpApiEndpoint.post("eject", "/hosting/eject", {
      params: RepoParams,
      payload: HostingEjectSelection,
      success: HostingEjectResult,
      error: [BadRequest, Conflict, Forbidden, NotFound, UnprocessableEntity],
    })
      .annotate(RequiredAccess, "admin")
      .annotate(RequiresUser, true)
      .annotate(
        OpenApi.Summary,
        "Eject compute and database resources to connected Infrawrench accounts (container registry stays managed)",
      ),
  )
  .prefix("/api/repos/:owner/:repo")
  .middleware(RepositoryAccess)
  .middleware(Authentication)
  .annotate(OpenApi.Title, "Hosting") {}
