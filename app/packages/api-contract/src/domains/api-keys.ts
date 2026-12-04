/**
 * API keys, the endpoint definitions. Two groups, kept apart on purpose:
 *
 * - `apiKeys` (`/api/org/:orgId/api-keys`) is on the org tree and manages the
 *   org's keys. Keys may never manage keys: `API_KEY_DENY_RULES` closes this
 *   prefix to an `iwk_` caller in the auth chain, before any endpoint here
 *   runs.
 * - `apiKeyRevocation` (`/api/api-keys/revoke`) has **no** auth middleware:
 *   the key in the body is the whole authorization, and all it can do is
 *   revoke that one key. Whoever finds a key can kill it without an account
 *   or knowing whose it is.
 */
import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { minLength } from "../schemas";
import { RequiredPermission, Security, SuccessDescription } from "../http/annotations";
import { withApiDefaults } from "../http/api-defaults";
import { BadRequest, NotFound } from "../http/errors";
import { OrgAuth } from "../http/middleware-tags";
import { IsoDateTime, Ok, OrgIdParams, OrgParams, Uuid } from "../http/schemas/common";
import { Permission } from "../http/schemas/permissions";

/**
 * API key scopes are the permission strings role-based authorization uses:
 * exact entries of the `Permission` enum, or wildcards (`resources:*:read`, `*`).
 */
const Scope = Permission;

export const ApiKey = Schema.Struct({
  id: Uuid,
  name: Schema.String,
  prefix: Schema.String,
  scopes: Schema.Array(Scope),
  lastUsedAt: Schema.NullOr(IsoDateTime),
  expiresAt: Schema.NullOr(IsoDateTime),
  revokedAt: Schema.NullOr(IsoDateTime),
  legacyHashSunsetAt: Schema.NullOr(IsoDateTime).annotate({
    description:
      "Cutover date past which a key still on the legacy SHA-256 hash will be refused. Null once rehashed to HMAC.",
  }),
  needsRotation: Schema.Boolean.annotate({
    description:
      "True when this key is still hashed with the legacy SHA-256 scheme and should be rotated before `legacyHashSunsetAt`.",
  }),
  createdAt: IsoDateTime,
}).annotate({ identifier: "ApiKey" });

/** Documented; the handler reads the body raw, as it always has. */
const CreateApiKeyRequest = Schema.Struct({
  name: Schema.String.check(minLength(1)),
  scopes: Schema.Array(Scope),
  expiresAt: Schema.optionalKey(IsoDateTime),
}).annotate({ identifier: "CreateApiKeyRequest" });

export const CreatedApiKey = Schema.Struct({
  id: Uuid,
  key: Schema.String.annotate({
    description: "Plaintext key. Returned once. Format: `iwk_<base64url>`.",
  }),
}).annotate({ identifier: "CreatedApiKey" });

export class ApiKeysGroup extends HttpApiGroup.make("apiKeys")
  .add(
    HttpApiEndpoint.get("list", "/", {
      params: OrgParams,
      success: Schema.Array(ApiKey),
    })
      .annotate(RequiredPermission, "apikeys:read")
      .annotate(OpenApi.Summary, "List API keys (no plaintext)")
      .annotate(SuccessDescription, "Keys"),
    HttpApiEndpoint.post("create", "/", {
      params: OrgParams,
      payload: CreateApiKeyRequest,
      success: CreatedApiKey,
      error: BadRequest,
    })
      .annotate(RequiredPermission, "apikeys:write")
      .annotate(OpenApi.Summary, "Create an API key (plaintext returned once)")
      .annotate(SuccessDescription, "Created"),
    HttpApiEndpoint.post("revoke", "/:id/revoke", {
      params: OrgIdParams,
      success: Ok,
    })
      .annotate(RequiredPermission, "apikeys:write")
      .annotate(OpenApi.Summary, "Revoke an API key")
      .annotate(SuccessDescription, "Revoked"),
    HttpApiEndpoint.post("rotate", "/:id/rotate", {
      params: OrgIdParams,
      success: CreatedApiKey,
      error: NotFound,
    })
      .annotate(RequiredPermission, "apikeys:write")
      .annotate(OpenApi.Summary, "Rotate an API key (revokes old, returns new)")
      .annotate(SuccessDescription, "Rotated"),
  )
  .prefix("/api/org/:orgId/api-keys")
  .middleware(OrgAuth)
  .annotate(OpenApi.Title, "API keys") {}

const RevokeApiKeyByPossessionRequest = Schema.Struct({
  key: Schema.String.annotate({
    description: "The whole plaintext key, `iwk_` prefix included.",
  }),
}).annotate({ identifier: "RevokeApiKeyByPossessionRequest" });

export const RevokeApiKeyByPossessionResult = Schema.Struct({
  revoked: Schema.Boolean.annotate({
    description:
      "True when this request revoked the key. False when the key was already revoked or is not " +
      "an Infrawrench API key; either way it no longer authenticates.",
  }),
}).annotate({ identifier: "RevokeApiKeyByPossessionResult" });

/** Revocation by possession. No middleware: see the module note. */
export class ApiKeyRevocationGroup extends HttpApiGroup.make("apiKeyRevocation")
  .add(
    HttpApiEndpoint.post("revokeByPossession", "/revoke", {
      payload: RevokeApiKeyByPossessionRequest,
      success: RevokeApiKeyByPossessionResult,
    })
      .annotate(OpenApi.Summary, "Revoke an API key you hold")
      .annotate(
        OpenApi.Description,
        "Revokes the key in the body, whichever organization it belongs to. No credentials are " +
          "needed: holding the key is the authorization, so anyone who finds a leaked key can end " +
          "its access at once. The organization's audit log records the revocation.",
      )
      .annotate(SuccessDescription, "The key no longer authenticates")
      .annotate(Security, []),
  )
  .prefix("/api/api-keys")
  .annotate(OpenApi.Title, "API keys") {}

export class ApiKeysApi extends withApiDefaults(
  HttpApi.make("apiKeys").add(ApiKeysGroup).add(ApiKeyRevocationGroup),
) {}
