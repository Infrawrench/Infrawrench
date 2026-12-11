/**
 * Billing: the database and Stripe calls behind `/api/org/:orgId/billing`.
 *
 * Promise code, run by the handlers through `legacy`, so every query and
 * Stripe call starts inside the request's scopes. Nothing here decides a
 * status: the handlers own the refusals, in the order the routes checked them.
 */
import { eq } from "drizzle-orm";
import { Predicate } from "effect";
import type Stripe from "stripe";
import { v4 as uuid } from "uuid";
import {
  CAPACITY_SLOT_PRICE_USD,
  CAPACITY_SLOT_TERM_MONTHS,
  activeCapacitySeats,
  listCapacitySlots,
} from "@infrawrench/server-core/billing/capacity-slots";
import { parseMeasurement } from "@infrawrench/server-core/billing/revnu";
import { db } from "../../../db/client";
import { organizations, subscriptions } from "../../../db/schema";
import {
  getStripe,
  getStripeCapacitySlotPriceId,
  getStripeChatPriceId,
  getStripePriceId,
  getStripeCiPriceIds,
  getStripeGitStoragePriceId,
} from "../../../services/stripe";
import { saveCheckoutHandoff } from "../../../services/revnu-checkout";
import { openSourceSummary } from "./open-source";

/**
 * Largest number of slots one checkout can buy. Not a business rule: a guard
 * so a fat-fingered quantity can't open a five-figure payment page. Buying more
 * than this is a second purchase, or a conversation with sales.
 */
export const MAX_SLOTS_PER_PURCHASE = 25;

/**
 * Free trial length for new monthly Pro subscriptions, in days (1 month).
 * Applied on first subscription checkout (both in-app and from ombud.io),
 * never on one-time prepaid capacity slot purchases or re-subscriptions.
 */
export const PRO_TRIAL_PERIOD_DAYS = 30;

/** The caller fields a checkout records: who opened it, and the customer's email. */
export interface Buyer {
  readonly userId: string;
  readonly email: string;
}

/** Whether the org has platform-granted complimentary (never-billed) access. */
export async function isComplimentary(orgId: string): Promise<boolean> {
  const [org] = await db
    .select({ complimentary: organizations.complimentary })
    .from(organizations)
    .where(eq(organizations.id, orgId));
  return org?.complimentary === true;
}

/**
 * A Stripe customer for an org, named by the org's id in its metadata. With
 * an `idempotencyKey`, a repeat of the same request answers the same
 * customer: a workspace set up from git.infrawrench.com has no row to
 * remember its customer on until it is paid for
 * (`services/git-workspace-checkout.ts`).
 */
export async function createStripeCustomer(
  organizationId: string,
  email: string,
  idempotencyKey?: string,
): Promise<Stripe.Customer> {
  const params = { email, metadata: { organizationId } };
  return idempotencyKey === undefined
    ? getStripe().customers.create(params)
    : getStripe().customers.create(params, { idempotencyKey });
}

/**
 * The org's Stripe customer, created on first purchase.
 *
 * One customer per org, shared by the monthly subscription and one-time capacity
 * slot purchases: a second customer would split the org's invoices and payment
 * methods across two portals. The customer id lives on the `subscriptions` row
 * even when there is no subscription yet: a row inserted with `status: "incomplete"`
 * and no `stripeSubscriptionId` grants nothing (see `isPaidSubscriptionRow` in
 * entitlements), so using it as the customer record is safe.
 *
 * Also reports whether this org has ever had a subscription (`hadSubscription`),
 * so first-time subscribers get the 1-month trial while returning orgs that
 * already had a subscription do not get a second trial.
 */
async function ensureStripeCustomer(
  organizationId: string,
  email: string,
): Promise<{ customerId: string; hadSubscription: boolean }> {
  const [sub] = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.organizationId, organizationId));
  if (sub) {
    return {
      customerId: sub.stripeCustomerId,
      hadSubscription: sub.stripeSubscriptionId != null,
    };
  }

  const customer = await createStripeCustomer(organizationId, email);
  await db.insert(subscriptions).values({
    id: uuid(),
    organizationId,
    stripeCustomerId: customer.id,
    status: "incomplete",
    seatCount: 1,
  });
  return { customerId: customer.id, hadSubscription: false };
}

/** The Revnu measurement a checkout body carries, parsed leniently: anything invalid is dropped. */
export function measurementFromBody(raw: unknown) {
  return parseMeasurement(Predicate.hasProperty(raw, "measurement") ? raw.measurement : undefined);
}

const billingUrl = (orgId: string) =>
  `${process.env["APP_URL"] ?? "http://localhost:3000"}/org/${orgId}/settings/billing`;

/** `GET /status`: the complimentary flag, the subscription summary and prepaid capacity. */
export async function billingStatus(orgId: string) {
  const complimentary = await isComplimentary(orgId);
  const [sub] = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.organizationId, orgId));
  const [capacitySeats, slots] = await Promise.all([
    activeCapacitySeats(orgId),
    listCapacitySlots(orgId),
  ]);
  const openSource = await openSourceSummary(orgId);
  // Placeholder rows created before Checkout finishes (`status: "incomplete"`,
  // or legacy rows with `stripeSubscriptionId === null`) are not subscriptions:
  // exposing them would make clients show bogus seat counts or trial badges.
  const hasRealSubscription =
    sub != null &&
    sub.status !== "incomplete" &&
    !(sub.status === "trialing" && sub.stripeSubscriptionId === null);
  return {
    complimentary,
    openSource,
    subscription: hasRealSubscription
      ? {
          status: sub.status,
          seatCount: sub.seatCount,
          currentPeriodEnd: sub.currentPeriodEnd,
          stripeCustomerId: sub.stripeCustomerId,
        }
      : null,
    capacity: {
      // False on deployments with no one-time price configured: the UI hides
      // the option rather than offering a purchase that would 503.
      purchasable: getStripeCapacitySlotPriceId() !== null,
      termMonths: CAPACITY_SLOT_TERM_MONTHS,
      priceUsd: CAPACITY_SLOT_PRICE_USD,
      /** Seats from slots still inside their term; excludes lapsed and refunded. */
      seats: capacitySeats,
      /** Full purchase history, newest first: lapsed and refunded included. */
      slots,
    },
  };
}

/** What a monthly-plan Checkout Session is opened with. */
export interface ProCheckoutInput {
  readonly customerId: string;
  /** In the session's metadata: a later paid webhook finds this checkout by it. */
  readonly organizationId: string;
  /** More metadata for the session; `organizationId` is always there. */
  readonly metadata?: Readonly<Record<string, string>>;
  readonly successUrl: string;
  readonly cancelUrl: string;
  /** Free trial length in days, when the org is eligible for a trial. */
  readonly trialPeriodDays?: number;
  /** A repeat of the same request answers the same session, not a second one. */
  readonly idempotencyKey?: string;
}

/**
 * The monthly plan's Checkout Session: one Pro seat (the buyer may raise it
 * on the page) and every metered price the deployment has. The one place its
 * line items are written, for the billing page's "Upgrade" and for a
 * workspace set up from git.infrawrench.com alike.
 */
export async function createProCheckoutSession(
  input: ProCheckoutInput,
): Promise<Stripe.Checkout.Session> {
  const priceId = getStripePriceId();
  const chatPriceId = getStripeChatPriceId();
  // CI's metered prices too, so an organization that later gets CI is
  // billed for it without touching its subscription.
  const ciPriceIds = getStripeCiPriceIds();
  // And the forge's storage price, for the same reason.
  const gitStoragePriceId = getStripeGitStoragePriceId();
  const params: Stripe.Checkout.SessionCreateParams = {
    customer: input.customerId,
    mode: "subscription",
    // Metered prices take no quantity: Stripe bills them from the meter.
    line_items: [
      { price: priceId, quantity: 1, adjustable_quantity: { enabled: true, minimum: 1 } },
      ...(chatPriceId ? [{ price: chatPriceId }] : []),
      ...ciPriceIds.map((price) => ({ price })),
      ...(gitStoragePriceId ? [{ price: gitStoragePriceId }] : []),
    ],
    ...(input.trialPeriodDays && input.trialPeriodDays > 0
      ? { subscription_data: { trial_period_days: input.trialPeriodDays } }
      : {}),
    metadata: { ...input.metadata, organizationId: input.organizationId },
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
  };
  const sessions = getStripe().checkout.sessions;
  return input.idempotencyKey === undefined
    ? sessions.create(params)
    : sessions.create(params, { idempotencyKey: input.idempotencyKey });
}

/**
 * `POST /checkout`: a monthly-plan Checkout Session for a non-complimentary
 * org. Resolves to its URL, or `null` when Stripe returned none.
 */
export async function openSubscriptionCheckout(
  orgId: string,
  buyer: Buyer,
  body: unknown,
): Promise<string | null> {
  const { customerId, hadSubscription } = await ensureStripeCustomer(orgId, buyer.email);
  const measurement = measurementFromBody(body);

  const url = billingUrl(orgId);
  const checkoutSession = await createProCheckoutSession({
    customerId,
    organizationId: orgId,
    ...(hadSubscription ? {} : { trialPeriodDays: PRO_TRIAL_PERIOD_DAYS }),
    // The Revnu visitor id is a spare field; consent is stored on our row, not here.
    ...(measurement.anonymousId
      ? { metadata: { revnu_anonymous_id: measurement.anonymousId } }
      : {}),
    successUrl: `${url}?success=true`,
    cancelUrl: url,
  });

  if (checkoutSession.id) {
    await saveCheckoutHandoff({
      organizationId: orgId,
      createdByUserId: buyer.userId,
      stripeCheckoutSessionId: checkoutSession.id,
      measurement,
    });
  }
  return checkoutSession.url ?? null;
}

/**
 * `POST /capacity/checkout`: a one-time payment for `quantity` prepaid slots
 * at `priceId`. Resolves to the session's URL, or `null` when Stripe returned
 * none.
 *
 * `payment` mode, not `subscription`: a slot is bought outright for its term, so
 * there is nothing to renew and nothing to cancel. The seats are granted by the
 * webhook once Stripe confirms the payment, never here: returning a URL only
 * means the user was sent to a payment page.
 */
export async function openCapacityCheckout(
  orgId: string,
  buyer: Buyer,
  priceId: string,
  quantity: number,
  body: unknown,
): Promise<string | null> {
  const stripe = getStripe();
  const { customerId } = await ensureStripeCustomer(orgId, buyer.email);

  const url = billingUrl(orgId);
  const measurement = measurementFromBody(body);
  // `kind` is what the webhook matches on. Without it a one-time payment is
  // indistinguishable from any other and the seats never get granted.
  const metadata = { organizationId: orgId, kind: "capacity_slot" };
  const checkoutSession = await stripe.checkout.sessions.create({
    customer: customerId,
    mode: "payment",
    line_items: [
      {
        price: priceId,
        quantity,
        adjustable_quantity: { enabled: true, minimum: 1, maximum: MAX_SLOTS_PER_PURCHASE },
      },
    ],
    // A $400 purchase needs a document for the org's own books; subscription
    // invoices come for free, one-time payments do not unless asked for.
    invoice_creation: { enabled: true },
    // Promotion codes created in the Stripe Dashboard apply here with no code
    // change. Seats are read from the settled line items, so a discount only
    // changes what was paid, never what is granted.
    allow_promotion_codes: true,
    metadata: {
      ...metadata,
      ...(measurement.anonymousId ? { revnu_anonymous_id: measurement.anonymousId } : {}),
    },
    // Mirrored onto the PaymentIntent so `charge.refunded` (which carries the
    // payment intent, not the session) can still be traced back. The visitor
    // id stays on the session: a refund is not a new purchase.
    payment_intent_data: { metadata },
    success_url: `${url}?capacity=purchased`,
    cancel_url: url,
  });

  if (checkoutSession.id) {
    await saveCheckoutHandoff({
      organizationId: orgId,
      createdByUserId: buyer.userId,
      stripeCheckoutSessionId: checkoutSession.id,
      measurement,
    });
  }
  return checkoutSession.url ?? null;
}

/** `POST /portal`: a customer portal URL, or `null` when the org has no subscription row. */
export async function openPortal(orgId: string): Promise<string | null> {
  const stripe = getStripe();

  const [sub] = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.organizationId, orgId));
  if (!sub) return null;

  const portalSession = await stripe.billingPortal.sessions.create({
    customer: sub.stripeCustomerId,
    return_url: billingUrl(orgId),
  });
  return portalSession.url;
}

/**
 * Adds CI's metered prices to the organization's existing subscription when
 * they are missing, so turning CI on bills it. Subscriptions made by
 * checkout before CI existed lack them. Returns the prices added; nothing
 * when there is no subscription (checkout will add them) or no CI prices.
 */
export function ensureCiPrices(orgId: string): Promise<string[]> {
  return ensureMeteredPrices(orgId, getStripeCiPriceIds());
}

/**
 * The same for the forge's storage price, when an organization that already
 * subscribes claims its namespace on git.infrawrench.com.
 */
export function ensureGitStoragePrice(orgId: string): Promise<string[]> {
  const price = getStripeGitStoragePriceId();
  return ensureMeteredPrices(orgId, price ? [price] : []);
}

async function ensureMeteredPrices(orgId: string, priceIds: string[]): Promise<string[]> {
  if (priceIds.length === 0 || !process.env["STRIPE_SECRET_KEY"]) return [];
  const [sub] = await db
    .select({ stripeSubscriptionId: subscriptions.stripeSubscriptionId })
    .from(subscriptions)
    .where(eq(subscriptions.organizationId, orgId))
    .limit(1);
  if (!sub?.stripeSubscriptionId) return [];
  const stripe = getStripe();
  const subscription = await stripe.subscriptions.retrieve(sub.stripeSubscriptionId);
  const have = new Set(subscription.items.data.map((item) => item.price.id));
  const added: string[] = [];
  for (const price of priceIds) {
    if (have.has(price)) continue;
    await stripe.subscriptionItems.create({ subscription: subscription.id, price });
    added.push(price);
  }
  return added;
}
