/**
 * Billing: `/api/org/:orgId/billing`, the endpoint definitions. Stripe
 * Checkout for the monthly plan and for prepaid capacity slots, the customer
 * portal, the Revnu consent refresh, and Infrawrench for Open Source (the
 * complimentary plan a large open source project earns by verifying its
 * GitHub organisation; `server-core/src/open-source/`).
 *
 * The checkout bodies were always read leniently (an absent or unreadable body
 * is `{}`, an invalid measurement is dropped, `quantity` is checked by hand
 * with its own sentence), so those endpoints are served with `handleRaw` and
 * their payloads document the body without decoding it.
 */
import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { RequiredPermission, SuccessDescription } from "../http/annotations";
import { withApiDefaults } from "../http/api-defaults";
import {
  BadRequest,
  Conflict,
  Forbidden,
  InternalServerError,
  NotFound,
  ServiceUnavailable,
} from "../http/errors";
import { OrgAuth } from "../http/middleware-tags";
import { IsoDateTime, OrgParams } from "../http/schemas/common";
import { optionalRequestBody } from "../http/schemas/documented";

// Described before the bound is checked: Effect drops a description annotated after a check.
const nonNegativeInt = (description?: string) =>
  (description === undefined ? Schema.Int : Schema.Int.annotate({ description })).check(
    Schema.isGreaterThanOrEqualTo(0),
  );
const positiveInt = (description?: string) =>
  (description === undefined ? Schema.Int : Schema.Int.annotate({ description })).check(
    Schema.isGreaterThan(0),
  );

const Subscription = Schema.Struct({
  status: Schema.Literals(["trialing", "active", "past_due", "canceled", "unpaid"]),
  seatCount: nonNegativeInt(),
  currentPeriodEnd: Schema.NullOr(IsoDateTime),
  stripeCustomerId: Schema.String,
}).annotate({ identifier: "Subscription" });

const CapacitySlot = Schema.Struct({
  id: Schema.String,
  quantity: positiveInt("Seats this purchase grants for the whole of its term."),
  status: Schema.Literals(["active", "refunded"]).annotate({
    description:
      "A slot is only granting capacity when it is `active` AND `expiresAt` is still in the future.",
  }),
  startsAt: IsoDateTime,
  expiresAt: IsoDateTime,
  termMonths: positiveInt(),
  amountPaidCents: Schema.NullOr(nonNegativeInt()),
}).annotate({ identifier: "CapacitySlot" });

const CapacityStatus = Schema.Struct({
  purchasable: Schema.Boolean.annotate({
    description:
      "False when this deployment has no one-time capacity price configured; the purchase route returns 503 and clients should hide the offer.",
  }),
  termMonths: positiveInt(),
  priceUsd: positiveInt("List price of one slot in whole dollars, for display copy."),
  seats: nonNegativeInt(
    "Seats from slots still inside their term, excluding lapsed and refunded. ADDITIONAL to `subscription.seatCount`: an org's capacity is the two summed, and an org can hold slots with no subscription at all.",
  ),
  slots: Schema.Array(CapacitySlot).annotate({
    description: "Every purchase ever made, newest first, including lapsed and refunded.",
  }),
}).annotate({ identifier: "CapacityStatus" });

const OpenSourceProgramStatus = Schema.Literals(["active", "ending", "ended"]).annotate({
  description:
    "`active`; `ending` when the project no longer qualifies and the plan carries on until `endsAt`; `ended` once it has (or the organisation's own GitHub connection was dropped and the grace ran out). A newer server may add a value.",
});

const OpenSourceShortfall = Schema.Literals([
  "private",
  "fork",
  "archived",
  "license",
  "stars",
  "contributors",
  "inactive",
]).annotate({
  identifier: "OpenSourceShortfall",
  description: "One bar a repository did not meet. A newer server may add a value.",
});

export const OpenSourceCriteria = Schema.Struct({
  minStars: nonNegativeInt("Stars the qualifying repository needs."),
  minContributors: nonNegativeInt("Contributors it needs, anonymous included."),
  activeWithinDays: positiveInt("It must have been pushed to within this many days."),
  graceDays: positiveInt("How long a plan carries on after its project stops qualifying."),
}).annotate({ identifier: "OpenSourceCriteria" });

export const OpenSourcePlan = Schema.Struct({
  status: OpenSourceProgramStatus,
  githubLogin: Schema.String.annotate({
    description: "The GitHub organisation the plan was verified through, as of the last check.",
  }),
  repository: Schema.Struct({
    fullName: Schema.String.annotate({ examples: ["acme/engine"] }),
    stars: nonNegativeInt(),
    contributors: Schema.NullOr(nonNegativeInt()).annotate({
      description:
        "Null when GitHub's contributor list is too large to count, which clears the bar.",
    }),
    license: Schema.String.annotate({ description: "The SPDX identifier GitHub detected." }),
  }).annotate({ description: "The repository that qualified it, as of the last check." }),
  verifiedAt: IsoDateTime,
  checkedAt: IsoDateTime.annotate({ description: "When GitHub was last asked and answered." }),
  endsAt: Schema.NullOr(IsoDateTime).annotate({
    description: "When an `ending` plan ends, or when an `ended` one did.",
  }),
  endReason: Schema.NullOr(Schema.String).annotate({
    description: "Why the project stopped qualifying, as a sentence. Null while active.",
  }),
}).annotate({ identifier: "OpenSourcePlan" });

export const OpenSourceStatus = Schema.Struct({
  criteria: OpenSourceCriteria,
  program: Schema.NullOr(OpenSourcePlan).annotate({
    description: "The organisation's plan, current or past; null when it never had one.",
  }),
  githubAppConfigured: Schema.Boolean.annotate({
    description: "Whether this server has a GitHub App to verify through.",
  }),
  githubOrganizations: Schema.Array(
    Schema.Struct({
      installationId: Schema.Int,
      login: Schema.NullOr(Schema.String),
    }),
  ).annotate({
    description:
      "The GitHub organisations this organisation has connected the GitHub App to: what it can verify through. Personal accounts are left out.",
  }),
}).annotate({ identifier: "OpenSourceStatus" });

export const OpenSourceVerifyRequest = Schema.Struct({
  installationId: Schema.Int.annotate({
    description: "A GitHub App installation this organisation connected, on a GitHub organisation.",
  }).check(Schema.isGreaterThan(0)),
}).annotate({ identifier: "OpenSourceVerifyRequest" });

export const OpenSourceRepositoryCheck = Schema.Struct({
  fullName: Schema.String,
  stars: nonNegativeInt(),
  contributors: Schema.NullOr(nonNegativeInt()).annotate({
    description:
      "Null when not counted: it was already short of stars, it went away mid-check, or its list is too large to count.",
  }),
  contributorListTooLarge: Schema.Boolean.annotate({
    description:
      "GitHub refused to list the contributors because the history is too large. Clears the contributor bar.",
  }),
  license: Schema.NullOr(Schema.String).annotate({
    description: "The SPDX identifier GitHub detected; `NOASSERTION` for one it could not name.",
  }),
  pushedAt: Schema.NullOr(IsoDateTime),
  shortfalls: Schema.Array(OpenSourceShortfall).annotate({
    description: "Every bar it missed. Empty when it qualifies.",
  }),
}).annotate({ identifier: "OpenSourceRepositoryCheck" });

export const OpenSourceVerification = Schema.Struct({
  granted: Schema.Boolean,
  githubLogin: Schema.String,
  program: Schema.NullOr(OpenSourcePlan).annotate({
    description: "The plan, when `granted`; otherwise the organisation's earlier one, if any.",
  }),
  repositories: Schema.Array(OpenSourceRepositoryCheck).annotate({
    description:
      "The organisation's most-starred public repositories that are not forks or archived, the qualifying ones first, then the closest.",
  }),
}).annotate({ identifier: "OpenSourceVerification" });

export const BillingStatus = Schema.Struct({
  complimentary: Schema.Boolean.annotate({
    description:
      "Complimentary access: all paid perks, uncapped AI chat, never billed. Granted by the platform, or by a live open source plan (`openSource`).",
  }),
  subscription: Schema.NullOr(Subscription),
  capacity: CapacityStatus,
  openSource: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        status: OpenSourceProgramStatus,
        githubLogin: Schema.String,
        endsAt: Schema.NullOr(IsoDateTime),
      }),
    ),
  ).annotate({
    description:
      "The organisation's open source plan while it is live (`active` or `ending`), else null. Absent from an older server.",
  }),
}).annotate({ identifier: "BillingStatus" });

export const StripeRedirectUrl = Schema.Struct({
  url: Schema.String.annotate({ format: "uri" }),
}).annotate({ identifier: "StripeRedirectUrl" });

const RevnuCheckoutMeasurement = Schema.Struct({
  anonymousId: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Opaque Revnu visitor id captured in the browser at checkout. Invalid values are ignored.",
    }),
  ),
  consentState: Schema.optionalKey(
    Schema.Literals(["granted", "denied", "pending"]).annotate({
      description:
        "Analytics consent for this checkout. A purchase with no saved answer is reported as unanswered, and one that was declined is not reported. Never copied into Stripe.",
    }),
  ),
}).annotate({ identifier: "RevnuCheckoutMeasurement" });

const SubscriptionCheckoutRequest = Schema.Struct({
  measurement: Schema.optionalKey(RevnuCheckoutMeasurement),
}).annotate({ identifier: "SubscriptionCheckoutRequest" });

const CapacityCheckoutRequest = Schema.Struct({
  quantity: Schema.optionalKey(
    Schema.Int.annotate({
      description: "Slots to buy. Defaults to 1. The buyer can still adjust it in Checkout.",
    }).check(Schema.isBetween({ minimum: 1, maximum: 25 })),
  ),
  measurement: Schema.optionalKey(RevnuCheckoutMeasurement),
}).annotate({ identifier: "CapacityCheckoutRequest" });

export const RevnuConsentRefresh = Schema.Struct({
  updated: nonNegativeInt("Unpaid checkouts whose saved consent was updated."),
}).annotate({ identifier: "RevnuConsentRefresh" });

export class BillingGroup extends HttpApiGroup.make("billing")
  .add(
    HttpApiEndpoint.get("status", "/status", {
      params: OrgParams,
      success: BillingStatus,
    })
      .annotate(RequiredPermission, "billing:read")
      .annotate(
        OpenApi.Summary,
        "Get the org's billing status (complimentary flag + subscription or `null`)",
      )
      .annotate(SuccessDescription, "Billing status"),
    HttpApiEndpoint.post("checkout", "/checkout", {
      params: OrgParams,
      payload: SubscriptionCheckoutRequest,
      success: StripeRedirectUrl,
      error: [BadRequest, InternalServerError],
    })
      .annotate(RequiredPermission, "billing:write")
      .annotate(OpenApi.Summary, "Start a Stripe Checkout session")
      .annotate(
        OpenApi.Description,
        "Rejected with 400 for complimentary organizations; they are never billed.",
      )
      .annotate(SuccessDescription, "Redirect URL")
      .annotate(OpenApi.Transform, optionalRequestBody),
    HttpApiEndpoint.post("capacityCheckout", "/capacity/checkout", {
      params: OrgParams,
      payload: CapacityCheckoutRequest,
      success: StripeRedirectUrl,
      error: [BadRequest, InternalServerError, ServiceUnavailable],
    })
      .annotate(RequiredPermission, "billing:write")
      .annotate(OpenApi.Summary, "Start a Stripe Checkout session for prepaid capacity slots")
      .annotate(
        OpenApi.Description,
        "A capacity slot is one seat bought outright for a fixed term instead of rented monthly, and it grants paid-plan access on its own. This is a one-time payment, so the seats are granted by the `checkout.session.completed` webhook once Stripe confirms the payment; a 200 here only means the buyer was sent to a payment page. Rejected with 400 for complimentary organizations, and 503 when the deployment has no one-time capacity price configured.",
      )
      .annotate(SuccessDescription, "Redirect URL")
      .annotate(OpenApi.Transform, optionalRequestBody),
    HttpApiEndpoint.post("portal", "/portal", {
      params: OrgParams,
      success: StripeRedirectUrl,
      error: NotFound,
    })
      .annotate(RequiredPermission, "billing:write")
      .annotate(OpenApi.Summary, "Get a Stripe customer portal URL")
      .annotate(SuccessDescription, "Redirect URL"),
    HttpApiEndpoint.post("measurementConsent", "/measurement-consent", {
      params: OrgParams,
      payload: SubscriptionCheckoutRequest,
      success: RevnuConsentRefresh,
      error: Forbidden,
    })
      .annotate(RequiredPermission, "billing:write")
      .annotate(OpenApi.Summary, "Update consent on unpaid checkouts for this visitor")
      .annotate(
        OpenApi.Description,
        "Rewrites the saved analytics consent on this user's Checkout Sessions that are not yet paid. A withdrawal reaches all of them; any other answer reaches the matching visitor's sessions and any still pending with no visitor id. A paid session is left as it was queued.",
      )
      .annotate(SuccessDescription, "How many unpaid checkouts were updated"),
    HttpApiEndpoint.get("openSource", "/open-source", {
      params: OrgParams,
      success: OpenSourceStatus,
    })
      .annotate(RequiredPermission, "billing:read")
      .annotate(OpenApi.Summary, "Get the organization's open source plan and what qualifies")
      .annotate(SuccessDescription, "Open source plan"),
    HttpApiEndpoint.post("verifyOpenSource", "/open-source/verify", {
      params: OrgParams,
      payload: OpenSourceVerifyRequest,
      success: OpenSourceVerification,
      error: [BadRequest, NotFound, Conflict, ServiceUnavailable],
    })
      .annotate(RequiredPermission, "billing:write")
      .annotate(OpenApi.Summary, "Verify a GitHub organization for the open source plan")
      .annotate(
        OpenApi.Description,
        "Checks the GitHub organisation behind one of this organisation's GitHub App installations (installing the app on an organisation takes one of its owners, which is the proof of control) and grants a complimentary plan when one of its public repositories qualifies. A 200 with `granted: false` lists what each repository missed. 404 when the installation is not one this organisation connected, 400 when it is on a personal account or no longer installed, 409 when the GitHub organisation already backs another organisation's plan, 503 when GitHub cannot be asked or no GitHub App is configured.",
      )
      .annotate(SuccessDescription, "The check, and the plan when granted"),
  )
  .prefix("/api/org/:orgId/billing")
  .middleware(OrgAuth)
  .annotate(OpenApi.Title, "Billing") {}

export class BillingApi extends withApiDefaults(HttpApi.make("billing").add(BillingGroup)) {}
