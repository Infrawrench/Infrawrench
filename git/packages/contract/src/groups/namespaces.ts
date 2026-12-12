/**
 * Namespaces: a user's or an organisation's page, an organisation claiming
 * its namespace, and looking people up by name.
 */
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import {
  HandlerGate,
  RequiredOrgPermission,
  RequiresUser,
  SuccessDescription,
} from "../http/annotations";
import { Authentication } from "../http/auth";
import {
  BadRequest,
  Conflict,
  Forbidden,
  NotFound,
  PaymentRequired,
  TooManyRequests,
} from "../http/errors";
import { NamespaceSlug, Uuid } from "../schemas/common";
import { Namespace, NamespaceAvatarUpload, NamespaceUpdate, UserRef } from "../schemas/people";

const NamespaceParams = { namespace: NamespaceSlug } as const;
const SlugBody = Schema.Struct({ slug: Schema.String });

export class NamespacesGroup extends HttpApiGroup.make("namespaces")
  .add(
    HttpApiEndpoint.get("get", "/namespaces/:namespace", {
      params: NamespaceParams,
      success: Namespace,
      error: NotFound,
    })
      .annotate(OpenApi.Summary, "A user's or an organisation's profile")
      .annotate(SuccessDescription, "The namespace"),
    HttpApiEndpoint.patch("update", "/namespaces/:namespace", {
      params: NamespaceParams,
      payload: NamespaceUpdate,
      success: Namespace,
      error: [BadRequest, Forbidden, NotFound],
    })
      .annotate(RequiresUser, true)
      .annotate(HandlerGate, "The namespace's own user, or `git:admin` in its organisation.")
      .annotate(OpenApi.Summary, "Edit a profile")
      .annotate(
        OpenApi.Description,
        "From a signed-in browser. The bio is plain text of 280 characters at most; the website is an `http:` or `https:` address.",
      )
      .annotate(SuccessDescription, "The namespace"),
    HttpApiEndpoint.put("setAvatar", "/namespaces/:namespace/avatar", {
      params: NamespaceParams,
      payload: NamespaceAvatarUpload,
      success: Namespace,
      error: [BadRequest, Forbidden, NotFound],
    })
      .annotate(RequiresUser, true)
      .annotate(HandlerGate, "`git:admin` in the namespace's organisation, in a signed-in browser.")
      .annotate(OpenApi.Summary, "Set an organisation's picture")
      .annotate(
        OpenApi.Description,
        "An organisation's namespace only: a person's picture is the one on their Infrawrench account. 400 when the file is not a still PNG, JPEG or WebP image within the limits.",
      )
      .annotate(SuccessDescription, "The namespace"),
    HttpApiEndpoint.delete("removeAvatar", "/namespaces/:namespace/avatar", {
      params: NamespaceParams,
      success: Namespace,
      error: [BadRequest, Forbidden, NotFound],
    })
      .annotate(RequiresUser, true)
      .annotate(HandlerGate, "`git:admin` in the namespace's organisation, in a signed-in browser.")
      .annotate(OpenApi.Summary, "Remove an organisation's picture")
      .annotate(SuccessDescription, "The namespace"),
    HttpApiEndpoint.post("claimForOrganization", "/orgs/:orgId/namespace", {
      params: { orgId: Uuid.annotate({ description: "Infrawrench organisation id" }) },
      payload: SlugBody,
      success: Namespace,
      error: [BadRequest, PaymentRequired, Forbidden, NotFound, Conflict],
    })
      .annotate(RequiredOrgPermission, "git:admin")
      .annotate(RequiresUser, true)
      .annotate(HandlerGate, "A signed-in browser only: no token or API key claims a name.")
      .annotate(OpenApi.Summary, "Claim an organisation's namespace")
      .annotate(
        OpenApi.Description,
        "The first claim only (`renameForOrganization` changes it), and from a signed-in browser only. Free organisations may claim any valid name of 7 or more characters; names of 6 characters or fewer require a paid plan (402 `plan_required`). 400 `name_invalid` or `username_reserved` when the rules refuse the name, 409 `namespace_taken` when the slug is in use, 409 `namespace_already_claimed` when the organisation has one.",
      )
      .annotate(SuccessDescription, "The namespace"),
    HttpApiEndpoint.put("renameForOrganization", "/orgs/:orgId/namespace", {
      params: { orgId: Uuid.annotate({ description: "Infrawrench organisation id" }) },
      payload: SlugBody,
      success: Namespace,
      error: [BadRequest, PaymentRequired, Forbidden, NotFound, Conflict, TooManyRequests],
    })
      .annotate(RequiredOrgPermission, "git:admin")
      .annotate(RequiresUser, true)
      .annotate(
        HandlerGate,
        "A signed-in browser only: no token or API key renames an organisation.",
      )
      .annotate(OpenApi.Summary, "Rename an organisation's namespace")
      .annotate(
        OpenApi.Description,
        "Changes the organisation's namespace slug. Repositories keep their ids so nothing moves; old URLs stop resolving. Free organisations may rename to any name of 7 or more characters (or change the case of their current name); short names of 6 characters or fewer require a paid plan (402 `plan_required`). Limited to once a day.",
      )
      .annotate(SuccessDescription, "The namespace"),
    HttpApiEndpoint.get("searchUsers", "/users", {
      query: {
        q: Schema.String.annotate({ description: "The start of a username or display name." }),
        repository: Schema.optionalKey(
          Schema.String.annotate({
            description:
              "`owner/name`: rank people who can reach this repository first (for assignee and collaborator pickers).",
          }),
        ),
      },
      success: Schema.Struct({ users: Schema.Array(UserRef) }),
    })
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Find people by username")
      .annotate(
        OpenApi.Description,
        "Only people who have claimed a username, and at most ten of them.",
      )
      .annotate(SuccessDescription, "People"),
  )
  .prefix("/api")
  .middleware(Authentication)
  .annotate(OpenApi.Title, "Namespaces") {}
