import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { WakeboxAuth } from "../http/auth";
import { BadRequest, Conflict, Forbidden, NotFound } from "../http/errors";
import { OkResponse } from "../schemas/common";
import {
  BindMachineRepoPayloadSchema,
  BrandingProfileSchema,
  ConnectSessionSchema,
  CreateConnectSessionPayloadSchema,
  GitConnectionSchema,
  GitRemoteRepoSchema,
  MachineRepoBindingSchema,
  UpsertBrandingProfilePayloadSchema,
} from "../schemas/connect";

export class ConnectGroup extends HttpApiGroup.make("connect")
  .add(
    // Branding profiles
    HttpApiEndpoint.get("listBrandingProfiles", "/branding-profiles", {
      success: Schema.Struct({ profiles: Schema.Array(BrandingProfileSchema) }),
    }).annotate(OpenApi.Summary, "List white-label branding profiles"),
    HttpApiEndpoint.post("createBrandingProfile", "/branding-profiles", {
      payload: UpsertBrandingProfilePayloadSchema,
      success: BrandingProfileSchema,
      error: [BadRequest, Conflict],
    }).annotate(OpenApi.Summary, "Create a white-label Git Connect branding profile"),
    HttpApiEndpoint.get("getBrandingProfile", "/branding-profiles/:id", {
      params: { id: Schema.String },
      success: BrandingProfileSchema,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Get a branding profile"),
    HttpApiEndpoint.patch("updateBrandingProfile", "/branding-profiles/:id", {
      params: { id: Schema.String },
      payload: UpsertBrandingProfilePayloadSchema,
      success: BrandingProfileSchema,
      error: [BadRequest, Conflict, NotFound],
    }).annotate(OpenApi.Summary, "Update branding, custom domain, or BYO OAuth credentials"),
    HttpApiEndpoint.delete("deleteBrandingProfile", "/branding-profiles/:id", {
      params: { id: Schema.String },
      success: OkResponse,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Delete a branding profile"),

    // Connect sessions
    HttpApiEndpoint.post("createConnectSession", "/connect-sessions", {
      payload: CreateConnectSessionPayloadSchema,
      success: ConnectSessionSchema,
      error: [BadRequest, NotFound],
    }).annotate(OpenApi.Summary, "Create a hosted or popup White-Label Git Connect session"),
    HttpApiEndpoint.get("getConnectSession", "/connect-sessions/:id", {
      params: { id: Schema.String },
      success: ConnectSessionSchema,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Check status of a Git Connect session"),

    // Git connections
    HttpApiEndpoint.get("listGitConnections", "/git-connections", {
      success: Schema.Struct({ connections: Schema.Array(GitConnectionSchema) }),
    }).annotate(OpenApi.Summary, "List end-user GitHub and Ombud connections"),
    HttpApiEndpoint.delete("revokeGitConnection", "/git-connections/:id", {
      params: { id: Schema.String },
      success: OkResponse,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Revoke a Git connection and immediately block proxy access"),
    HttpApiEndpoint.get("listConnectionRepos", "/git-connections/:id/repos", {
      params: { id: Schema.String },
      success: Schema.Struct({ repos: Schema.Array(GitRemoteRepoSchema) }),
      error: [NotFound, Forbidden],
    }).annotate(OpenApi.Summary, "List repositories accessible to an end-user Git connection"),

    // Machine repo bindings
    HttpApiEndpoint.get("listMachineRepos", "/machines/:id/repos", {
      params: { id: Schema.String },
      success: Schema.Struct({ repos: Schema.Array(MachineRepoBindingSchema) }),
      error: [NotFound],
    }).annotate(OpenApi.Summary, "List repositories bound to a machine"),
    HttpApiEndpoint.post("bindMachineRepo", "/machines/:id/repos", {
      params: { id: Schema.String },
      payload: BindMachineRepoPayloadSchema,
      success: MachineRepoBindingSchema,
      error: [BadRequest, NotFound],
    }).annotate(OpenApi.Summary, "Bind a single GitHub or Ombud repository to a machine"),
    HttpApiEndpoint.delete("unbindMachineRepo", "/machines/:id/repos/:bindingId", {
      params: { id: Schema.String, bindingId: Schema.String },
      success: OkResponse,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Unbind a repository and block its Git proxy route"),
    HttpApiEndpoint.post("syncMachineRepo", "/machines/:id/repos/:bindingId/sync", {
      params: { id: Schema.String, bindingId: Schema.String },
      success: OkResponse,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Trigger a git fetch/clone sync inside the machine container"),
  )
  .prefix("/v1")
  .middleware(WakeboxAuth)
  .annotate(OpenApi.Title, "White-Label Git Connect & Repositories") {}
