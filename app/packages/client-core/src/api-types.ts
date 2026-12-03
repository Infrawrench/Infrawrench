/**
 * Shared HTTP wire-format types for the Infrawrench Cloud API.
 *
 * These mirror the shapes produced by the server routes, the HttpApi domains
 * under `app/packages/web/src/http/domains/*` (whose endpoint schemas are the
 * OpenAPI document).
 *
 * They live here rather than in `@infrawrench/ui` because mobile doesn't
 * depend on that package, and every client that talks to the cloud API has to
 * describe the same bytes. `@infrawrench/ui` re-exports the whole module, so
 * web and desktop keep importing them from there.
 *
 * If you change a response shape on the server, update the corresponding type
 * here too (and the response schema in the route's
 * `api-contract/src/domains/<name>.ts`, which `respond` checks route tests
 * against).
 */

import type { AttachTarget, PeerPaneSchema, ShowcaseField } from "@infrawrench/plugin-base";
import type { OpenSourceProgramStatus, OpenSourceShortfall } from "./open-source";

/**
 * Full account row as returned by `GET /api/org/:orgId/accounts`.
 *
 * `bastionId` is `null` when the account egresses directly; a uuid when it
 * routes through a bastion. `createdAt` is an ISO-8601 timestamp.
 */
export interface Account {
  id: string;
  pluginId: string;
  displayName: string;
  bastionId?: string | null;
  createdAt: string;
  /**
   * Provider OAuth connection state. `null` (or absent, from an older server)
   * means the credentials were pasted; `connected` means "Connect with X"
   * issued them and the host refreshes the token; `reconnect_required` means
   * the provider revoked or expired the grant and the user must reconnect.
   */
  oauthStatus?: AccountOAuthStatus | null;
  /**
   * The apps this connection is for, as product ids. `null` (or absent, from
   * an older server) means every app the plugin offers. Plain strings, so an
   * app a newer server adds does not fail an older client; read them with
   * `accountServesProduct` / `accountSyncsResources`.
   */
  products?: readonly string[] | null;
}

/** See {@link Account.oauthStatus}. */
export type AccountOAuthStatus = "connected" | "reconnect_required";

/**
 * Minimal account entry used by pickers (Add Account modal, Connect Through
 * Jumpbox, etc.) that only need to render a name + plugin badge.
 */
export type AccountListItem = Pick<
  Account,
  "id" | "pluginId" | "displayName" | "oauthStatus" | "products"
>;

/**
 * A dashboard entry as returned by `GET /api/org/:orgId/dashboards` and
 * `POST /api/org/:orgId/dashboards`.
 */
export interface Dashboard {
  id: string;
  name: string;
  /** The organization default (the final fallback; cannot be deleted). */
  isDefault: boolean;
  /**
   * The dashboard *this caller* lands on: their own default, else their
   * role's, else the org default (see `dashboard-defaults.ts`). Only the list
   * route sets it; absent from older servers and from create responses.
   */
  isResolvedDefault?: boolean;
}

/** A resource pinned onto a dashboard, with its grid placement (`DashboardPin`). */
export interface DashboardPin {
  pinId: string;
  resourceId: string;
  gridX: number;
  gridY: number;
  gridW: number;
  gridH: number;
}

/**
 * A workflow pinned onto a dashboard (`DashboardWorkflowPin`). Unlike resource
 * pins, which need a live provider probe, the card's whole contents are
 * DB-only server-side, so they arrive inline with the dashboard.
 */
export interface DashboardWorkflowPin {
  pinId: string;
  workflowId: string;
  gridX: number;
  name: string;
  lastRunAt: string | null;
  lastStatus: string | null;
  metrics: Array<{ key: string; label: string; unit: string | null; value: unknown }>;
}

/**
 * One `GET /api/org/:orgId/search` hit: a resource (or workflow) with the
 * labels a picker renders next to it.
 */
export interface ResourceSearchResult {
  id: string;
  /** See `SearchResult.kind` in `search.ts`; absent from local desktop hits. */
  kind?: import("./search").SearchResultKind | undefined;
  pluginId: string;
  pluginDisplayName: string;
  pluginLogoSvg: string;
  resourceTypeId: string;
  resourceTypeLabel: string;
  accountId: string;
  accountName: string;
  displayName: string;
  subtitle?: string | undefined;
  fields?: Record<string, unknown> | undefined;
  externalId?: string | undefined;
}

/**
 * A peer integration pane resolved for a resource's detail view: another
 * plugin's schema rendered as a tab (e.g. a Kubernetes pane on a managed
 * cluster). Returned by the resource-detail and peer-pane endpoints.
 */
export interface ResolvedPeerPane {
  tabLabel: string;
  pluginLogoSvg: string;
  schema: PeerPaneSchema;
  peerPluginId: string;
}

/**
 * A peer integration whose pane is fetched lazily: the tab is known up front,
 * the schema arrives through a second call.
 */
export type PeerIntegrationStub = Omit<ResolvedPeerPane, "schema">;

/**
 * An SSH key entry as returned by `GET /api/org/:orgId/ssh-keys`.
 * Components that only need a subset can `Pick<SshKey, ...>`.
 */
export interface SshKey {
  id: string;
  name: string;
  keyType: string;
  isImported: boolean;
  fingerprint: string | null;
  publicKey: string;
  userId: string;
  ownerEmail: string;
  ownerName: string;
  createdAt: string;
}

/**
 * A bastion agent as returned by `GET /api/org/:orgId/bastions`. Tracks
 * registration metadata plus a live `connected` flag indicating whether the
 * agent currently has a WebSocket session to the cloud server.
 */
export interface Bastion {
  id: string;
  name: string;
  tokenPrefix: string;
  agentVersion: string | null;
  lastSeenAt: string | null;
  status: "pending" | "active" | "revoked";
  revokedAt: string | null;
  createdAt: string;
  createdByUserId: string;
  /** True iff an agent is currently connected to this bastion's WebSocket. */
  connected: boolean;
  /** Number of accounts in this org that have this bastion attached. */
  accountCount: number;
}

/**
 * A single resource as returned by `GET /api/org/:orgId/accounts/:id/resources`
 * and `POST /api/org/:orgId/accounts/:id/sync-type/:typeId`. The `fieldsJson` /
 * `outputsJson` values arrive as already-parsed JSON objects on the wire (the
 * server returns them as objects, not strings, per the `JsonObject` OpenAPI
 * schema).
 */
export interface Resource {
  id: string;
  pluginId: string;
  resourceTypeId: string;
  accountId: string;
  displayName: string;
  externalId: string | null;
  fieldsJson: Record<string, unknown>;
  outputsJson: Record<string, unknown>;
  parentResourceId: string | null;
}

/**
 * A resource type entry inside `AccountDetail.resourceTypes` and the equivalent
 * shape consumed by `AccountDetailView`. `parentTypeId` is set when this type's
 * instances are children of a parent type; `attachTargets` carries drag-drop
 * compatibility.
 */
export interface ResourceTypeSummary {
  id: string;
  displayName: string;
  /** What this type is, as a word from `RESOURCE_ICON_KEYS`; draws its tile icon. */
  iconKey?: string;
  /** The fields this type marked `showcase: true`, which its tile shows. */
  showcase?: ShowcaseField[];
  pluralDisplayName: string;
  parentTypeId: string | undefined;
  supportsCreate: boolean;
  attachTargets?: AttachTarget[];
  /** True when this type declares an sshEndpoint: a valid SSH-tunnel drop target. */
  isSshHost?: boolean;
  /** True when this type can be dragged onto SSH hosts to set up a tunnel. */
  sshTunnelAttachSource?: boolean;
  /** Child type that opts into its own top-level sidebar section. */
  showInSidebar?: boolean;
  /**
   * True when this type is the plugin's singleton account root: the account
   * page renders its detail view instead of an inventory. See
   * `ResourceTypeDefinition.accountRoot`.
   */
  accountRoot?: boolean;
}

/**
 * `GET /api/org/:orgId/accounts/:id/detail`: account metadata plus the list
 * of resource types this plugin exposes. Used to render the per-account page.
 */
export interface AccountDetail {
  account: {
    id: string;
    pluginId: string;
    displayName: string;
    /** See {@link Account.oauthStatus}. */
    oauthStatus?: AccountOAuthStatus | null;
    /** See {@link Account.products}. */
    products?: readonly string[] | null;
  };
  resourceTypes: ResourceTypeSummary[];
  pluginDisplayName: string;
  pluginLogoSvg: string;
}

/**
 * A paging recipient as returned by `GET /api/org/:orgId/twilio/recipients`
 * (and created via `POST .../recipients`). Mirrors the server-side
 * `Recipient` shape in `@infrawrench/server-core`'s twilio-pager.
 */
export interface Recipient {
  id: string;
  displayName: string;
  phoneNumber: string;
  sms: boolean;
  voice: boolean;
}

/**
 * The org's SMS/voice paging settings, as returned by
 * `GET /api/org/:orgId/twilio`. The Twilio credentials themselves are never
 * echoed; `credentialsConfigured` says whether both are stored.
 */
export interface TwilioPagingSettings {
  enabled: boolean;
  fromNumber: string | null;
  failureThreshold: number;
  windowMinutes: number;
  cooldownMinutes: number;
  /** True iff Account SID + Auth Token are both stored. */
  credentialsConfigured: boolean;
}

/**
 * A change freeze as returned by `GET /api/org/:orgId/change-freezes`
 * (`ChangeFreeze`). Timestamps are ISO-8601; a null `endsAt` is open-ended.
 */
export interface ChangeFreeze {
  id: string;
  name: string;
  reason: string | null;
  startsAt: string;
  endsAt: string | null;
  active: boolean;
  createdByUserId: string | null;
  endedByUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * An agent credential registration as returned by
 * `GET /api/org/:orgId/agent-registrations` (`AgentRegistration`).
 */
export interface AgentRegistration {
  id: string;
  label: string | null;
  kind: string;
  /** First 8 characters of the credential. */
  prefix: string | null;
  claimedAt: string | null;
  claimedByUserId: string | null;
  claimedByEmail: string | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  /** The platform link that made this agent (`kind: "platform"`), else null. */
  linkId: string | null;
  /** The platform's own id for the agent (a Nibblets nibblet id). */
  externalId: string | null;
  /** Platform agents: the scopes granted, before provider narrowing. */
  scopes: string[] | null;
  /** Platform agents: plugin ids the scopes are narrowed to; empty means all. */
  providers: string[] | null;
}

/**
 * A platform linked to the organization (Nibblets, ...), as
 * `GET /api/org/:orgId/agent-links` returns it for Settings → Agents.
 */
export interface AgentLinkSummary {
  id: string;
  organizationId: string;
  organizationName: string;
  platform: string;
  label: string;
  /** The ceiling as approved. */
  scopes: string[];
  /** The ceiling now: approved ∩ the approver's current role − agent denials. */
  effectiveScopes: string[];
  /** The part of the ceiling `providers` can limit; with providers, only these. */
  narrowableScopes: string[];
  scopeGroups: Array<{ title: string; scopes: Array<{ value: string; label: string }> }>;
  /** Plugins the org has a connected account for. */
  providers: Array<{ id: string; displayName: string }>;
  approvedBy: { email: string } | null;
  createdAt: string;
  credentialPrefix: string | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
}

/**
 * The Stripe subscription backing a paid org, as nested inside
 * `BillingStatus`. `null` there when the org has never subscribed.
 */
export interface SubscriptionStatus {
  status: string;
  seatCount: number;
  currentPeriodEnd: string | null;
  stripeCustomerId: string;
}

/**
 * One prepaid capacity-slot purchase, as listed in {@link CapacityStatus}.
 *
 * A purchase, not a seat: `quantity` slots bought together share one term, so a
 * row is the unit that expires. Lapsed and refunded purchases stay in the list
 * (it is purchase history) so read capacity from {@link CapacityStatus.seats}
 * rather than summing these.
 */
export interface CapacitySlot {
  id: string;
  /** Seats this purchase grants for its whole term. */
  quantity: number;
  /** `"active"` or `"refunded"`. An active row can still be past `expiresAt`. */
  status: string;
  startsAt: string;
  expiresAt: string;
  termMonths: number;
  /** What was charged, in cents. Null for rows recorded without an amount. */
  amountPaidCents: number | null;
}

/**
 * Prepaid seat capacity, nested in {@link BillingStatus}.
 *
 * Capacity slots are seats bought outright for a fixed term instead of rented
 * monthly, so `seats` here is *additional* to `subscription.seatCount`: an
 * org's real capacity is the two added together, and an org can hold slots with
 * no subscription at all.
 */
export interface CapacityStatus {
  /** False when the deployment has no one-time price configured; hide the offer. */
  purchasable: boolean;
  termMonths: number;
  /** List price of one slot, in whole dollars, for copy. */
  priceUsd: number;
  /** Seats from slots still inside their term. Excludes lapsed and refunded. */
  seats: number;
  /** Every purchase ever made, newest first. */
  slots: CapacitySlot[];
}

/**
 * `GET /api/org/:orgId/billing/status`.
 *
 * Note the envelope: the subscription is *nested*, and `complimentary` orgs
 * have every paid perk with `subscription === null`. Reading the response as a
 * bare subscription silently renders blanks for a paying org, and now also
 * misses an org that is paid entirely through `capacity.seats`.
 */
export interface BillingStatus {
  /**
   * All paid perks, uncapped AI chat, never billed: granted by the platform,
   * or by a live open source plan ({@link BillingStatus.openSource}).
   */
  complimentary: boolean;
  subscription: SubscriptionStatus | null;
  capacity: CapacityStatus;
  /** The live open source plan, null without one; absent from an older server. */
  openSource?: {
    status: "active" | "ending";
    githubLogin: string;
    endsAt: string | null;
  } | null;
}

/** An open source plan, as `GET /api/org/:orgId/billing/open-source` describes it. */
export interface OpenSourcePlan {
  /** A newer server may send a status this client does not know. */
  status: OpenSourceProgramStatus | (string & {});
  githubLogin: string;
  /** `contributors` is null when GitHub's list is too large to count, which clears the bar. */
  repository: { fullName: string; stars: number; contributors: number | null; license: string };
  verifiedAt: string;
  checkedAt: string;
  endsAt: string | null;
  endReason: string | null;
}

/** `GET /api/org/:orgId/billing/open-source`. */
export interface OpenSourceStatus {
  criteria: {
    minStars: number;
    minContributors: number;
    activeWithinDays: number;
    graceDays: number;
  };
  program: OpenSourcePlan | null;
  githubAppConfigured: boolean;
  githubOrganizations: Array<{ installationId: number; login: string | null }>;
}

/** `POST /api/org/:orgId/billing/open-source/verify`. */
export interface OpenSourceVerification {
  granted: boolean;
  githubLogin: string;
  program: OpenSourcePlan | null;
  repositories: Array<{
    fullName: string;
    stars: number;
    contributors: number | null;
    /** GitHub would not list the contributors because the history is too large. */
    contributorListTooLarge?: boolean;
    license: string | null;
    pushedAt: string | null;
    /** A newer server may send a shortfall this client does not know. */
    shortfalls: Array<OpenSourceShortfall | (string & {})>;
  }>;
}

/** A row of `GET /api/org/:orgId/team/members`. */
export interface TeamMember {
  id: string;
  email: string;
  displayName: string | null;
  role: string;
  roleId: string | null;
  roleName: string | null;
  roleSystemKey: string | null;
  createdAt: string;
}

/** A row of `GET /api/org/:orgId/team/invitations`. */
export interface InvitationSummary {
  id: string;
  email: string;
  role: string;
  roleId: string | null;
  roleName: string | null;
  acceptedAt: string | null;
  expiresAt: string;
  createdAt: string;
}
