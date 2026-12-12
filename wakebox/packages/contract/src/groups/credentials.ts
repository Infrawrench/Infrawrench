import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { WakeboxAuth } from "../http/auth";
import { BadRequest, Conflict, NotFound } from "../http/errors";
import {
  ApiKeySchema,
  CreateApiKeyPayloadSchema,
  CreateOrgSecretPayloadSchema,
  CreateProviderKeyPayloadSchema,
  OrgSecretSchema,
  ProviderKeySchema,
} from "../schemas/billing";
import { OkResponse } from "../schemas/common";

export class CredentialsGroup extends HttpApiGroup.make("credentials")
  .add(
    HttpApiEndpoint.get("listProviderKeys", "/provider-keys", {
      success: Schema.Struct({ providerKeys: Schema.Array(ProviderKeySchema) }),
    }).annotate(OpenApi.Summary, "List BYOK LLM provider keys"),
    HttpApiEndpoint.post("createProviderKey", "/provider-keys", {
      payload: CreateProviderKeyPayloadSchema,
      success: ProviderKeySchema,
      error: [BadRequest, Conflict],
    }).annotate(OpenApi.Summary, "Store an encrypted BYOK provider API key"),
    HttpApiEndpoint.delete("deleteProviderKey", "/provider-keys/:id", {
      params: { id: Schema.String },
      success: OkResponse,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Delete a BYOK provider API key"),
    HttpApiEndpoint.get("listOrgSecrets", "/secrets", {
      success: Schema.Struct({ secrets: Schema.Array(OrgSecretSchema) }),
    }).annotate(OpenApi.Summary, "List write-only shared organization secrets"),
    HttpApiEndpoint.post("createOrgSecret", "/secrets", {
      payload: CreateOrgSecretPayloadSchema,
      success: OrgSecretSchema,
      error: [BadRequest, Conflict],
    }).annotate(OpenApi.Summary, "Create or rotate a shared organization secret"),
    HttpApiEndpoint.delete("deleteOrgSecret", "/secrets/:id", {
      params: { id: Schema.String },
      success: OkResponse,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Delete a shared organization secret"),
    HttpApiEndpoint.get("listApiKeys", "/api-keys", {
      success: Schema.Struct({ apiKeys: Schema.Array(ApiKeySchema) }),
    }).annotate(OpenApi.Summary, "List Wakebox programmatic API keys"),
    HttpApiEndpoint.post("createApiKey", "/api-keys", {
      payload: CreateApiKeyPayloadSchema,
      success: Schema.Struct({ apiKey: ApiKeySchema, token: Schema.String }),
      error: [BadRequest],
    }).annotate(OpenApi.Summary, "Create an org-scoped wbk_... API key (token shown once)"),
    HttpApiEndpoint.delete("deleteApiKey", "/api-keys/:id", {
      params: { id: Schema.String },
      success: OkResponse,
      error: [NotFound],
    }).annotate(OpenApi.Summary, "Revoke a Wakebox API key"),
  )
  .prefix("/v1")
  .middleware(WakeboxAuth)
  .annotate(OpenApi.Title, "Provider Keys & Secrets") {}
