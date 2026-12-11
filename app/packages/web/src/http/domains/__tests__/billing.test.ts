import { describe, it, expect, vi, beforeEach } from "vitest";
import { buildTestApi } from "@/http/testing";

const mockSelect = vi.fn();
const mockInsert = vi.fn();
const mockUpdate = vi.fn();
vi.mock("@/db/client", () => ({
  db: {
    select: (...a: unknown[]) => mockSelect(...a),
    insert: (...a: unknown[]) => mockInsert(...a),
    update: (...a: unknown[]) => mockUpdate(...a),
  },
}));

const mockCustomersCreate = vi.fn();
const mockCheckoutCreate = vi.fn();
const mockPortalCreate = vi.fn();
const stripeClient = {
  customers: { create: (...a: unknown[]) => mockCustomersCreate(...a) },
  checkout: { sessions: { create: (...a: unknown[]) => mockCheckoutCreate(...a) } },
  billingPortal: { sessions: { create: (...a: unknown[]) => mockPortalCreate(...a) } },
};
const mockChatPriceId = vi.fn<() => string | null>(() => "price_chat");
const mockCapacityPriceId = vi.fn<() => string | null>(() => "price_capacity");
const mockCiPriceIds = vi.fn<() => string[]>(() => []);
const mockForgeStoragePriceId = vi.fn<() => string | null>(() => null);
vi.mock("@/services/stripe", () => ({
  getStripe: () => stripeClient,
  getStripePriceId: () => "price_123",
  getStripeChatPriceId: () => mockChatPriceId(),
  // Unset by default: the build line item is opt-in, same as chat's.
  // None by default: CI's metered prices are opt-in too.
  getStripeCiPriceIds: () => mockCiPriceIds(),
  // Unset by default, like the others: the forge's storage price is opt-in.
  getStripeGitStoragePriceId: () => mockForgeStoragePriceId(),
  getStripeCapacitySlotPriceId: () => mockCapacityPriceId(),
}));

const mockActiveCapacitySeats = vi.fn<() => Promise<number>>();
const mockListCapacitySlots = vi.fn<() => Promise<unknown[]>>();
vi.mock("@infrawrench/server-core/billing/capacity-slots", () => ({
  CAPACITY_SLOT_TERM_MONTHS: 24,
  CAPACITY_SLOT_PRICE_USD: 400,
  activeCapacitySeats: () => mockActiveCapacitySeats(),
  listCapacitySlots: () => mockListCapacitySlots(),
}));

vi.mock("uuid", () => ({ v4: () => "sub-uuid-1" }));

// The open source plan's decisions are server-core's (tested there against
// Postgres); here only what the routes make of them.
const mockOpenSourceProgram = vi.fn<() => Promise<unknown>>();
const mockConnectedInstallations = vi.fn<() => Promise<unknown[]>>();
const mockVerifyOpenSource = vi.fn<(input: unknown) => Promise<unknown>>();
const mockGithubConfigured = vi.fn<() => boolean>(() => true);
vi.mock("@infrawrench/server-core/open-source/program", () => {
  class GithubUnavailableError extends Error {}
  return {
    GithubUnavailableError,
    openSourceProgram: () => mockOpenSourceProgram(),
    connectedInstallations: () => mockConnectedInstallations(),
    verifyOpenSource: (input: unknown) => mockVerifyOpenSource(input),
    isLiveProgram: (row: { status: string } | null) => row !== null && row.status !== "ended",
  };
});
vi.mock("@infrawrench/server-core/github/app", () => ({
  isGithubAppConfigured: () => mockGithubConfigured(),
}));
const mockLogAudit = vi.fn();
vi.mock("@/services/audit", () => ({ logAudit: (...a: unknown[]) => mockLogAudit(...a) }));

const { billingDomain } = await import("@/http/domains/billing/index");
const BASE = "/api/org/org-1/billing";
const buildApp = (permissions?: string[]) =>
  buildTestApi(billingDomain, { basePath: BASE, ...(permissions ? { permissions } : {}) });

function selectReturns(rows: unknown[]) {
  const where = vi.fn().mockResolvedValue(rows);
  const from = vi.fn().mockReturnValue({ where });
  mockSelect.mockReturnValue({ from });
}

/** Queue one select chain per query, in call order. */
function selectSequence(...rowSets: unknown[][]) {
  for (const rows of rowSets) {
    const where = vi.fn().mockResolvedValue(rows);
    const from = vi.fn().mockReturnValue({ where });
    mockSelect.mockReturnValueOnce({ from });
  }
}

const orgRow = (complimentary: boolean) => [{ complimentary }];

/** The capacity envelope for an org that has never bought a slot. */
const noCapacity = {
  purchasable: true,
  termMonths: 24,
  priceUsd: 400,
  seats: 0,
  slots: [],
};

describe("Billing routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockActiveCapacitySeats.mockResolvedValue(0);
    mockListCapacitySlots.mockResolvedValue([]);
    mockOpenSourceProgram.mockResolvedValue(null);
    mockConnectedInstallations.mockResolvedValue([]);
    mockInsert.mockReturnValue({ values: vi.fn().mockResolvedValue(undefined) });
    mockUpdate.mockReturnValue({
      set: () => ({
        where: () => ({ returning: () => Promise.resolve([{ id: "handoff-1" }]) }),
      }),
    });
  });

  describe("GET /status", () => {
    it("returns a null subscription when none exists", async () => {
      selectSequence(orgRow(false), []);
      const res = await buildApp().request("/status");
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        complimentary: false,
        openSource: null,
        subscription: null,
        capacity: noCapacity,
      });
    });

    it("returns subscription summary fields", async () => {
      selectSequence(orgRow(false), [
        {
          status: "active",
          seatCount: 5,
          currentPeriodEnd: null,
          stripeCustomerId: "cus_1",
          stripeSubscriptionId: "sub_1",
        },
      ]);
      const res = await buildApp().request("/status");
      const body = await res.json();
      expect(body).toMatchObject({
        complimentary: false,
        subscription: { status: "active", seatCount: 5, stripeCustomerId: "cus_1" },
      });
    });

    it("hides an incomplete placeholder row as null subscription", async () => {
      selectSequence(orgRow(false), [
        {
          status: "incomplete",
          seatCount: 1,
          currentPeriodEnd: null,
          stripeCustomerId: "cus_placeholder",
          stripeSubscriptionId: null,
        },
      ]);
      const res = await buildApp().request("/status");
      expect((await res.json()).subscription).toBeNull();
    });

    it("returns trialing status when backed by a real Stripe subscription", async () => {
      selectSequence(orgRow(false), [
        {
          status: "trialing",
          seatCount: 2,
          currentPeriodEnd: "2027-01-10T00:00:00.000Z",
          stripeCustomerId: "cus_trial",
          stripeSubscriptionId: "sub_trial",
        },
      ]);
      const res = await buildApp().request("/status");
      expect((await res.json()).subscription).toEqual({
        status: "trialing",
        seatCount: 2,
        currentPeriodEnd: "2027-01-10T00:00:00.000Z",
        stripeCustomerId: "cus_trial",
      });
    });

    it("flags complimentary orgs", async () => {
      selectSequence(orgRow(true), []);
      const res = await buildApp().request("/status");
      expect(await res.json()).toEqual({
        complimentary: true,
        openSource: null,
        subscription: null,
        capacity: noCapacity,
      });
    });

    it("reports prepaid capacity seats and purchase history", async () => {
      const slot = {
        id: "slot-1",
        quantity: 2,
        status: "active",
        startsAt: "2026-08-01T00:00:00.000Z",
        expiresAt: "2028-08-01T00:00:00.000Z",
        termMonths: 24,
        amountPaidCents: 40000,
      };
      mockActiveCapacitySeats.mockResolvedValue(2);
      mockListCapacitySlots.mockResolvedValue([slot]);
      selectSequence(orgRow(false), []);

      const res = await buildApp().request("/status");
      expect(await res.json()).toEqual({
        complimentary: false,
        openSource: null,
        // Prepaid capacity with no subscription at all: the shape a slot-only
        // org returns, which clients must not read as "free".
        subscription: null,
        capacity: { ...noCapacity, seats: 2, slots: [slot] },
      });
    });

    it("reports capacity as unpurchasable when no one-time price is configured", async () => {
      mockCapacityPriceId.mockReturnValueOnce(null);
      selectSequence(orgRow(false), []);
      const res = await buildApp().request("/status");
      expect((await res.json()).capacity.purchasable).toBe(false);
    });
  });

  describe("POST /checkout", () => {
    it("rejects checkout for complimentary orgs", async () => {
      selectSequence(orgRow(true));
      const res = await buildApp().request("/checkout", { method: "POST" });
      expect(res.status).toBe(400);
      expect(mockCheckoutCreate).not.toHaveBeenCalled();
    });

    it("creates a customer + subscription row when none exists", async () => {
      selectSequence(orgRow(false), []);
      const values = vi.fn().mockResolvedValue(undefined);
      mockInsert.mockReturnValue({ values });
      mockCustomersCreate.mockResolvedValue({ id: "cus_new" });
      mockCheckoutCreate.mockResolvedValue({ id: "cs_test_1", url: "https://stripe/checkout" });

      const res = await buildApp().request("/checkout", { method: "POST" });
      expect(res.status).toBe(200);
      expect((await res.json()).url).toBe("https://stripe/checkout");
      expect(mockCustomersCreate).toHaveBeenCalled();
      expect(values).toHaveBeenCalledWith(
        expect.objectContaining({ stripeCustomerId: "cus_new", status: "incomplete" }),
      );
      expect(mockCheckoutCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          customer: "cus_new",
          mode: "subscription",
          subscription_data: { trial_period_days: 30 },
        }),
      );
    });

    it("reuses an existing customer id without creating a new one", async () => {
      selectSequence(orgRow(false), [
        { stripeCustomerId: "cus_existing", stripeSubscriptionId: null },
      ]);
      mockCheckoutCreate.mockResolvedValue({ id: "cs_test_1", url: "https://stripe/checkout2" });
      const res = await buildApp().request("/checkout", { method: "POST" });
      expect(res.status).toBe(200);
      expect(mockCustomersCreate).not.toHaveBeenCalled();
      expect(mockCheckoutCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          customer: "cus_existing",
          subscription_data: { trial_period_days: 30 },
        }),
      );
    });

    it("omits the trial when the org already had a subscription", async () => {
      selectSequence(orgRow(false), [
        {
          stripeCustomerId: "cus_returning",
          status: "canceled",
          stripeSubscriptionId: "sub_old",
        },
      ]);
      mockCheckoutCreate.mockResolvedValue({ id: "cs_test_1", url: "https://stripe/resub" });
      const res = await buildApp().request("/checkout", { method: "POST" });
      expect(res.status).toBe(200);
      const args = mockCheckoutCreate.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(args["subscription_data"]).toBeUndefined();
    });

    it("re-opens checkout on a placeholder row without inserting a second one", async () => {
      // An abandoned checkout leaves an "incomplete" row with no Stripe
      // subscription. Coming back to upgrade must reuse that row's customer,
      // not create another customer or row, and still grant the 30-day trial.
      selectSequence(orgRow(false), [
        { stripeCustomerId: "cus_placeholder", status: "incomplete", stripeSubscriptionId: null },
      ]);
      mockCheckoutCreate.mockResolvedValue({
        id: "cs_test_1",
        url: "https://stripe/checkout-again",
      });
      const values = vi.fn().mockResolvedValue(undefined);
      mockInsert.mockReturnValue({ values });
      const res = await buildApp().request("/checkout", { method: "POST" });
      expect(res.status).toBe(200);
      expect(mockCustomersCreate).not.toHaveBeenCalled();
      expect(values).not.toHaveBeenCalledWith(
        expect.objectContaining({ stripeCustomerId: expect.anything() }),
      );
      expect(values).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: "org-1",
          stripeCheckoutSessionId: "cs_test_1",
        }),
      );
      expect(mockCheckoutCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          customer: "cus_placeholder",
          subscription_data: { trial_period_days: 30 },
        }),
      );
    });

    it("sends adjustable seat quantity plus the metered chat price", async () => {
      selectSequence(orgRow(false), [{ stripeCustomerId: "cus_existing" }]);
      mockCheckoutCreate.mockResolvedValue({ id: "cs_test_1", url: "https://stripe/checkout3" });
      await buildApp().request("/checkout", { method: "POST" });
      expect(mockCheckoutCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          line_items: [
            {
              price: "price_123",
              quantity: 1,
              adjustable_quantity: { enabled: true, minimum: 1 },
            },
            { price: "price_chat" },
          ],
        }),
      );
    });

    it("adds CI's metered prices when they are configured", async () => {
      mockCiPriceIds.mockReturnValueOnce(["price_ci_vcpu", "price_ci_memory"]);
      selectSequence(orgRow(false), [{ stripeCustomerId: "cus_existing" }]);
      mockCheckoutCreate.mockResolvedValue({ id: "cs_test_1", url: "https://stripe/checkout5" });
      await buildApp().request("/checkout", { method: "POST" });
      const lineItems = mockCheckoutCreate.mock.calls[0]![0].line_items;
      expect(lineItems.slice(-2)).toEqual([
        { price: "price_ci_vcpu" },
        { price: "price_ci_memory" },
      ]);
    });

    it("adds the forge's metered storage price when it is configured", async () => {
      mockForgeStoragePriceId.mockReturnValueOnce("price_forge_storage");
      selectSequence(orgRow(false), [{ stripeCustomerId: "cus_existing" }]);
      mockCheckoutCreate.mockResolvedValue({ id: "cs_test_1", url: "https://stripe/checkout6" });
      await buildApp().request("/checkout", { method: "POST" });
      const lineItems = mockCheckoutCreate.mock.calls[0]![0].line_items;
      // Metered, so no quantity.
      expect(lineItems.at(-1)).toEqual({ price: "price_forge_storage" });
    });

    it("omits the chat line item when STRIPE_CHAT_PRICE_ID is unset", async () => {
      mockChatPriceId.mockReturnValueOnce(null);
      selectSequence(orgRow(false), [{ stripeCustomerId: "cus_existing" }]);
      mockCheckoutCreate.mockResolvedValue({ id: "cs_test_1", url: "https://stripe/checkout4" });
      await buildApp().request("/checkout", { method: "POST" });
      const args = mockCheckoutCreate.mock.calls[0]?.[0] as {
        line_items: Array<{ price: string }>;
      };
      expect(args.line_items).toHaveLength(1);
      expect(args.line_items[0]?.price).toBe("price_123");
    });

    it("returns 500 when Stripe yields no checkout url", async () => {
      selectSequence(orgRow(false), [{ stripeCustomerId: "cus_existing" }]);
      mockCheckoutCreate.mockResolvedValue({ id: "cs_test_1", url: null });
      const res = await buildApp().request("/checkout", { method: "POST" });
      expect(res.status).toBe(500);
    });

    it("stores the visitor id on the session and consent only on the handoff", async () => {
      selectSequence(orgRow(false), [{ stripeCustomerId: "cus_existing" }]);
      const values = vi.fn().mockResolvedValue(undefined);
      mockInsert.mockReturnValue({ values });
      mockCheckoutCreate.mockResolvedValue({ id: "cs_test_1", url: "https://stripe/checkout" });
      const anonymousId = `ra_${"ab".repeat(16)}`;
      const res = await buildApp().request("/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          measurement: { anonymousId, consentState: "denied" },
        }),
      });
      expect(res.status).toBe(200);
      const args = mockCheckoutCreate.mock.calls[0]?.[0] as { metadata: Record<string, string> };
      expect(args.metadata).toEqual({ organizationId: "org-1", revnu_anonymous_id: anonymousId });
      expect(args.metadata).not.toHaveProperty("consentState");
      expect(values).toHaveBeenCalledWith(
        expect.objectContaining({
          stripeCheckoutSessionId: "cs_test_1",
          anonymousId,
          consentState: "denied",
        }),
      );
    });

    it("still returns the checkout url when the handoff row cannot be saved", async () => {
      selectSequence(orgRow(false), [{ stripeCustomerId: "cus_existing" }]);
      mockInsert.mockReturnValue({ values: vi.fn().mockRejectedValue(new Error("db down")) });
      mockCheckoutCreate.mockResolvedValue({ id: "cs_test_1", url: "https://stripe/checkout" });
      const res = await buildApp().request("/checkout", { method: "POST" });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ url: "https://stripe/checkout" });
    });

    it("drops a visitor id that is not an opaque Revnu id", async () => {
      selectSequence(orgRow(false), [{ stripeCustomerId: "cus_existing" }]);
      mockCheckoutCreate.mockResolvedValue({ id: "cs_test_1", url: "https://stripe/checkout" });
      await buildApp().request("/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ measurement: { anonymousId: "user@example.com" } }),
      });
      const args = mockCheckoutCreate.mock.calls[0]?.[0] as { metadata: Record<string, string> };
      expect(args.metadata).toEqual({ organizationId: "org-1" });
    });
  });

  describe("POST /capacity/checkout", () => {
    const post = (body?: unknown) =>
      buildApp().request("/capacity/checkout", {
        method: "POST",
        ...(body === undefined
          ? {}
          : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      });

    it("rejects the purchase for complimentary orgs", async () => {
      selectSequence(orgRow(true));
      const res = await post();
      expect(res.status).toBe(400);
      expect(mockCheckoutCreate).not.toHaveBeenCalled();
    });

    it("returns 503 when no one-time capacity price is configured", async () => {
      mockCapacityPriceId.mockReturnValueOnce(null);
      selectSequence(orgRow(false));
      const res = await post();
      expect(res.status).toBe(503);
      expect(mockCheckoutCreate).not.toHaveBeenCalled();
    });

    it("opens a one-time payment session for one slot by default", async () => {
      selectSequence(orgRow(false), [{ stripeCustomerId: "cus_existing" }]);
      mockCheckoutCreate.mockResolvedValue({ id: "cs_capacity", url: "https://stripe/capacity" });

      const res = await post();
      expect(res.status).toBe(200);
      expect((await res.json()).url).toBe("https://stripe/capacity");
      expect(mockCheckoutCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          customer: "cus_existing",
          // `payment`, not `subscription`: a slot is bought outright.
          mode: "payment",
          invoice_creation: { enabled: true },
          allow_promotion_codes: true,
          metadata: { organizationId: "org-1", kind: "capacity_slot" },
          // Mirrored so charge.refunded can find the purchase.
          payment_intent_data: { metadata: { organizationId: "org-1", kind: "capacity_slot" } },
          line_items: [
            {
              price: "price_capacity",
              quantity: 1,
              adjustable_quantity: { enabled: true, minimum: 1, maximum: 25 },
            },
          ],
        }),
      );
    });

    it("passes a requested quantity through", async () => {
      selectSequence(orgRow(false), [{ stripeCustomerId: "cus_existing" }]);
      mockCheckoutCreate.mockResolvedValue({ id: "cs_capacity", url: "https://stripe/capacity" });
      await post({ quantity: 3 });
      const args = mockCheckoutCreate.mock.calls[0]?.[0] as {
        line_items: Array<{ quantity: number }>;
      };
      expect(args.line_items[0]?.quantity).toBe(3);
    });

    it.each([0, -1, 1.5, 26, "2"])("rejects the invalid quantity %p", async (quantity) => {
      selectSequence(orgRow(false));
      const res = await post({ quantity });
      expect(res.status).toBe(400);
      expect(mockCheckoutCreate).not.toHaveBeenCalled();
    });

    it("creates the Stripe customer when the org has never paid for anything", async () => {
      // A slot can be the org's first ever purchase, so the customer has to be
      // created here too, and it must be the same customer the monthly plan
      // would use, not a second one.
      selectSequence(orgRow(false), []);
      const values = vi.fn().mockResolvedValue(undefined);
      mockInsert.mockReturnValue({ values });
      mockCustomersCreate.mockResolvedValue({ id: "cus_new" });
      mockCheckoutCreate.mockResolvedValue({ id: "cs_capacity", url: "https://stripe/capacity" });

      const res = await post();
      expect(res.status).toBe(200);
      expect(values).toHaveBeenCalledWith(
        expect.objectContaining({ stripeCustomerId: "cus_new", status: "incomplete" }),
      );
      expect(mockCheckoutCreate).toHaveBeenCalledWith(
        expect.objectContaining({ customer: "cus_new" }),
      );
      expect(
        (mockCheckoutCreate.mock.calls[0]?.[0] as Record<string, unknown>)["subscription_data"],
      ).toBeUndefined();
    });

    it("returns 500 when Stripe yields no checkout url", async () => {
      selectSequence(orgRow(false), [{ stripeCustomerId: "cus_existing" }]);
      mockCheckoutCreate.mockResolvedValue({ id: "cs_test_1", url: null });
      expect((await post()).status).toBe(500);
    });

    it("keeps the visitor id off the payment intent", async () => {
      selectSequence(orgRow(false), [{ stripeCustomerId: "cus_existing" }]);
      mockCheckoutCreate.mockResolvedValue({ id: "cs_capacity", url: "https://stripe/capacity" });
      const anonymousId = `ra_${"cd".repeat(16)}`;
      const res = await post({
        quantity: 1,
        measurement: { anonymousId, consentState: "granted" },
      });
      expect(res.status).toBe(200);
      expect(mockCheckoutCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: {
            organizationId: "org-1",
            kind: "capacity_slot",
            revnu_anonymous_id: anonymousId,
          },
          payment_intent_data: { metadata: { organizationId: "org-1", kind: "capacity_slot" } },
        }),
      );
    });
  });

  describe("POST /measurement-consent", () => {
    it("refreshes unpaid checkouts for this visitor", async () => {
      const res = await buildApp().request("/measurement-consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          measurement: { anonymousId: `ra_${"ef".repeat(16)}`, consentState: "denied" },
        }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ updated: 1 });
      expect(mockUpdate).toHaveBeenCalled();
    });

    it("does nothing without a consent answer", async () => {
      const res = await buildApp().request("/measurement-consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ measurement: { anonymousId: `ra_${"ef".repeat(16)}` } }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ updated: 0 });
      expect(mockUpdate).not.toHaveBeenCalled();
    });

    it("rejects a caller who cannot change billing", async () => {
      const res = await buildApp([]).request("/measurement-consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          measurement: { anonymousId: `ra_${"ef".repeat(16)}`, consentState: "granted" },
        }),
      });
      expect(res.status).toBe(403);
    });
  });

  describe("open source plan", () => {
    const NOW = new Date("2026-12-01T00:00:00Z");
    const row = {
      status: "active",
      githubLogin: "acme",
      repositoryFullName: "acme/engine",
      stars: 4200,
      contributors: 130,
      license: "Apache-2.0",
      verifiedAt: NOW,
      checkedAt: NOW,
      endsAt: null,
      endReason: null,
    };
    const verify = (body: unknown, permissions?: string[]) =>
      buildApp(permissions).request("/open-source/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

    it("states the bars and offers only GitHub organisations to verify through", async () => {
      mockConnectedInstallations.mockResolvedValue([
        { installationId: 1, accountLogin: "acme", accountType: "Organization" },
        { installationId: 2, accountLogin: "someone", accountType: "User" },
        { installationId: 3, accountLogin: null, accountType: null },
      ]);
      const res = await buildApp().request("/open-source");
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        criteria: { minStars: 1000, minContributors: 25, activeWithinDays: 365, graceDays: 30 },
        program: null,
        githubAppConfigured: true,
        githubOrganizations: [
          { installationId: 1, login: "acme" },
          { installationId: 3, login: null },
        ],
      });
    });

    it("shows a live plan on the billing status", async () => {
      mockOpenSourceProgram.mockResolvedValue({ ...row, status: "ending", endsAt: NOW });
      selectSequence(orgRow(true), []);
      const res = await buildApp().request("/status");
      expect((await res.json()).openSource).toEqual({
        status: "ending",
        githubLogin: "acme",
        endsAt: "2026-12-01T00:00:00.000Z",
      });
    });

    it("leaves an ended plan off the billing status", async () => {
      mockOpenSourceProgram.mockResolvedValue({ ...row, status: "ended", endsAt: NOW });
      selectSequence(orgRow(false), []);
      const res = await buildApp().request("/status");
      expect((await res.json()).openSource).toBeNull();
    });

    it("grants, answers the plan and records who did it", async () => {
      mockVerifyOpenSource.mockResolvedValue({
        kind: "granted",
        login: "acme",
        program: row,
        repositories: [
          {
            fullName: "acme/engine",
            private: false,
            fork: false,
            archived: false,
            stars: 4200,
            contributors: 130,
            license: "Apache-2.0",
            pushedAt: "2026-11-20T00:00:00Z",
            shortfalls: [],
          },
        ],
      });
      const res = await verify({ installationId: 7 });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({
        granted: true,
        githubLogin: "acme",
        program: { status: "active", repository: { fullName: "acme/engine", stars: 4200 } },
        repositories: [{ fullName: "acme/engine", shortfalls: [] }],
      });
      expect(body.repositories[0]).not.toHaveProperty("private");
      expect(mockVerifyOpenSource).toHaveBeenCalledWith({
        organizationId: "org-1",
        userId: "user-1",
        installationId: 7,
      });
      expect(mockLogAudit).toHaveBeenCalledWith(
        expect.objectContaining({ action: "open_source_plan.grant", organizationId: "org-1" }),
      );
    });

    it("answers 200 with what each repository missed when none qualifies", async () => {
      mockVerifyOpenSource.mockResolvedValue({
        kind: "ineligible",
        login: "acme",
        repositories: [
          {
            fullName: "acme/list",
            private: false,
            fork: false,
            archived: false,
            stars: 9000,
            contributors: 3,
            license: "CC0-1.0",
            pushedAt: null,
            shortfalls: ["license", "contributors", "inactive"],
          },
        ],
      });
      const res = await verify({ installationId: 7 });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        granted: false,
        program: null,
        repositories: [{ shortfalls: ["license", "contributors", "inactive"] }],
      });
      expect(mockLogAudit).not.toHaveBeenCalled();
    });

    it("words each refusal with its status", async () => {
      const cases: Array<[unknown, number, RegExp]> = [
        [{ kind: "not_connected" }, 404, /not connected/],
        [{ kind: "uninstalled" }, 400, /no longer installed/],
        [{ kind: "not_organization", login: "someone" }, 400, /personal GitHub account/],
        [{ kind: "taken", login: "acme" }, 409, /another organization/],
      ];
      for (const [outcome, status, error] of cases) {
        mockVerifyOpenSource.mockResolvedValueOnce(outcome);
        const res = await verify({ installationId: 7 });
        expect(res.status).toBe(status);
        expect((await res.json()).error).toMatch(error);
      }
    });

    it("answers 503 when GitHub cannot be asked or no app is configured", async () => {
      const { GithubUnavailableError } =
        await import("@infrawrench/server-core/open-source/program");
      mockVerifyOpenSource.mockRejectedValueOnce(new GithubUnavailableError("down"));
      expect((await verify({ installationId: 7 })).status).toBe(503);
      mockGithubConfigured.mockReturnValueOnce(false);
      expect((await verify({ installationId: 7 })).status).toBe(503);
    });

    it("refuses a bad body and a caller who cannot change billing", async () => {
      expect((await verify({ installationId: "7" })).status).toBe(400);
      expect((await verify({ installationId: 0 })).status).toBe(400);
      expect((await verify({ installationId: 7 }, ["billing:read"])).status).toBe(403);
      expect(mockVerifyOpenSource).not.toHaveBeenCalled();
    });
  });

  describe("POST /portal", () => {
    it("returns 404 when no subscription exists", async () => {
      selectReturns([]);
      const res = await buildApp().request("/portal", { method: "POST" });
      expect(res.status).toBe(404);
    });

    it("creates a billing portal session", async () => {
      selectReturns([{ stripeCustomerId: "cus_x" }]);
      mockPortalCreate.mockResolvedValue({ url: "https://stripe/portal" });
      const res = await buildApp().request("/portal", { method: "POST" });
      expect(res.status).toBe(200);
      expect((await res.json()).url).toBe("https://stripe/portal");
      expect(mockPortalCreate).toHaveBeenCalledWith(expect.objectContaining({ customer: "cus_x" }));
    });
  });
});
