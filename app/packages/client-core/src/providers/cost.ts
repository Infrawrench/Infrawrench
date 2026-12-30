import type { FocusCapabilityDeclaration } from "./focus.js";

/** Declares that this plugin can report actual spend for an account. */
export interface CostCapabilityDeclaration {
  /**
   * Dimensions this provider can break costs down by. `provider` and
   * `account` always exist (the host derives them from the account row)
   * so only finer-grained dimensions are declared here. Omit `resource` for
   * providers where per-resource rows would explode cardinality.
   */
  dimensions: Array<"service" | "region" | "resource" | "tag">;
  /**
   * How many days of history `fetchCostData` can return. Bounds the host's
   * initial backfill. Defaults to 365.
   */
  maxHistoryDays?: number;
  /**
   * Providers restate recent costs after the fact (late-arriving usage,
   * credits). The host re-fetches this trailing window on every incremental
   * collection so restatements are absorbed. Defaults to 3.
   */
  restatementDays?: number;
  /**
   * True when amounts are period-native (invoice/billing-cycle totals dated
   * to period boundaries) rather than true daily costs. The host surfaces
   * this so daily-binned charts can label the series as monthly-native.
   */
  periodNative?: boolean;
  /**
   * True when this provider's rows carry a meaningful {@link CostRow.chargeType}:
   * that is, the plugin can tell usage apart from a credit, a tax line, a
   * refund, or the purchase of a commitment.
   *
   * Declaring it false (the default) is not a claim that the provider only ever
   * bills usage; it is a claim that *this plugin cannot tell*, so every row it
   * writes is recorded as `usage`. The host uses the flag to decide whether
   * "Charge type" is worth offering as a breakdown for an org, rather than
   * showing a picker whose every value but one is permanently empty.
   */
  chargeTypes?: boolean;
  /**
   * True when this provider reports an amortized amount distinct from the cash
   * amount: the up-front fee of a reservation, savings plan, or committed-use
   * discount spread across the term it buys, rather than landed whole on the
   * day it was charged.
   *
   * Defaults to false, and false means {@link CostRow.amortizedAmount} is never
   * set, so amortized queries fall back to the cash amount for this provider.
   * The host gates the amortized view on at least one connected account
   * declaring this: without the flag the view would look like a second opinion
   * on the same numbers, when it is in fact the same numbers.
   */
  amortization?: boolean;
  /**
   * True when this provider reports {@link CostRow.blendedAmount}: each
   * commitment's discount spread evenly across all the usage it was eligible
   * to cover, instead of landing on whichever rows the provider applied it
   * to. See `cost-blending.ts` for the arithmetic every plugin shares.
   *
   * Defaults to false, and false means blended queries fall back to the
   * amortized amount (and through it to cash) for this provider. The host
   * offers the blended view only when at least one connected account
   * declares this, for the same reason it gates the amortized view.
   */
  blending?: boolean;
  /**
   * True when this plugin *derives* its amounts rather than reading billed
   * spend from the provider. Two shapes qualify: inventory × a rate card (the
   * provider has no billing API at all, so the only available number is "what
   * these resources list for"), and usage × published list prices (the provider
   * meters consumption but never prices it).
   *
   * Defaults to false, which means the amounts came from the provider's own
   * billing data and can be reconciled against an invoice line for line.
   *
   * Declaring it matters because an estimate is wrong in three specific,
   * one-directional ways, and a user who compares it to an invoice will find
   * the gap before they find the explanation:
   *
   * - It under-reports anything that existed for part of the period and was
   *   then deleted. Inventory is a snapshot of what is there now; a machine
   *   that ran for three weeks and was destroyed on the 22nd is simply not in
   *   it, and the three weeks it cost are missing from the total.
   * - It prices everything at list. Negotiated rates, volume tiers, committed
   *   spend and sustained-use discounts all make the real bill lower, and
   *   support plans, egress and add-ons make it higher.
   * - It cannot represent anything that is not a resource: credits, refunds,
   *   tax, and one-off charges have no inventory to hang off, so they never
   *   appear at all.
   *
   * The host surfaces this next to the collection notices wherever an
   * estimating account is in scope, so the number is labelled before it is
   * trusted.
   */
  estimated?: boolean;
  /**
   * How this provider's services map onto the FOCUS service taxonomy, for
   * FOCUS-schema cost exports. Optional: a plugin that omits it still exports,
   * with the host's generic keyword classification (`classifyFocusService`)
   * and `Other` for anything that matches nothing. See `./focus.ts`.
   */
  focus?: FocusCapabilityDeclaration;
}

/**
 * What a cost row *is*, as opposed to what it costs.
 *
 * Every provider bills more than consumption, and totalling those lines
 * together is how a month reads as flat while the underlying usage doubled: a
 * $60k reservation purchase and $60k of credits cancel out, a refund looks like
 * negative usage, tax inflates every service breakdown. Splitting the rows by
 * what kind of charge they are is what makes each of those visible.
 *
 * - `usage`: consumption billed at whatever rate applied. The default, and
 *   what every row without a charge type is.
 * - `commitment_covered_usage`: consumption a reservation, savings plan or
 *   committed-use discount covered. Still consumption, which is why it is not
 *   `commitment_discount`; but distinguishable from on-demand consumption,
 *   which is what makes coverage measurable.
 *
 *   **This is the member coverage is computed from, and it exists because
 *   {@link CostRow.commitmentId} is not universally available.** AWS can say
 *   *that* an hour was RI- or SP-covered (`RECORD_TYPE`) but not *which*
 *   commitment covered it: `SAVINGS_PLAN_ARN` and `RESERVATION_ID` are
 *   filter-only dimensions in Cost Explorer and cannot be grouped by. Azure
 *   can say which (`BenefitId`) but only on EA/MCA agreements. A coverage
 *   ratio that depended on the id would therefore read 0% on AWS forever and
 *   0% on Azure pay-as-you-go: worse than saying "unavailable". Stamping the
 *   charge type costs neither provider an extra call, and the host's coverage
 *   numerator counts a row that carries *either* signal (without
 *   double-counting one that carries both).
 *
 *   Note what this member does **not** claim: nothing about the rate, and
 *   nothing about which holding. A plugin that knows the holding sets
 *   `commitmentId` as well: the two are complementary, not alternatives.
 *
 *   Set `amortizedAmount` on these rows wherever the provider reports one.
 *   Both AWS and Azure price covered usage at zero on the cash basis (an RI's
 *   `UnblendedRate` is zero; Azure's `EffectivePrice` in `ActualCost` is
 *   zero), because the money left the account when the commitment was bought.
 *   Cash-basis covered spend is therefore structurally zero, and the amortized
 *   amount is the only honest number for these rows.
 * - `commitment_fee`: buying a commitment: a reservation's up-front payment,
 *   a savings plan's recurring fee, a committed-use contract. Cash out the door
 *   on one day for capacity spanning months, which is exactly the row
 *   {@link CostRow.amortizedAmount} exists to re-date.
 * - `commitment_discount`: the (negative) line a provider writes when a
 *   commitment covers usage that would otherwise have been billed on demand.
 *   Distinct from `commitment_covered_usage`: the discount is the offsetting
 *   line, the covered usage is the consumption it offsets. A provider that
 *   writes both (AWS Savings Plans) produces one of each; a provider whose
 *   discount is baked into the rate (AWS Reserved Instances) produces only the
 *   covered-usage row.
 * - `credit`: promotional or negotiated credit applied against the bill.
 * - `tax`: VAT, sales tax, and the like, billed separately from the service.
 * - `refund`: money returned for a past charge.
 * - `adjustment`: a billing correction that is none of the above.
 * - `support`: a support plan or contract, usually priced off the rest of the
 *   bill rather than off any one service.
 * - `other`: the provider distinguishes a category this union does not. Better
 *   than silently filing it under `usage`, which would overstate consumption.
 */
export type CostChargeType =
  | "usage"
  | "commitment_covered_usage"
  | "commitment_fee"
  | "commitment_discount"
  | "credit"
  | "tax"
  | "refund"
  | "adjustment"
  | "support"
  | "other";

/**
 * Commitment inventory.
 *
 * A commitment is capacity bought ahead of use: an AWS Reserved Instance or
 * Savings Plan, a GCP committed-use discount, an Azure reservation. They are
 * the largest single lever on a big cloud bill, and they are invisible in a
 * spend graph: the purchase is one spike, the discount is a slightly lower
 * slope, and whether the thing is paying for itself is a question no daily
 * total answers. This contract makes the holdings themselves first-class:
 * a plugin that can list them declares `commitments` on its manifest and
 * implements {@link fetchCommitments}; the host stores the
 * records and joins them against cost rows via {@link CostRow.commitmentId}.
 *
 * The cardinal rule of every field below: **omit, never substitute**. A
 * missing amount renders as "not reported"; a zero renders as "free"; and one
 * of those two ends up in a finance review. Providers differ wildly in what
 * they report (Azure's list API returns no purchase price at all, GCP's
 * returns no money of any kind), and inventing a number to fill the gap is
 * strictly worse than the gap.
 */

/**
 * What was bought.
 *
 * - `reservation`: capacity for a specific resource shape (EC2/RDS RIs,
 *   Azure reservations). Usually scoped to an instance family and often a
 *   region or zone.
 * - `savings_plan`: a spend commitment ("$X/hour of compute, whatever it
 *   runs on") rather than a capacity one. AWS Savings Plans.
 * - `committed_use`: GCP's contract form: committed *units* of resource
 *   (vCPUs, GB of memory) in a region for a term.
 */
export type CommitmentKind = "reservation" | "savings_plan" | "committed_use";

/**
 * Normalized lifecycle state. Providers each have a zoo of states
 * (payment-pending, retired, queued-deleted, Split, Merged, CANCELLED…);
 * three answers cover every question a reader actually asks.
 *
 * Normalization rules, chosen so mistakes understate rather than overstate
 * holdings:
 * - payment-failed / queued-deleted / cancelled → `expired` (the discount is
 *   not being applied, whatever the provider's word for it).
 * - pending-return → `active` (the provider is still applying the discount
 *   until the return settles).
 * - any state a plugin does not recognise → `expired`. A future provider
 *   state mapped to `active` would inflate the org's apparent coverage; the
 *   same state mapped to `expired` merely hides a commitment until the
 *   mapping is taught about it.
 */
export type CommitmentState = "active" | "expired" | "queued";

/**
 * How the commitment is paid for. `all_upfront` / `partial_upfront` /
 * `no_upfront` are the AWS trichotomy; `monthly` is Azure's billing-plan
 * form (the whole price in monthly installments: distinct from
 * `no_upfront`, which is pay-per-use-hour at the discounted rate).
 */
export type CommitmentPaymentOption = "all_upfront" | "partial_upfront" | "no_upfront" | "monthly";

/**
 * Forward-looking cost estimation.
 *
 * `fetchCostData` above reports what a provider *has* billed. `estimateCost`
 * answers the other question (what a given configuration *would* cost per
 * month) from the same per-region rate data the plugin already fetches for
 * its size pickers. One implementation feeds every surface that asks the
 * question: the live figure in the create form, the "+$340/month" delta on an
 * edit, the standing estimate on a resource's detail page, and the projected
 * spend change in the weekly digest.
 *
 * Estimates are quotes, not invoices. A plugin that cannot price a
 * configuration returns `null` rather than a plausible number, and one that
 * can price only part of it prices that part and says so: see
 * {@link CostEstimate.partial}.
 */

/**
 * One priced component of a {@link CostEstimate}. Line items are what make an
 * estimate checkable: a single total invites "where did that come from", and
 * the answer has to be in the estimate rather than in the provider's
 * calculator.
 */
export interface CostEstimateLineItem {
  /** What is being charged, e.g. `"Compute (e2-standard-2)"` or `"Boot disk"`. */
  label: string;
  /** This component's monthly contribution, in the estimate's currency. */
  monthlyAmount: number;
  /**
   * How the figure was reached, in units the user already sees in the form:
   * `"730 h × $0.0335/h"`, `"50 GB × $0.10/GB-month"`, `"3 nodes × $24.82"`.
   * Never a bare rate the user would have to look up to interpret.
   */
  detail?: string;
  /** Consumption backing the amount, e.g. `50` with `unit: "GB"`. */
  quantity?: number;
  /** Unit for `quantity`, e.g. `"GB"`, `"nodes"`, `"vCPU"`. */
  unit?: string;
}

/**
 * A monthly cost estimate for one resource configuration.
 *
 * `monthlyAmount` is always the sum of `lineItems`: hosts render the total
 * and the breakdown from the same object, so the two cannot disagree. Build
 * one with {@link buildCostEstimate} rather than by hand and that stays true.
 */
export interface CostEstimate {
  /** Total monthly cost, the sum of `lineItems`, in `currency`. */
  monthlyAmount: number;
  /** ISO 4217 currency code. Providers that publish list prices in USD say `"USD"`. */
  currency: string;
  /** The components of `monthlyAmount`, largest first. Never empty. */
  lineItems: CostEstimateLineItem[];
  /**
   * True when a component of the resource is known to exist but could not be
   * priced: an unknown SKU, a rate the provider does not publish, a boot disk
   * whose size is not among the fields the caller passed. The total is then a
   * floor, and hosts label it as one. Omit it (rather than setting `false`)
   * when the estimate covers everything the plugin knows to charge for.
   */
  partial?: boolean;
  /**
   * Caveats worth showing under the breakdown: "excludes egress",
   * "on-demand rate; a reservation would be cheaper", "storage billed
   * separately". Short sentences, not paragraphs.
   */
  notes?: string[];
}
