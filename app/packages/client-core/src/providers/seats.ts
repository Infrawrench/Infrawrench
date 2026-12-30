/**
 * SaaS seats: the per-person licences a provider bills every month whether
 * or not anybody uses them (a Copilot seat, a Cursor seat, a GitLab billable
 * member, an Okta user).
 *
 * The savings finder's cloud passes look at resources; this looks at people.
 * The plugin owns the provider half: who holds a seat, what it costs, and the
 * *evidence* of when it was last used. The host owns everything generic: the
 * schedule (a daily poller pass stores the inventory), the findings (inactive
 * for the org's N days, the same person paying twice across tools, a cheaper
 * tier), realized savings and the digest line.
 *
 * Two honesty rules every implementation must keep, because the feature is
 * only worth anything if a flagged seat really is idle:
 *
 * 1. **Absent evidence is `basis: "none"`, never an old date.** A provider that
 *    reports no activity at all yields a seat the host lists as "activity
 *    unknown" and never flags as inactive, however long it has been held.
 * 2. **Never invent a price.** `price.source` says where the figure came from;
 *    a list-price estimate is labelled as one, and a seat with no defensible
 *    figure carries `price: null` (counted, not summed).
 */

/**
 * How the plugin knows when the seat was last used.
 *
 * - `last-activity`: the provider reports the last time the member used the
 *   product itself (Copilot's `last_activity_at`, GitLab's
 *   `last_activity_on`). The strongest evidence.
 * - `last-login`: the provider reports the last sign-in only. Signing in is
 *   weaker evidence than using, but an account nobody signed in to is idle.
 * - `usage-window`: the provider reports usage per day over a bounded window
 *   (`windowDays`); `lastActiveAt` is the latest day with usage in it, and
 *   null means none inside the window, which only proves inactivity for
 *   `windowDays`, not longer.
 * - `none`: the provider reports no activity for this seat. Never flagged.
 */
export type SeatActivityBasis = "last-activity" | "last-login" | "usage-window" | "none";

/**
 * Where a seat price came from.
 *
 * - `billing`: the provider's bill or subscription for this account.
 * - `catalog`: the provider's own price API for this plan.
 * - `configured`: a price the user entered on the account (the Cursor
 *   credential fields), for providers that report none.
 * - `list-price`: the provider's published list price, as an estimate.
 *   Negotiated and annual prices differ; surfaces label it.
 */
export type SeatPriceSource = "billing" | "catalog" | "configured" | "list-price";

export interface SeatPrice {
  /** Per seat per month. */
  monthly: number;
  /** ISO 4217. */
  currency: string;
  source: SeatPriceSource;
  /** Where a list price was read and when, e.g. "github.com/features/copilot/plans, 2026-10". */
  note?: string;
}

/**
 * What kind of tool the seat is for. Two seats held by one person in the
 * same category on different tools (Copilot and Cursor, GitHub and GitLab)
 * are a duplicate finding; `other` never is, because two unrelated tools
 * are not a duplicate.
 */
export type SeatCategory = "ai-coding" | "ai-assistant" | "source-control" | "identity" | "other";

/** A cheaper tier the plugin can justify from what it sees. */
export interface SeatDowngrade {
  /** The provider's name for the cheaper tier, e.g. "Copilot Business". */
  seatType: string;
  price: SeatPrice;
  /** Why the cheaper tier would do, from evidence: "No premium requests in 30 days". */
  reason: string;
}
