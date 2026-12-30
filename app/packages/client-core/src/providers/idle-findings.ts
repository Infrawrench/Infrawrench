/**
 * Idle resource findings: the metric-based half of the savings finder.
 *
 * `orphanRule` answers "is this resource wasted?" from fields the lister
 * already stored: an unattached volume, an unassociated address. Some waste
 * only shows in how a resource is *used*: a NAT gateway nobody routes
 * through, a load balancer with no requests, a cache with no connections, a
 * DynamoDB table paying for capacity it never consumes. Those need the
 * provider's metrics over a window, which needs credentials, which is why
 * this is a separate, credentialed capability rather than another orphan
 * condition.
 *
 * The split follows `quotas` and `seats`:
 *
 * - **The plugin owns the provider half.** It declares its rules
 *   (`manifest.idleFindings`), reads the metrics through
 *   `fetchIdleFindings`, judges each resource against the
 *   thresholds the host hands it, and prices what it flags.
 * - **The host owns everything generic.** A daily poller pass stores the
 *   result per account, the org's settings (lookback window, per-rule
 *   switches and threshold overrides) are passed in on every read, and the
 *   stored findings join the orphan feed so every savings surface (the list,
 *   issue filing, GitHub, the digest, mobile, the CLI) shows them without
 *   learning a new shape.
 *
 * Three honesty rules every implementation keeps, because a flagged resource
 * is one somebody may delete:
 *
 * 1. **No data is not zero.** A resource whose metrics came back empty for
 *    the whole window is only flagged when the provider documents that the
 *    metric is not published while there is no activity (the ELB family says
 *    so in as many words); otherwise it is skipped. Evidence values are
 *    `null` when unknown, never `0`.
 * 2. **Every flag carries its evidence.** The metric, the statistic, the
 *    value over the window and the threshold it was judged against, so the
 *    person reading the finding can check the claim before acting on it.
 * 3. **Never invent a price.** `estimate.basis` says where the figure came
 *    from: `"list-price"` is the provider's published rate for the resource's
 *    configuration, labelled as an estimate everywhere it renders, and a
 *    finding with no defensible figure carries `estimate: null` (counted, not
 *    summed). Hosts prefer the org's real billed spend for the resource when
 *    the cost data carries resource ids.
 */

/** What a threshold or an evidence value counts. Drives formatting only. */
export type IdleValueUnit = "count" | "bytes" | "percent" | "days";

/** The aggregation a piece of evidence was read with, over the whole window. */
export type IdleEvidenceStatistic = "sum" | "max" | "average" | "min" | "count";

/**
 * What acting on a finding means, which decides what a host may offer:
 *
 * - `remove`: the resource can go (a removal pull request is offered when
 *   Terraform manages it).
 * - `reconfigure`: keep the resource, change how it is billed (a provisioned
 *   table to on-demand). Never offered as a removal.
 * - `stop`: pause it, keep its data (a database).
 */
export type IdleFindingAction = "remove" | "reconfigure" | "stop";

/** One metric reading behind a finding. */
export interface IdleMetricEvidence {
  /** Provider metric name (`BytesOutToDestination`). */
  metric: string;
  /** Plain label ("Bytes sent to the internet"). */
  label: string;
  statistic: IdleEvidenceStatistic;
  /** The value over the whole window; null when the provider had no data. */
  value: number | null;
  unit: IdleValueUnit;
  /** The bound it was judged against, when it was one of the deciding readings. */
  threshold?: number | null;
  /** Which side of the threshold flags: `atMost` (value ≤ threshold) is the idle side. */
  comparison?: "atMost" | "atLeast";
}

/** Monthly figure a finding would save. */
export interface IdleSavingsEstimate {
  monthlyAmount: number;
  /** ISO 4217. */
  currency: string;
  /** `list-price`: the provider's published rate for this configuration. */
  basis: "list-price";
  /** Caveat shown beside the figure ("node hours only; data transfer excluded"). */
  note?: string;
}
