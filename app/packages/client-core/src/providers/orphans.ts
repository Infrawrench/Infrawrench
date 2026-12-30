import type {
  IdleFindingAction,
  IdleMetricEvidence,
  IdleSavingsEstimate,
} from "./idle-findings.js";
import type { FindingRemediation } from "./remediation.js";

/** Best-effort spend attributed to one flagged resource. */
export interface OrphanCostAnnotation {
  /** Spend over the trailing cost window, in `currency`. */
  amount: number;
  /** ISO 4217 code, e.g. "USD". */
  currency: string;
}

/**
 * Who owns a resource, in the compact form other features embed: a flagged
 * orphan row, an expiry item, an alert body.
 *
 * It lives here rather than in client-core (where the rest of the ownership
 * feature lives) for the same reason `OrphanCostAnnotation` does: this file
 * defines the shape hosts annotate, and client-core's plugin-base import is
 * type-only, so the dependency can only point this way. `client-core/ownership`
 * re-exports the name: there is one definition, not two.
 *
 * Note what an annotation means: it is only present when somebody can be
 * *named*. A resource with a recorded purpose but no owner annotates as null,
 * because the question the orphan finder asks is "who do I tell?".
 */
export interface ResourceOwnerAnnotation {
  /** Set when a routable org member owns it; null for a free-text owner. */
  userId: string | null;
  /** The name to print: the member's name, else the free-text owner. */
  displayName: string;
  /** True when `displayName` is free text, i.e. nobody to route an alert to. */
  isLabel: boolean;
  /** Link to the ticket that authorized the resource, when recorded. */
  ticketUrl: string | null;
  /** What the resource is for, when recorded. */
  purpose: string | null;
}

export interface OrphanedResource {
  /** Infrawrench resource id. */
  id: string;
  pluginId: string;
  resourceTypeId: string;
  /** Display name of the resource type, e.g. "EBS Volume". */
  resourceTypeName: string;
  displayName: string;
  /** Provider-native id, when known. */
  externalId: string | null;
  /** Plugin-authored explanation, e.g. "Volume is not attached to any Droplet". */
  reason: string;
  /**
   * Trailing spend matched against the org's collected cost rows, or null
   * when no per-resource cost rows exist for it (most providers), and always
   * null when `costBasis` is `"unavailable"`. The flag itself never depends on
   * cost data.
   */
  cost: OrphanCostAnnotation | null;
  /**
   * Who to talk to about this row, or null when nobody has claimed it.
   *
   * Layered on afterwards by hosts that store ownership, exactly like `cost`:
   * `collectOrphanGroups` is pure over plugin rules and always emits null here.
   * A null owner is the finder's most actionable output: it is the set of
   * waste that has no one to send a list to.
   */
  owner: ResourceOwnerAnnotation | null;
  /** Last time this resource's state was synced from the provider, if ever. */
  lastSyncedAt: string | null;
  /**
   * Ready-to-run commands from the owning plugin's `remediationCommands`,
   * plus a Terraform hint when a host knows the resource is IaC-managed.
   * Optional only for responses from hosts that predate it; every current
   * host sets it, with empty `commands` when the plugin has none.
   */
  remediation?: FindingRemediation;
  /**
   * Present when a metric-based idle rule (`manifest.idleFindings`) flagged
   * the row rather than the type's `orphanRule`: the rule, the evidence it
   * judged and when. Absent on every orphan-rule row and on local-mode scans.
   */
  idle?: OrphanIdleDetail;
  /**
   * Monthly figure at the provider's published list price, for rows a plugin
   * could price. Surfaces show it, labelled as an estimate, only when `cost`
   * (real billed spend for the resource) is null.
   */
  estimate?: IdleSavingsEstimate | null;
}

/** Why an idle rule flagged a row; see {@link OrphanedResource.idle}. */
export interface OrphanIdleDetail {
  /** The plugin's rule id (`nat-gateway`). */
  ruleId: string;
  /** Globally unique `pluginId:ruleId`, the key the org's settings use. */
  ruleKey: string;
  /** "Idle NAT gateway". */
  ruleLabel: string;
  /** What acting on it means; only `remove` is offered as a removal pull request. */
  action: IdleFindingAction;
  /** Days of metrics the verdict covers. */
  lookbackDays: number;
  evidence: IdleMetricEvidence[];
  /** First collection that flagged it (ISO). */
  detectedAt: string;
  /** Latest collection that confirmed it (ISO). */
  evaluatedAt: string;
  /**
   * False when the subject is not a synced resource (a Datadog custom
   * metric): `id` is then a finding id, there is no detail page to open and
   * nothing for a pull request to remove.
   */
  hasResource: boolean;
}

export interface OrphanAccountGroup {
  accountId: string;
  accountName: string;
  pluginId: string;
  /** Plugin display name, e.g. "DigitalOcean". */
  pluginName: string;
  resources: OrphanedResource[];
}

/**
 * Whether the `cost` column means anything on this surface.
 *
 * - `"billing"`: the host tried to match each flagged resource against
 *   collected per-resource billing rows. A null `cost` means nothing matched.
 * - `"unavailable"`: the host has no billing data at all (local mode, which
 *   never talks to the cost warehouse), so every `cost` is null and the column
 *   carries no information. Surfaces drop it rather than print a row of
 *   dashes, and must never render it as zero.
 *
 * Absent is equivalent to `"billing"`: the cloud aggregate predates the field
 * and always attempts a match. The web API deliberately does not emit it:
 * it is a local-mode signal, so the HTTP response shape is unchanged.
 */
export type OrphanCostBasis = "billing" | "unavailable";

export interface OrphanListResponse {
  /** Groups sorted by account name; empty when nothing is flagged. */
  accounts: OrphanAccountGroup[];
  /** Total flagged resources across all groups. */
  totalCount: number;
  /**
   * Flagged resources with no owner annotation: the "nobody to ask" count.
   *
   * Always equal to `totalCount` on a host that stores no ownership (local
   * mode), which is honest: it has no ownership data, so it knows of no owner.
   * Surfaces should read it as "unattributed", not as "unowned in the cloud".
   */
  unownedCount: number;
  /** Days of trailing spend the cost annotations cover; 0 when there are none. */
  costWindowDays: number;
  /** See {@link OrphanCostBasis}. */
  costBasis?: OrphanCostBasis;
  generatedAt: string;
}
