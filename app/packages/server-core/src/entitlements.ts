/**
 * What an organization's plan entitles it to.
 *
 * Kept in one module so a paid-only feature is gated by a named check rather
 * than by each route reimplementing "is there a subscription row". The billing
 * routes own buying a plan; this owns reading what one grants.
 *
 * "Is there a subscription row" is in any case no longer the whole question:
 * an org can also be paid through a prepaid capacity slot with no subscription
 * at all (see `billing/capacity-slots.ts`), which is exactly why every caller
 * should come through {@link planAccess} rather than query `subscriptions`.
 *
 * In server-core rather than web because CI (`ci/`) and trial claims
 * (`trials/`) read it too, and they run outside web.
 */
import { eq } from "drizzle-orm";

import { db } from "./db/client.js";
import { organizations, subscriptions } from "./db/schema.js";
import { activeCapacitySeats } from "./billing/capacity-slots.js";

/**
 * Stripe statuses that count as paid.
 *
 * `past_due` is deliberately included. Stripe is still retrying the card, and
 * cutting off paid features the moment a payment bounces would take them away
 * during exactly the window someone is least able to notice why: often
 * mid-incident. Losing access should follow a cancellation, not a
 * transient billing failure.
 *
 * `trialing` is the intermediate stage during a Stripe subscription trial: it
 * acts the same as an active paid plan until the trial ends or is canceled.
 * Checkout placeholder rows use `status: "incomplete"` (with no
 * `stripeSubscriptionId`), and as defense-in-depth `isPaidSubscriptionRow`
 * still requires a `stripeSubscriptionId` for `trialing` so an unbacked row
 * can never grant access.
 */
const PAID_STATUSES = new Set(["active", "past_due"]);

/**
 * Whether one subscription row grants paid access. `trialing` acts identically
 * to an active paid plan once backed by a real Stripe subscription; an
 * `incomplete` placeholder row (or any legacy `trialing` row with no
 * `stripeSubscriptionId`) grants nothing.
 */
export function isPaidSubscriptionRow(row: {
  status: string;
  stripeSubscriptionId: string | null;
}): boolean {
  if (PAID_STATUSES.has(row.status)) return true;
  return row.status === "trialing" && row.stripeSubscriptionId !== null;
}

/**
 * Whether a subscription row is merely a customer-id placeholder from an
 * unfinished checkout (never became a Stripe subscription).
 */
export function isPlaceholderSubscriptionRow(row: {
  status: string;
  stripeSubscriptionId: string | null;
}): boolean {
  if (row.stripeSubscriptionId !== null) return false;
  return row.status === "incomplete" || row.status === "trialing";
}

/**
 * What the free tier includes. Enforced at the invite and account-creation
 * routes; the same numbers appear in billing copy and the docs plan table, so
 * a change here means changing those too.
 */
export const FREE_PLAN_LIMITS = {
  users: 1,
  accounts: 3,
} as const;

export interface PlanAccess {
  paid: boolean;
  /** Why access was granted or withheld, for the message the caller shows. */
  reason: "complimentary" | "trial" | "subscription" | "capacity_slot" | "none" | "inactive";
  /** The subscription's Stripe status, when there is a subscription at all. */
  status?: string;
  /**
   * When an unclaimed trial's access ends. Only set for `reason: "trial"`:
   * every caller that renders a plan state should say how long is left, because
   * the alternative is an org that silently stops existing.
   */
  trialExpiresAt?: Date;
}

/** Whether this org is on a paid plan (or has complimentary or trial access). */
export async function planAccess(organizationId: string): Promise<PlanAccess> {
  const [org] = await db
    .select({
      complimentary: organizations.complimentary,
      trialExpiresAt: organizations.trialExpiresAt,
    })
    .from(organizations)
    .where(eq(organizations.id, organizationId));
  if (org?.complimentary === true) return { paid: true, reason: "complimentary" };

  // An unclaimed agent trial is paid access with no card and no Stripe row at
  // all: that is the whole point of it. Checked ahead of the subscription
  // lookup because a trial org has nothing to look up.
  //
  // Note this grants nothing once the clock runs out: an expired trial that the
  // reaper has not yet swept falls through to the normal free-tier answer
  // rather than keeping paid access until deletion catches up.
  if (org?.trialExpiresAt && org.trialExpiresAt > new Date()) {
    return { paid: true, reason: "trial", trialExpiresAt: org.trialExpiresAt };
  }

  // Ask "is there ANY paid row", not "what is the first row". An org can carry
  // a stale `canceled` alongside a live `active` one, and without an ordering
  // Postgres is free to hand back either, which would deny a paying customer
  // or admit a lapsed one depending on the day.
  const subs = await db
    .select({
      status: subscriptions.status,
      stripeSubscriptionId: subscriptions.stripeSubscriptionId,
    })
    .from(subscriptions)
    .where(eq(subscriptions.organizationId, organizationId));
  const paid = subs.find(isPaidSubscriptionRow);
  if (paid) return { paid: true, reason: "subscription", status: paid.status };

  // A prepaid capacity slot is paid access on its own, checked before any
  // "no plan"/"lapsed" verdict below. It was bought outright for a fixed term,
  // so it has to keep granting the plan with no subscription row at all: an
  // org that pays $400 for a seat and is then told to upgrade before it can use
  // one has been sold nothing.
  if ((await activeCapacitySeats(organizationId)) > 0) {
    return { paid: true, reason: "capacity_slot" };
  }

  if (subs.length === 0) return { paid: false, reason: "none" };
  // Rows that never became a Stripe subscription are abandoned checkouts, not
  // lapsed plans: an org that only has those has never subscribed, so the
  // caller's message should say "upgrade", not "reactivate".
  const lapsed = subs.find((s) => !isPlaceholderSubscriptionRow(s));
  if (!lapsed) return { paid: false, reason: "none" };
  return { paid: false, reason: "inactive", status: lapsed.status };
}

/** Thrown when a paid-only feature is reached on a free organization. */
export class PlanRequiredError extends Error {
  status = 402;
  constructor(message: string) {
    super(message);
    this.name = "PlanRequiredError";
  }
}

/**
 * Gate a paid-only feature. `feature` names the thing being attempted so the
 * message says what is blocked rather than just that something is.
 */
export async function requirePaidPlan(organizationId: string, feature: string): Promise<void> {
  const access = await planAccess(organizationId);
  if (access.paid) return;
  throw new PlanRequiredError(
    access.reason === "inactive"
      ? `${feature} needs an active plan. This organization's subscription is ${access.status}. ` +
          `Reactivate it under Settings → Billing.`
      : `${feature} is available on the paid plan. Upgrade under Settings → Billing.`,
  );
}
