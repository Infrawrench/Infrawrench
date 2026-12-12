/**
 * `/api/temporary`: claimable temporary organisations and temporary user
 * accounts for agent-driven migrations (`ombud.io/auth.md`).
 */
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { HandlerGate, RequiresUser, SuccessDescription } from "../http/annotations";
import { Authentication } from "../http/auth";
import {
  BadRequest,
  Conflict,
  Forbidden,
  NotFound,
  PaymentRequired,
  TooManyRequests,
} from "../http/errors";
import {
  CreateTemporaryOrgPayload,
  CreateTemporaryUserPayload,
  TemporaryAccountCreated,
  TemporaryAccountStatus,
  TemporaryClaimLookup,
  TemporaryClaimLookupPayload,
  TemporaryClaimPayload,
  TemporaryClaimResult,
} from "../schemas/temporary";

export class TemporaryGroup extends HttpApiGroup.make("temporary")
  .add(
    HttpApiEndpoint.post("createOrg", "/orgs", {
      payload: CreateTemporaryOrgPayload,
      success: TemporaryAccountCreated,
      error: [BadRequest, PaymentRequired, Conflict, TooManyRequests],
    })
      .annotate(OpenApi.Summary, "Create a temporary claimable organisation")
      .annotate(
        OpenApi.Description,
        "Opens a free-tier temporary organisation with a non-OG namespace (7+ chars), 100 vCPU-minutes/month of free CI, and a migration token (`iwg_...`). Deleted after 7 days unless claimed by a signed-in human.",
      )
      .annotate(SuccessDescription, "The temporary organisation and its claim code"),
    HttpApiEndpoint.post("createUser", "/users", {
      payload: CreateTemporaryUserPayload,
      success: TemporaryAccountCreated,
      error: [BadRequest, PaymentRequired, Conflict, TooManyRequests],
    })
      .annotate(OpenApi.Summary, "Create a temporary claimable user account")
      .annotate(
        OpenApi.Description,
        "Opens a temporary user account with a non-OG username (7+ chars), a free personal CI workspace (100 vCPU-minutes/month), and a migration token (`iwg_...`). Deleted after 7 days unless claimed by a signed-in human.",
      )
      .annotate(SuccessDescription, "The temporary user and its claim code"),
    HttpApiEndpoint.get("status", "/status", {
      success: TemporaryAccountStatus,
      error: NotFound,
    })
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Check whether a temporary org or user has been claimed")
      .annotate(SuccessDescription, "Temporary account status"),
    HttpApiEndpoint.post("lookupClaim", "/claim/lookup", {
      payload: TemporaryClaimLookupPayload,
      success: TemporaryClaimLookup,
      error: [BadRequest, Forbidden, NotFound, TooManyRequests],
    })
      .annotate(RequiresUser, true)
      .annotate(HandlerGate, "A signed-in browser only.")
      .annotate(OpenApi.Summary, "Preview a temporary org or user before claiming")
      .annotate(SuccessDescription, "Claim preview"),
    HttpApiEndpoint.post("claim", "/claim", {
      payload: TemporaryClaimPayload,
      success: TemporaryClaimResult,
      error: [BadRequest, PaymentRequired, Forbidden, NotFound, Conflict, TooManyRequests],
    })
      .annotate(RequiresUser, true)
      .annotate(HandlerGate, "A signed-in browser only.")
      .annotate(OpenApi.Summary, "Claim a temporary org or user")
      .annotate(
        OpenApi.Description,
        "Transfers ownership of the temporary organisation or user account to the signed-in person and revokes the temporary migration token. For a temporary user, if the person already has a personal Ombud username, its repositories are merged into their existing namespace.",
      )
      .annotate(SuccessDescription, "Claim result"),
  )
  .prefix("/api/temporary")
  .middleware(Authentication)
  .annotate(OpenApi.Title, "Temporary accounts") {}
