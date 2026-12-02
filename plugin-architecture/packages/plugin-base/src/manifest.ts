import type { PluginEffect, PluginStream } from "./contract-effect.js";
import type { ResourceTypeDefinition } from "./resource.js";

export interface CredentialFieldRegion {
  id: string;
  label: string;
  location?: string;
  flag?: string;
}

/** One choice a plugin offers for a credential field with `providerOptions`. */
export interface CredentialFieldOption {
  /** The value stored in the credential when this option is picked. */
  id: string;
  label: string;
  /** Secondary text, e.g. the raw id beside a friendly name. */
  description?: string;
}

export interface CredentialField {
  key: string;
  label: string;
  description?: string;
  /** Rendered as a password input and encrypted at rest */
  sensitive: boolean;
  placeholder?: string;
  /** Pre-filled value shown in the input when the modal opens */
  defaultValue?: string;
  /** Use a textarea instead of a single-line input (e.g. kubeconfig YAML) */
  multiline?: boolean;
  /** When provided, the field is rendered as the searchable region picker */
  regions?: readonly CredentialFieldRegion[];
  /**
   * When set, the field is rendered as a picker of existing accounts in the same
   * organization. The stored value is the selected account's id (or empty for
   * "None"). `pluginId` filters the dropdown to accounts of a single plugin,
   * e.g. the SSH plugin's "Connect through" field filters to `ssh`.
   */
  accountReference?: { pluginId: string };
  /**
   * When set, the field is rendered as a picker whose options the plugin
   * loads from the provider with the values already entered in `dependsOn`
   * (typically the API key and region), via {@link Plugin.listCredentialOptions}.
   * The user never has to look up an id the key can already enumerate. The
   * picker loads once every `dependsOn` field has a value and falls back to a
   * plain text input if loading fails, so a key that cannot list still works.
   * `emptyLabel` adds a leading option for an empty value on optional fields.
   * `multiple` lets the user pick several options; the stored value is their
   * ids joined with `, ` (empty when none are picked).
   */
  providerOptions?: { dependsOn: readonly string[]; emptyLabel?: string; multiple?: boolean };
  /** Field is optional: the modal accepts an empty value and skips validation. */
  optional?: boolean;
  /**
   * Rarely needed setting (a custom CA bundle, say): the credential forms tuck
   * it under a collapsed "Advanced options" disclosure, opened automatically
   * once it holds a value. Only meaningful together with `optional`.
   */
  advanced?: boolean;
  /**
   * Optional external link rendered beneath the field, e.g. a deep link to the
   * provider's "create token" page with the scopes this plugin needs pre-filled.
   * Opened through the host's external-URL handler so it works in both the web
   * app and the desktop shell.
   */
  helpLink?: { label: string; url: string };
  /**
   * This field holds the address of the provider's own API, as the user typed it: a URL,
   * a bare host or `host:port`, or several of those separated by commas. A bastion allows
   * that host for this account's calls, in addition to `egressHosts`, as long as it
   * resolves only to public addresses.
   *
   * Only for an address the plugin calls through `services.http`. Not for a value that
   * also holds a secret, which would put the secret on the allowlist, so the host ignores
   * this on a `sensitive` field.
   */
  providerHost?: boolean;
  /**
   * With `providerHost`: the provider also answers on names one label under that host, as
   * an S3 store does for a virtual-hosted bucket at `<bucket>.<host>`. A bastion then also
   * allows any name exactly one label under it, each held to public addresses on every
   * dial like the host itself. Only a DNS name of three labels or more widens, so an IP
   * address, `example.com` or `co.uk` stays exact. Ignored without `providerHost`.
   */
  providerHostSubdomains?: boolean;
  /**
   * This field holds the address of the service the plugin connects to, so an SSH tunnel on
   * the account points it at the tunnel's local end, in the form named:
   *
   * - `address`: a URL of any scheme (a database connection string, an API base URL, with
   *   several hosts in its authority if the client takes them), a bare host or `host:port`,
   *   or several of those separated by commas.
   * - `kubeconfig`: a kubeconfig, whose clusters' `server` URLs are rewritten and nothing else.
   *
   * Only the addresses that name the tunnel's remote end are rewritten, unless none of the
   * account's own do, and nothing else in the value changes. A field without this flag is
   * never rewritten, whatever it holds.
   */
  tunnel?: "address" | "kubeconfig";
}

/**
 * Declares that this plugin supports a SQL editor.
 * The host uses `driver` to look up the appropriate query engine and introspection
 * queries, and `credentialKey` to find the connection string in the account credentials.
 */
export interface SqlDriverDeclaration {
  /**
   * Identifier for the SQL engine: the host maps this to concrete Tauri commands
   * and introspection queries (e.g. "postgres", "mysql", "sqlite").
   */
  driver: string;
  /** The key in the account credentials that holds the connection string/URI. */
  credentialKey: string;
  /**
   * Optional credential key that holds a PEM-encoded CA certificate to trust
   * for TLS chain verification. Use for managed-DB providers that sign with
   * their own internal CA (DigitalOcean, AWS RDS with default certs, etc.):
   * the host passes the value through to the driver so cert verification
   * stays *on* with the vendor CA explicitly trusted, instead of being
   * disabled outright. When unset or empty, the driver uses the system
   * trust store.
   */
  caCertKey?: string;
}

/**
 * Declares that this plugin supports a Redis-compatible key-value store.
 * The host manages the connection; the plugin issues raw commands via KvHostServices.
 */
export interface KvDriverDeclaration {
  /** Identifier for the KV engine (e.g. "redis"). */
  driver: string;
  /** The key in the account credentials that holds the connection string/URI. */
  credentialKey: string;
  /**
   * Which browser the host opens for a connection: `documents` for collections
   * of JSON documents, `keys` (the default) for the key-value console.
   */
  browser?: "keys" | "documents";
}

/**
 * Declares that this plugin manages a Docker daemon.
 * The host manages the connection; the plugin issues typed operations via DockerHostServices.
 */
export interface DockerDriverDeclaration {
  /** Identifier for the Docker engine: always "docker". */
  driver: string;
  /** The key in the account credentials that holds the Docker host URI. */
  credentialKey: string;
}

/**
 * Declares that this plugin manages a Kubernetes cluster.
 * The host owns the kubeconfig parsing + auth (via @kubernetes/client-node);
 * the plugin issues typed operations via KubernetesHostServices.
 */
interface KubernetesDriverDeclaration {
  /** Identifier for the K8s driver: always "kubernetes". */
  driver: string;
  /** The key in the account credentials that holds the kubeconfig YAML. */
  credentialKey: string;
}

export interface PluginManifest {
  /** Enables this account in the generic SSH service installer. */
  sshInstall?: { description: string; messages?: string[] };
  /** Unique plugin identifier, e.g. "digitalocean" */
  id: string;
  displayName: string;
  description?: string;
  /** Raw SVG string: injected by the host into dashboard cards */
  logoSvg: string;
  /** Minimum infrawrench host version required (semver) */
  /**
   * Hosts this plugin's own code talks to, for a bastion-routed account's egress
   * allowlist: exact names or `*.suffix` wildcards. Empty means there is no fixed
   * host, because the plugin never makes HTTP calls or the URL is user-supplied, and
   * a field holding a user-supplied URL says so with `providerHost`.
   */
  egressHosts: readonly string[];
  /**
   * Offer this plugin in the "Connect to service via SSH" modal. `credentials`
   * is what a tunneled account stores, with `{port}` standing for the local end.
   */
  sshTunnel?: { label: string; defaultPort: number; credentials: Readonly<Record<string, string>> };
  /** This plugin's accounts are SSH hosts another account can connect through. */
  jumpHost?: boolean;
  /** Plugin IDs this plugin may receive associations from */
  peerPlugins?: string[];
  /** Fields the host must collect from the user when adding an account */
  credentialFields: readonly CredentialField[];
  /**
   * If present, the host offers "Connect with <provider>" beside the manual
   * credential form: an OAuth flow whose access token fills `oauth.tokenField`.
   * Manual entry stays available; see `oauth.ts` for the contract.
   */
  oauth?: OAuthDeclaration;
  /**
   * If present, the host will offer a SQL editor for resources from this plugin.
   * The host is responsible for the actual connection and query execution:
   * plugins only declare intent.
   */
  sqlDriver?: SqlDriverDeclaration;
  /**
   * If present, the host will inject KvHostServices into the plugin client,
   * enabling Redis-style command execution.
   */
  kvDriver?: KvDriverDeclaration;
  /**
   * If present, the host will inject DockerHostServices into the plugin client,
   * enabling Docker daemon operations.
   */
  dockerDriver?: DockerDriverDeclaration;
  /**
   * If present, the host will inject KubernetesHostServices into the plugin client,
   * backed by @kubernetes/client-node so exec/auth-provider/OIDC kubeconfigs work.
   */
  kubernetesDriver?: KubernetesDriverDeclaration;
  /**
   * If true, this plugin's client implements importSecret() and listNamespacesForImport(),
   * allowing other resources to be dragged onto accounts of this plugin to create secrets.
   */
  supportsSecretImport?: boolean;
  /**
   * Optional per-account rate-limit budget the background poller and probe
   * paths use when fanning out listResources calls. Missing → default bucket.
   */
  rateLimit?: RateLimitDeclaration;
  /**
   * If present, this plugin can report actual spend for an account via
   * `fetchCostData`, and the host schedules a low-frequency cost collection
   * pass for its accounts.
   */
  costs?: CostCapabilityDeclaration;
  /**
   * If present, this plugin can list purchased commitments (reservations,
   * savings plans, committed-use discounts) for an account via
   * `fetchCommitments`, and the host schedules a low-frequency collection
   * pass for its accounts. Independent of `costs`: the inventory of what was
   * bought and the record of what was spent come from different provider
   * APIs.
   */
  commitments?: CommitmentsCapabilityDeclaration;
  /**
   * If present, this plugin can report a prepaid credit balance for an
   * account via `fetchCreditBalance`, and the host schedules a low-frequency
   * collection pass that turns the resulting series into a burn rate and a
   * runway. Independent of `costs`: most prepaid providers bill nothing in
   * arrears and expose no cost API at all.
   */
  credits?: CreditsCapabilityDeclaration;
  /**
   * If present, this plugin can list the paid per-person seats on an account
   * (with the evidence of when each was last used) via `fetchSeats`, and the
   * host schedules a daily collection pass that feeds the Seats findings
   * (inactive, duplicated across tools, a cheaper tier). See `seats.ts`.
   */
  seats?: SeatsCapabilityDeclaration;
  /**
   * If present, this plugin can report how close the account is to the limits
   * its provider enforces, via `fetchQuotas`, and the host schedules a
   * low-frequency collection pass that turns the resulting series into a
   * utilisation trend and an exhaustion alert.
   *
   * Independent of `costs` and of the metric contract: a quota is a used/limit
   * *pair* from a management API, not spend and not a sampled series. See
   * `quotas.ts` for why conflating it with either is a mistake, and for why
   * absence must render as *nothing* rather than as zero.
   */
  quotas?: QuotaCapabilityDeclaration;
  /**
   * If present, this plugin can judge resources idle from their metrics (a
   * NAT gateway nothing routes through, a load balancer with no requests) via
   * `fetchIdleFindings`, and the host schedules a daily collection pass whose
   * results join the orphan feed. The declared rules are what the org's
   * settings tune. See `idle-findings.ts`.
   */
  idleFindings?: IdleFindingsCapabilityDeclaration;
  /**
   * If present, this plugin can read the provider's own vulnerability scan
   * results (CVEs in images, functions, hosts or repositories) via
   * `listVulnerabilityFindings`, and the host schedules a low-frequency
   * collection pass and joins the findings to synced resources that run the
   * affected images. See `vulnerabilities.ts`.
   */
  vulnerabilities?: VulnerabilityCapabilityDeclaration;
  /**
   * If present, this plugin can return *aggregated* network flows (priced
   * source→destination pairs) for an account via `fetchNetworkFlows`, and the
   * host schedules a forward-only daily pass for its accounts.
   *
   * Independent of `costs`, and deliberately so: this answers "which two things
   * are talking, across which boundary" and the provider's billing API answers
   * "how much data transfer cost in total". The rows never meet: see
   * `network-flow.ts` for why merging them would double-count the bill.
   *
   * Absent means the surface shows *nothing* for this plugin's accounts. It
   * must never show zero: an org whose provider has no flow source and an org
   * with genuinely no egress are not the same org.
   */
  networkFlows?: NetworkFlowCapabilityDeclaration;
  /**
   * If present, this plugin can read per-request AI logs (Bedrock invocation
   * logs, an AI gateway's request log, JSONL in a bucket) for an account via
   * `fetchAiRequestLogs`, so the host can split billed AI spend by caller.
   * See `ai-requests.ts`: the logs never become cost rows.
   */
  aiRequestLogs?: AiRequestLogsCapabilityDeclaration;
  /**
   * Published per-token list rates for the models this plugin bills, used by
   * the host only to weight requests against each other when a bill line
   * covers several token types. Absent means the host falls back to
   * `DEFAULT_TOKEN_WEIGHTS`.
   */
  aiModelRates?: AiModelRateCard;
  /**
   * If present, this plugin's accounts can feed a business metric (the
   * denominator a unit cost divides by) on a schedule, via
   * `PluginClient.runBusinessMetricSource`. The declaration is the importer
   * form; see `business-metric-source.ts` for the read-only and bounding rules
   * every implementation keeps.
   */
  businessMetricSource?: BusinessMetricSourceDeclaration;
  /**
   * This provider's published data-transfer rate card, for pricing traffic
   * that *another* plugin observes on this provider's network.
   *
   * A Kubernetes cluster running on GKE moves bytes across GCP's zones and
   * GCP's internet edge, so GCP's rates price them, but the numbers belong
   * with the GCP plugin, not inside the Kubernetes one. A plugin that also
   * declares `networkFlows` may leave this unset; its flow rate card is used.
   * Declaring it schedules nothing: it is a price list, not a capability.
   */
  transferRates?: NetworkFlowRateCard;
  /**
   * If present, this plugin's provider publishes a public status feed. The
   * host polls `statusFeed.url` (no credentials: the feed is public) on a
   * low-frequency background pass and hands the raw body to the plugin's
   * `parseStatusFeed`, then correlates the returned incidents against the
   * resources an org holds on this plugin.
   */
  statusFeed?: StatusFeedDeclaration;
  /**
   * If present, this plugin can list its provider's published list prices as
   * a normalized catalog (products with specs, prices per region and rate
   * type) for the org-level Price catalog, via `Plugin.fetchPriceCatalog`
   * when the source is public or `PluginClient.fetchPriceCatalog` when it
   * needs credentials. See `price-catalog.ts`.
   */
  priceCatalog?: PriceCatalogDeclaration;
  /**
   * If present, this plugin supports credential preflight: the host offers a
   * per-capability permission checklist at add-account time (backed by
   * `PluginClient.verifyCredentials`) and, when `templateFormat` is set, a
   * least-privilege policy generator (backed by `Plugin.policyTemplate`).
   */
  preflight?: PreflightDeclaration;
  /**
   * If present, this plugin can load rows into a table in the provider's own
   * warehouse, via `PluginClient.loadWarehouseRows`, and the host offers its
   * accounts as a destination for scheduled cost exports. See
   * `warehouse-sink.ts` for the contract.
   */
  warehouseSink?: WarehouseSinkDeclaration;
  /**
   * If present, this plugin's provider pages people (PagerDuty, incident.io),
   * and the host offers its accounts as an alert routing destination, as an
   * on-call source, and (when `paging.incidents` is set) as a source of
   * incidents to mirror. See `paging.ts` for the contract; the host knows
   * nothing provider-specific about any of it.
   */
  paging?: PagingCapabilityDeclaration;
  /**
   * If present, this plugin can grant a provider role to a person for a
   * bounded window and take it away again, and the host offers its accounts
   * in just-in-time access policies. See `jit-access.ts` for the contract;
   * the host owns approvals and expiry, the plugin owns the provider calls.
   */
  jitAccess?: JitAccessDeclaration;
  /**
   * If present, this plugin finds secrets committed to code (GitHub secret
   * scanning, GitLab secret detection) and the host ingests its findings into
   * the org's leaked credentials list. See `leaked-secrets.ts`.
   */
  secretScanning?: SecretScanningDeclaration;
  /**
   * The tokens this plugin issues, so the host can attribute a leaked secret
   * found by any scanner to this plugin's accounts and stored secrets. See
   * `leaked-secrets.ts`; the host never sends a stored secret anywhere.
   */
  tokenFormats?: TokenFormatDeclaration[];
  /**
   * If present, this plugin can run a CI job on compute in the connected
   * account (a machine, a container, a build, a host, a cluster job), and an
   * organization can opt the connection in to cloud jobs. See `ci.ts`.
   */
  ciExecutor?: CiExecutorDeclaration;
  /**
   * If present, this plugin can lend a connection to a CI job (files and
   * environment variables, minted short-lived where the provider allows),
   * and an organization can opt the connection in to lending. See `ci.ts`.
   */
  ciCredential?: CiCredentialDeclaration;
  /**
   * If present, this plugin can host a service in the connected account (a
   * function, a container service): Infrawrench Hosting deploys releases
   * there and its router reaches them. See `deploy-target.ts`.
   */
  deployTarget?: DeployTargetDeclaration;
}

export interface RateLimitDeclaration {
  /** Token bucket capacity (burst allowance) per account. */
  capacity: number;
  /** Tokens refilled per second per account. */
  refillPerSecond: number;
}

/**
 * Host-provided SQL execution primitives injected into plugin clients.
 * The host owns the actual connection and Tauri commands; the plugin
 * owns the SQL strings (queries, introspection, stats).
 */
export interface SqlHostServices {
  /** Run a SELECT and return rows */
  query(sql: string): Promise<Record<string, unknown>[]>;
  /**
   * Like {@link query}, but the database itself refuses any change (the
   * driver's `queryReadOnly`). Present only when the host's driver implements
   * it; callers that must not write treat its absence as "cannot guarantee a
   * read" and refuse rather than falling back to {@link query}.
   */
  queryReadOnly?(sql: string): Promise<Record<string, unknown>[]>;
  /** Run an INSERT/UPDATE/DELETE and return affected row count */
  execute(sql: string, params: unknown[]): Promise<number>;
}

/**
 * Host-provided Redis command execution injected into plugin clients.
 * The host owns the connection; the plugin issues raw commands.
 */
export interface KvHostServices {
  /** Run a Redis command and return the response */
  command(cmd: string, ...args: (string | number)[]): Promise<unknown>;
}

/**
 * Host-provided Docker daemon operations injected into plugin clients.
 * The host owns the connection; the plugin issues typed operation strings.
 */
export interface DockerHostServices {
  /** Run a Docker operation and return the result */
  command(op: string, params?: Record<string, unknown>): Promise<unknown>;
}

/**
 * Host-provided SSH sessions to an account's own host. See `HostServices.ssh`.
 */
export interface SshHostServices {
  /**
   * Run `script` with `sh -s` on the host, the script on standard input so
   * nothing in it shows in the host's process list. Resolves with standard
   * output; rejects on a non-zero exit with standard error in the message.
   * Neither the script nor its output is audit-logged.
   */
  exec(script: string, options?: { timeoutMs?: number }): Promise<string>;
  /**
   * The public key the host offers, as `<type> <base64>` (a `known_hosts`
   * line without its host pattern), read through the same jump hosts. It
   * resolves only when that key's fingerprint is the one the organization
   * pinned for the host, and rejects otherwise, so what it answers can be
   * trusted as the pin. Nothing logs in to the host to read it.
   */
  hostKey?(): Promise<string>;
}

/**
 * Host-provided Kubernetes operations injected into plugin clients. Backed
 * by the official `@kubernetes/client-node` SDK in the Node host process so
 * kubeconfigs with `exec` credential plugins, `auth-provider`, OIDC, and
 * multi-context configs work. Plugins fall back to a hand-rolled REST
 * fetcher when this service is absent (browser / renderer paths).
 */
export interface KubernetesHostServices {
  /** Run a high-level Kubernetes operation and return the result */
  command(op: string, params?: Record<string, unknown>): Promise<unknown>;
}

/**
 * Host-provided HTTP request proxy injected into plugin clients.
 *
 * This is the *only* sanctioned outbound HTTP path for plugins. Going through
 * the host buys two things plugins can't get on their own:
 *   - Custom CA certificates the browser/renderer won't trust by default.
 *   - Per-account egress routing through a bastion agent when the account is
 *     bound to one. Plugins that bypass `services.http` and call `fetch`
 *     directly will *not* be tunnelled, even when the user has selected a
 *     bastion for that account.
 *
 * `body` accepts a `Uint8Array` for SigV4 / binary payloads. By default the
 * response `body` is a UTF-8 string. Pass `responseEncoding: "binary"` when
 * the endpoint returns arbitrary bytes, then `rawBody` carries them and
 * `body` is empty. Prefer that over decoding a UTF-8 string, which would
 * corrupt anything that isn't text.
 *
 * Pass `readTrailers: true` when the answer may end in a trailer section
 * (gRPC's closing `grpc-status`), and read `trailers` back. `fetch` cannot
 * see trailers, so a host takes a transport that can for that request where
 * it has one; when it has none, `trailers` is absent and the plugin cannot
 * tell how the response ended.
 */
export interface HttpHostServices {
  /** Make an HTTP request through the host process. */
  request(req: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string | Uint8Array;
    caCert?: string;
    /**
     * How to decode the response. `"utf8"` (default) puts text in `body`.
     * `"binary"` puts the raw bytes in `rawBody` and leaves `body` empty.
     */
    responseEncoding?: "utf8" | "binary";
    /** Read the response's trailers into `trailers`, over a transport that can. */
    readTrailers?: boolean;
  }): Promise<{
    status: number;
    headers: Record<string, string>;
    body: string;
    /** Set when `responseEncoding` was `"binary"`. */
    rawBody?: Uint8Array;
    /**
     * The trailers that ended the response, names lower-cased, when the
     * transport could read them: `{}` means it ended with none. Absent means
     * this transport cannot see trailers, so whether any were sent is unknown.
     */
    trailers?: Record<string, string>;
  }>;
  /**
   * The same request, answered as it arrives: chat tokens over SSE. Reach it through
   * `hostFetch` with `stream: true`. A host that has no bastion to route through
   * (the desktop) leaves it out, and the plugin's own `fetch` streams fine there.
   */
  requestStream?(req: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string | Uint8Array;
    caCert?: string;
  }): Promise<{
    status: number;
    headers: Record<string, string>;
    body: ReadableStream<Uint8Array> | null;
  }>;
}

/**
 * Host-provided read access to persisted secretStates. Plugins can fetch the
 * decrypted plaintext of a secret they previously stashed (e.g. a password
 * captured at create time). The host owns encryption: plugins never see
 * ciphertext or the master key.
 *
 * Returns `null` when no entry exists or decryption fails.
 */
export interface SecretHostServices {
  /**
   * The stored value, or `null` when none is stored for this resource and field. A
   * value that is there and cannot be read rejects with a `SecretReadError`, as does
   * a store that cannot answer, so `null` always means there is nothing to read. A
   * plugin deciding what to list from a secret lets that reject: reading it as "no
   * secret" lists nothing, and a sync prunes what it stopped seeing. Catch it only
   * where a failed read changes nothing that is stored, such as a detail page's
   * "connected" badge.
   */
  getPlaintext(resourceId: string, fieldKey: string): Promise<string | null>;
  /**
   * Persist a plaintext secret against a resource + field, encrypted at rest
   * by the host. Used by plugins that mint a long-lived credential they want
   * to reuse across sessions and (in the cloud host) across an org's members,
   * e.g. a single agent endpoint access key shared by everyone's Playground
   * instead of minting a fresh one per session. The value never leaves the
   * host process; web/desktop clients only ever trigger the server-side read.
   * Optional so older host builds without a write path still satisfy the type.
   *
   * Works for a resource whose row the host does not have yet, including from inside
   * `createResource`, where the host holds the write until it has written the row and
   * says so itself if that fails. Returning `secretStates` from `createResource` is
   * the same thing, for a plugin that has no reason to read it back during the create.
   */
  setPlaintext?(resourceId: string, fieldKey: string, value: string): Promise<void>;
}

/** One read-only statement against the instance pricing warehouse; see `instance-rates.ts`. */
export interface InstancePricingHostServices {
  query(sql: string, maxRows: number): Promise<InstancePricingResult>;
}

export type InstancePricingCell = string | number | boolean | null;

export interface InstancePricingResult {
  columns: { name: string; type: string }[];
  rows: InstancePricingCell[][];
  truncated: boolean;
  elapsedMs: number;
}

export interface HostServices {
  /** Present only when the plugin's manifest declares a sqlDriver */
  sql?: SqlHostServices;
  /** Present only when the plugin's manifest declares a kvDriver */
  kv?: KvHostServices;
  /** Present only when the plugin's manifest declares a dockerDriver */
  docker?: DockerHostServices;
  /**
   * Present only when the host has a Kubernetes node driver registered
   * (Electron main / poller). The plugin client prefers this over the
   * hand-rolled REST fallback when available.
   */
  k8s?: KubernetesHostServices;
  /** Always available: proxies HTTP requests through the host for custom CA support */
  http?: HttpHostServices;
  /**
   * Present when the host can open an SSH session to the account's own host:
   * accounts of plugins that declare `jumpHost`, on a host that has wired it.
   * The host connects the way its terminal does (the pinned host key, the
   * account's jump hosts), so the plugin never handles either.
   */
  ssh?: SshHostServices;
  /**
   * The instance pricing warehouse, when this host can reach it. Plugins read it
   * through `fetchInstanceOnDemandRates` / `fetchInstanceCatalog` and must carry
   * on without it (a self-hosted deployment may have no warehouse).
   */
  instancePricing?: InstancePricingHostServices;
  /** Always available: read decrypted plaintext for the plugin's own persisted secretStates */
  secrets?: SecretHostServices;
  /**
   * Present only when the account is connected through provider OAuth (its
   * credentials carry `__oauth`). Returns a currently valid access token.
   */
  oauth?: OAuthHostServices;
}

/**
 * Context passed to a plugin's renderPeerPane method when the plugin is being
 * rendered as a secondary tab inside another plugin's resource detail view.
 */
export interface PeerPaneContext {
  /** The label declared in PeerPluginIntegration.tabLabel */
  tabLabel: string;
  /** Info about the parent resource that initiated the peer integration */
  parentPluginId: string;
  parentResourceTypeId: string;
  parentResourceId: string;
  /**
   * Account id of the parent account. Use this as the accountId prefix for any
   * resource IDs generated in the peer pane so they match what `listResources`
   * returns when the user navigates into a pill.
   */
  accountId: string;
}

export interface PluginClient {
  /** Install/enroll this service on a host. Provider logic stays inside the plugin. */
  installOnSsh?(
    context: import("./ssh-install.js").SshInstallContext,
  ): PluginEffect<import("./ssh-install.js").SshInstallResult>;
  /**
   * Undo an install whose server is being destroyed, given the `ref` it
   * returned (e.g. remove the device from the tailnet). Must tolerate a ref
   * that is already gone.
   */
  releaseSshInstall?(ref: string): PluginEffect<void>;
  /**
   * Probe the provider with this client's credentials and report what each
   * declared capability can actually do: ok / missing (with which
   * permissions) / unknown. Only called when the manifest declares
   * `preflight`. Run at add-account time and re-runnable from account
   * settings, so implementations must be read-only and side-effect free.
   * Failures to reach the provider at all should be reported as `unknown`
   * checks rather than thrown, so a partial probe still renders.
   */
  verifyCredentials?(): PluginEffect<PreflightResult>;
  /**
   * List all instances of a resource type for an account.
   *
   * `opts.regionHint` is a non-binding scope: the host passes it when it knows
   * the caller only cares about one region (e.g. a create-form resource-picker
   * after the user has selected a region). Plugins that fan out across regions
   * should restrict the fan-out to that one region; others can ignore it.
   * Results from outside the hinted region are still acceptable: the host
   * filters at the picker layer when it needs strict scoping.
   */
  listResources(
    typeId: string,
    accountId: string,
    opts?: { regionHint?: string },
  ): PluginEffect<ResourceInstance[]>;
  /** Fetch a single resource's current state */
  getResource(
    typeId: string,
    resourceId: string,
    accountId: string,
  ): PluginEffect<ResourceInstance>;
  /** Resolve an output value: called by the host's SecretResolver */
  resolveOutput(
    typeId: string,
    resourceId: string,
    outputKey: string,
    accountId: string,
  ): PluginEffect<string>;
  /**
   * Optional async enrichment hook called by the host immediately before
   * `renderDetail` on the resource detail view. Plugins can make additional
   * API calls here and return an updated `ResourceInstance` (e.g. extra
   * fields/resolvedOutputs). The host passes the returned instance to
   * `renderDetail`. Failures should throw: the host will fall back to the
   * un-enriched resource.
   */
  enrichDetail?(resource: ResourceInstance): PluginEffect<ResourceInstance>;
  /** Return the component schema for a resource's detail view */
  renderDetail(resource: ResourceInstance): DetailViewSchema;
  /**
   * Return the component schema for a peer pane: called when this plugin is embedded
   * as a secondary tab inside another plugin's resource detail view.
   * The client's credentials have already been resolved from the parent resource's outputs.
   */
  renderPeerPane?(context: PeerPaneContext): PeerPaneSchema | PluginEffect<PeerPaneSchema>;
  /** Return the sidebar item schema for a resource */
  renderSidebarItem(resource: ResourceInstance): SidebarItemSchema;
  /** Fetch table/column schema for the SQL editor, only when sql services are injected */
  introspect?(): PluginEffect<SqlTableMeta[]>;
  /** Fetch connection stats (version, size) for SQL/KV/Docker resources. */
  fetchStats?(): PluginEffect<{ version: string; size: string }>;
  /** Fetch generic labelled stats for a dashboard card. */
  fetchDashboardStats?(
    resourceTypeId: string,
    resourceId: string,
    accountId: string,
  ): PluginEffect<DashboardStat[]>;
  /** Fetch time-series metric data for a resource (e.g. CPU, memory, request rate). */
  fetchMetricSeries?(
    resourceTypeId: string,
    resourceId: string,
    accountId: string,
    timeRange?: { startMs: number; endMs: number },
  ): PluginEffect<MetricSeries[]>;
  /**
   * Fetch normalized daily cost rows for an account over an inclusive date
   * range. Only called when the manifest declares `costs`. The host invokes
   * this from a low-frequency background pass (roughly daily, plus an initial
   * history backfill in month-sized chunks): implementations should stay
   * within the provider's billing-API budget and go through `services.http`
   * so bastion routing and custom CAs keep working.
   *
   * Return a bare array unless the pass has something to say about itself: a
   * collector with an attribution fallback returns a {@link CostFetchResult}
   * so it can flag a degraded pass, which stops the host from treating the
   * coarser rows as evidence that the finer ones are gone.
   */
  fetchCostData?(
    accountId: string,
    range: CostFetchRange,
  ): PluginEffect<CostRow[] | CostFetchResult>;
  /**
   * List every commitment the provider reports for this account: active,
   * queued, and expired alike. Only called when the manifest declares
   * `commitments`. No date range: the provider's list APIs return the whole
   * holding, and the host needs expired records to close out utilization
   * history.
   *
   * Must **throw rather than return a partial list**: the host replaces its
   * stored inventory with what this returns, so a silently-partial result
   * reads as commitments having ended. A per-region failure fails the whole
   * fetch.
   */
  fetchCommitments?(accountId: string): PluginEffect<CommitmentRecord[]>;
  /**
   * Read the account's prepaid credit balance(s). Only called when the
   * manifest declares `credits`. Called on a low-frequency background pass
   * (roughly daily), so it should be one cheap request; the host derives the
   * burn rate from successive readings rather than asking the plugin for one.
   *
   * Throw {@link CreditAccessError} when the credential cannot see the balance:
   * that is a different situation from a failure and the host says so.
   */
  fetchCreditBalance?(accountId: string): PluginEffect<CreditBalance[]>;
  /**
   * List every paid seat on the account. Only called when the manifest
   * declares `seats`, from a daily background pass that stores the result.
   *
   * Must **throw rather than return a partial list**: the host replaces its
   * stored inventory with what this returns, and a seat that disappears is
   * read as removed (and, if it was idle, credited as a realized saving).
   * Free members (unpaid admins, guests) are left out, not returned at $0.
   * See `seats.ts` for the activity-evidence rules.
   */
  fetchSeats?(accountId: string, options: SeatFetchOptions): PluginEffect<SeatRecord[]>;
  /**
   * Remove (or unassign) one seat. Only offered when the manifest declares
   * `seats.removal` and the seat's `removable` is true. Throw a user-facing
   * error when the provider refuses (a seat granted through a team, say).
   */
  removeSeat?(accountId: string, seat: SeatRef): PluginEffect<SeatRemovalResult>;
  /**
   * Read how close this account is to the limits the provider enforces. Only
   * called when the manifest declares `quotas`. Called on a low-frequency
   * background pass (a few times a day), so it should be a bounded, named set
   * of requests, never a walk of every quota the provider publishes.
   *
   * Credentialed, so it lives here and not on the manifest, alongside
   * `fetchMetricSeries` and `fetchCostData`.
   *
   * Three rules:
   *
   * 1. **Both halves come from the provider.** Never fill in a `limit` from
   *    documentation or from the plugin's own memory of the defaults. An
   *    account with an approved increase would then read as exhausted while it
   *    has headroom: a false alarm about the one thing this feature exists to
   *    be trusted about. A quota whose limit the provider will not state is a
   *    quota this method does not return.
   * 2. **Return a bounded subset, and declare it.** `quotas.partial` says the
   *    list is representative rather than exhaustive, so the surface can avoid
   *    implying "you are within all your limits" when it only knows about
   *    eleven of them.
   * 3. **Throw rather than return a short list.** The host replaces the
   *    account's stored readings with what this returns, so a partial answer
   *    (one region refused, the rest fine) reads as quotas having disappeared,
   *    and a disappeared quota is one nobody is watching any more.
   *
   * Throw {@link QuotaAccessError} when the credential or the account is
   * missing what this needs (an unattached policy, a disabled API) so the host
   * can stop retrying on a tight loop and show the fix.
   */
  fetchQuotas?(accountId: string): PluginEffect<QuotaUsage[]>;
  /**
   * Judge the account's resources against the enabled idle rules over the
   * requested window. Only called when the manifest declares `idleFindings`,
   * from a daily background pass, with the org's resolved thresholds and the
   * account's stored rows of every enabled rule's types.
   *
   * The host *replaces* the account's stored findings with what this returns,
   * so throw rather than return a short list when part of the read failed (a
   * region refused): a partial answer reads as resources having become busy.
   * A resource whose metrics simply have no data is skipped, not thrown on.
   *
   * Throw {@link IdleFindingAccessError} when the credential cannot read the
   * metrics, so the host shows the fix rather than an empty list.
   */
  fetchIdleFindings?(
    accountId: string,
    request: IdleScanRequest,
  ): PluginEffect<IdleFindingRecord[]>;
  /**
   * Read the provider scanner's current open vulnerability findings for this
   * account. Only called when the manifest declares `vulnerabilities`, on a
   * low-frequency background pass (a few times a day).
   *
   * The host *replaces* the account's stored findings with what this returns,
   * so throw rather than return a short list when part of the read failed: a
   * partial answer reads as CVEs having been fixed. Return only open (active)
   * findings; closed or suppressed-at-the-provider ones are not returned.
   * Bound the walk (pages, repositories, images) and throw
   * {@link ListTruncatedError} past the bound.
   *
   * Throw {@link VulnerabilityAccessError} when scanning is not enabled or the
   * credential lacks the permission, so the host can show the fix instead of
   * an empty, clean-looking list.
   */
  listVulnerabilityFindings?(accountId: string): PluginEffect<VulnerabilityFinding[]>;
  /**
   * Options for one target field of `manifest.warehouseSink`, given the values
   * chosen so far. Read-only metadata calls; must not resume compute where the
   * provider can avoid it.
   */
  listWarehouseTargetOptions?(
    accountId: string,
    fieldKey: string,
    target: Record<string, string>,
  ): PluginEffect<CredentialFieldOption[]>;
  /**
   * Atomically replace one slice of a warehouse table with the streamed rows,
   * creating the table (and any missing columns) first. Only called when the
   * manifest declares `warehouseSink`. A failure must leave the table as it
   * was; throw a user-facing error, it is shown as the export run's status.
   */
  loadWarehouseRows?(
    accountId: string,
    request: WarehouseLoadRequest,
  ): PluginEffect<WarehouseLoadResult>;
  /**
   * The least-privilege grants the connected principal needs for a target,
   * personalised with the account's role or user where the plugin can tell.
   */
  describeWarehouseSetup?(
    accountId: string,
    target: Record<string, string>,
  ): PluginEffect<WarehouseSetupGuide>;
  /**
   * The credentialed half of the price catalog: only called when the
   * manifest declares `priceCatalog` with `requiresCredentials: true`. The
   * host borrows any of the org's accounts on this plugin, caches the result
   * for `refreshHours`, and never shows it to an org without such an account.
   * Prices are the provider's published list prices, not the account's
   * negotiated ones: the account only unlocks the API.
   */
  fetchPriceCatalog?(request: PriceCatalogRequest): PluginEffect<PriceCatalogResult>;
  /**
   * Return the extended-support surcharges the provider actually billed this
   * account over `range` (inclusive `start`, exclusive `end`, `YYYY-MM-DD`),
   * one entry per provider line item and region. Optional: without it the
   * host prices findings from the resource types' `extendedSupport`
   * calendars at list price, and says so.
   *
   * Called on demand when somebody opens the findings (the host caches the
   * answer for minutes), so it should be a small, bounded number of billing
   * requests. Return only lines that are unambiguously extended-support
   * charges: a misattributed line would be reported as money an upgrade
   * saves. Return `[]` when nothing was billed, and throw when the billing
   * data cannot be read, so the host can fall back to list price rather than
   * reporting a confident zero.
   */
  fetchExtendedSupportCharges?(
    accountId: string,
    range: { start: string; end: string },
  ): PluginEffect<ExtendedSupportCharge[]>;
  /**
   * Return **aggregated** source→destination flows for one closed UTC day.
   * Only called when the manifest declares `networkFlows`.
   *
   * Three rules, all of which exist because flow logs are the largest data
   * source this product touches and the naive implementation of every one of
   * them is unaffordable:
   *
   * 1. **Aggregate at the provider, not here.** Do the `GROUP BY` in the
   *    provider's own query engine (Logs Insights, BigQuery, KQL) and return
   *    the grouped rows. Never stream raw flow records back: a busy VPC emits
   *    gigabytes a day and the host has nowhere to put them.
   * 2. **Bound the pair count.** Return at most
   *    `networkFlows.maxPairsPerDay` pairs, taking the largest by bytes, and
   *    report the exact per-scope totals in `totals` so the host can write the
   *    remainder as an explicit truncation row. A silently short list is an
   *    undercount that looks like a finding.
   * 3. **Never invent an endpoint.** A flow whose peer cannot be tied to a
   *    resource is `attribution: "unattributed"` with a class token for a ref.
   *    Not the nearest resource, not a raw IP, not dropped.
   * 4. **Stop when `range.signal` aborts.** It is the host's authorization to
   *    spend the customer's money and it can be withdrawn mid-day, because the
   *    host's exclusive claim on the account can lapse mid-day. Start nothing
   *    further, cancel what is running at the provider, and throw rather than
   *    returning a short day. See {@link NetworkFlowFetchRange.signal}.
   *
   * Throw {@link NetworkFlowSetupError} when the account is missing the setup
   * this needs (no flow logs, an unreadable destination, a missing permission)
   * so the host can stop retrying and show the fix.
   */
  /**
   * Options for a request-log source's location picker (log groups, buckets,
   * gateways), discovered from the provider so nobody types an id. Only called
   * when the manifest declares `aiRequestLogs`.
   */
  listAiRequestLogLocations?(
    accountId: string,
    sourceKindId: string,
  ): PluginEffect<AiRequestLogLocation[]>;
  /**
   * Read one closed UTC day of request logs from a configured location and
   * return it **aggregated** (fold records through `AiRequestAccumulator`;
   * never return raw requests). Throw `AiRequestLogSetupError` for a setup
   * gap, and throw rather than return a short day when `range.signal` aborts.
   */
  fetchAiRequestLogs?(
    accountId: string,
    range: AiRequestLogFetchRange,
  ): PluginEffect<AiRequestLogFetchResult>;
  fetchNetworkFlows?(
    accountId: string,
    range: NetworkFlowFetchRange,
  ): PluginEffect<NetworkFlowRecord[] | NetworkFlowFetchResult>;
  /**
   * Choices for a `select` field of `manifest.businessMetricSource`, given the
   * values picked so far (`params`). Only called when the manifest declares a
   * business-metric source and the field has no static `options`.
   */
  listBusinessMetricSourceOptions?(
    accountId: string,
    fieldKey: string,
    params: Record<string, string>,
  ): PluginEffect<BusinessMetricSourceOption[]>;
  /**
   * Read a business metric's raw points over `range`. Only called when the
   * manifest declares `businessMetricSource`. Read only, bounded by
   * `range.maxRows` and `range.timeoutMs`, and must throw rather than return a
   * partial answer: the host restates exactly the days returned.
   */
  runBusinessMetricSource?(
    accountId: string,
    params: Record<string, string>,
    range: BusinessMetricSourceRange,
  ): PluginEffect<BusinessMetricSourceResult>;
  /**
   * Validate the query with the provider without reading data (BigQuery's dry
   * run). Only called when `businessMetricSource.supportsDryRun` is set.
   */
  dryRunBusinessMetricSource?(
    accountId: string,
    params: Record<string, string>,
    range: BusinessMetricSourceRange,
  ): PluginEffect<BusinessMetricSourceDryRun>;
  /** List objects in a storage bucket at a given prefix (delimiter="/") */
  listStorageObjects?(bucket: string, prefix: string): PluginEffect<StorageObject[]>;
  /** Upload a file to the given key within a bucket */
  uploadStorageObject?(
    bucket: string,
    key: string,
    file: File,
    onProgress?: (pct: number) => void,
  ): PluginEffect<void>;
  /** Create a folder placeholder (zero-byte object with trailing slash) */
  makeStorageFolder?(bucket: string, key: string): PluginEffect<void>;
  /** Delete an object. If key ends with "/" deletes all objects under that prefix. */
  deleteStorageObject?(bucket: string, key: string): PluginEffect<void>;
  /** Return a short-lived bearer token the host can use for direct storage API calls (e.g. batch download via IPC). */
  getStorageAccessToken?(): PluginEffect<string>;
  /**
   * List keys inside a provider KV namespace. Called by the host's "Keys" tab
   * when the detail view declares a `kvBrowser` capability. Implementations
   * should use cursor-based pagination: callers pass back the previous
   * response's `nextCursor` to fetch subsequent pages.
   *
   * `resourceTypeId` and `resourceId` identify the namespace; the plugin can
   * resolve the upstream id from the resource (e.g. via `externalId`).
   */
  listKvKeys?(
    resourceTypeId: string,
    resourceId: string,
    accountId: string,
    params?: { prefix?: string; cursor?: string; limit?: number },
  ): PluginEffect<KvListResult>;
  /** Fetch the value stored under a single key as a UTF-8 string. */
  getKvValue?(
    resourceTypeId: string,
    resourceId: string,
    accountId: string,
    key: string,
  ): PluginEffect<string>;
  /** Create or overwrite the value stored under a single key. */
  putKvValue?(
    resourceTypeId: string,
    resourceId: string,
    accountId: string,
    key: string,
    value: string,
  ): PluginEffect<void>;
  /** Delete a single key from the namespace. */
  deleteKvKey?(
    resourceTypeId: string,
    resourceId: string,
    accountId: string,
    key: string,
  ): PluginEffect<void>;
  /** Return SSH connection details for terminal access, only when the resource type declares supportsTerminal */
  getSshConfig?(): { host: string; port: number; username: string; privateKey: string };
  /** Fetch a fully-populated create form config for a resource type (regions, sizes, etc. from live API).
   * When creating a child resource from its parent's detail page, `parentResourceId` is the full
   * `{accountId}:{typeId}:{externalId}` id of the parent so the plugin can omit fields implied by it. */
  getCreateConfig?(typeId: string, parentResourceId?: string): PluginEffect<CreateResourceConfig>;
  /**
   * Optionally resolve size pricing after initial form load.
   * Hosts may call this asynchronously to avoid blocking create modal rendering.
   */
  getCreateSizePricing?(
    typeId: string,
    request: CreateSizePricingRequest,
  ): PluginEffect<Record<string, number>>;
  /**
   * Estimate what a configuration would cost per month, as a total plus the
   * line items that make it up. See {@link CostEstimate}.
   *
   * `fields` is a bag of field values keyed the way the *create form* keys
   * them: that is the one spelling every caller can produce, and it is what
   * the create form has in hand while the user is still typing. Hosts asking
   * about an existing resource pass its stored fields instead, so a plugin
   * whose lister spells a key differently from its create form (Azure's
   * `vmSize` vs `size`, the same split `rightsizing.createSizeFieldKey`
   * already names) should accept both spellings.
   *
   * Implementations must be cheap enough to call on every keystroke: the
   * create form debounces and then calls this on each field change, so rates
   * belong in the plugin's existing pricing cache, not in a fresh API round
   * trip per call. Return `null` for a type this plugin cannot price, and
   * quote a partial estimate (never a guessed one) when only some components
   * have known rates.
   */
  estimateCost?(typeId: string, fields: Record<string, string>): PluginEffect<CostEstimate | null>;
  /**
   * Execute an in-form field action (declared via `CreateFieldConfig.actions`).
   * Plugins typically use this to mint a dependency mid-form, e.g. generate
   * a fresh IAM role for a Lambda function, and return its identifier so
   * the host can fill the field with the new value.
   */
  executeFieldAction?(
    typeId: string,
    fieldKey: string,
    actionId: string,
    accountId: string,
    fields: Record<string, string>,
    /**
     * Values from the action's own inline form (declared via
     * `FieldAction.formFields`). Kept separate from the main create-form
     * `fields` so the two namespaces can't collide. Empty/undefined when the
     * action has no form panel.
     */
    actionFields?: Record<string, string>,
  ): PluginEffect<FieldActionResult>;
  /** Permanently delete a resource. The host is responsible for confirming with the user first. */
  deleteResource?(typeId: string, resourceId: string, accountId: string): PluginEffect<void>;
  /**
   * Apply a freshly-rerolled secret to the upstream provider before the host
   * persists it locally. Called when the user picks a literal value for a
   * sensitive field (e.g. resetting a Cloud SQL `rootPassword`). The plugin
   * is responsible for the upstream mutation; throwing aborts persistence so
   * the local store never drifts from the provider. Plugins that have
   * nothing to push (most fields) omit this method or return without action.
   */
  applySecretReroll?(
    typeId: string,
    resourceId: string,
    accountId: string,
    fieldKey: string,
    plaintext: string,
  ): PluginEffect<void>;
  /**
   * Reissue an output value upstream, e.g. reset the role password backing
   * the `connectionString` output. Called by the host when a peer plugin's
   * Reroll action delegates back to the resource that supplied the credential
   * (the child has no secretState of its own; the value flows from this
   * parent's outputs and a literal reroll would only update local state).
   *
   * The plugin is responsible for the upstream mutation; the host then
   * re-resolves the output to pick up the new value. Plugins with no concept
   * of reissue omit this: the host hides the reroll affordance in that case.
   */
  rerollOutput?(
    typeId: string,
    resourceId: string,
    outputKey: string,
    accountId: string,
  ): PluginEffect<void>;
  /**
   * Secrets this scanner account found committed to code. Required when the
   * manifest declares `secretScanning`. See `leaked-secrets.ts`.
   */
  listLeakedSecrets?(query: LeakedSecretQuery): PluginEffect<LeakedSecretPage>;
  /**
   * Close one finding upstream (`ref` from `listLeakedSecrets`). Required when
   * `secretScanning.canResolve` is set. Resolving an already resolved finding
   * must succeed.
   */
  resolveLeakedSecret?(ref: string, resolution: LeakedSecretResolution): PluginEffect<void>;
  /**
   * Whether this connection can run CI jobs of `kind`, checked without
   * starting anything (a dry run, a permission test). Required when the
   * manifest declares `ciExecutor`. See `ci.ts`.
   */
  ciPreflight?(kind: CiExecutorKind, region?: string): PluginEffect<CiPreflightResult>;
  /** Start compute for one CI job. Required with `ciExecutor`. */
  ciStart?(spec: CiStartSpec): PluginEffect<CiHandle>;
  /** How a started job's compute is doing. Required with `ciExecutor`. */
  ciStatus?(handle: CiHandle): PluginEffect<CiComputeStatus>;
  /**
   * Remove a job's compute and everything started with it. Required with
   * `ciExecutor`. Must succeed when it is already gone.
   */
  ciTeardown?(handle: CiHandle): PluginEffect<void>;
  /**
   * Everything carrying the `tagKey` tag in `regions` (the connection's own
   * when empty), live or lingering, so the host can remove what no job
   * owns any more. Required with `ciExecutor`.
   */
  ciListTagged?(tagKey: string, regions: readonly string[]): PluginEffect<CiTaggedCompute[]>;
  /**
   * The files and environment one CI job gets for this connection. Required
   * when the manifest declares `ciCredential`. See `ci.ts`.
   */
  lendCiCredential?(request: CiCredentialRequest): PluginEffect<CiLentMaterial>;
  /**
   * Whether this connection can deploy to `target` in `region`, checked
   * without side effects. Required when the manifest declares `deployTarget`.
   * See `deploy-target.ts`.
   */
  deployPreflight?(target: string, region?: string): PluginEffect<DeployPreflightResult>;
  /**
   * Put one build into the provider as a new version beside the old ones,
   * without serving it. Idempotent by `spec.name` and `spec.releaseId`: a
   * repeat returns the version the first call made. Required with `deployTarget`.
   */
  deployVersion?(spec: DeploySpec): PluginEffect<DeployedVersion>;
  /** How the router reaches a version. Required with `deployTarget`. */
  deployInvokeDetails?(version: DeployedVersion): PluginEffect<DeployInvokeDetails>;
  /**
   * Make a version the provider's own default (an alias, the traffic split),
   * for clients that bypass the router. Required with `deployTarget`; a target
   * with no such notion succeeds without doing anything.
   */
  deployPromote?(version: DeployedVersion): PluginEffect<void>;
  /**
   * Remove one version the host no longer retains. Must succeed when it is
   * already gone, and never remove the last version the host still serves.
   * Required with `deployTarget`.
   */
  deployPrune?(version: DeployedVersion): PluginEffect<void>;
  /**
   * Remove everything deployed under `name` in `region`, every version.
   * Must succeed when it is already gone. Required with `deployTarget`.
   */
  deployTeardown?(target: string, region: string, name: string): PluginEffect<void>;
  /**
   * Everything carrying the `tagKey` tag in `regions`, so the host can reap
   * what no release owns. Required with `deployTarget`.
   */
  deployListTagged?(
    tagKey: string,
    regions: readonly string[],
  ): PluginEffect<DeployTaggedVersion[]>;
  /**
   * Short-lived credentials the router signs invocations of `version` with.
   * Required with `deployTarget` when a target's `invoke` is not `http`.
   */
  deployRouterCredentials?(version: DeployedVersion): PluginEffect<DeployRouterCredentials>;
  /**
   * Invoke a plugin-defined action against a resource, e.g. restart VMs in an
   * instance group. `actionId` is plugin-specific. The host calls this in
   * response to an `ActionNode` whose `action` is `{ type: "plugin-action" }`.
   */
  invokeAction?(
    typeId: string,
    resourceId: string,
    actionId: string,
    accountId: string,
  ): PluginEffect<void>;
  /**
   * Execute a NoSQL document-browser command against a resource. Called by
   * the host when the detail view declares a `noSqlBrowser` capability.
   * `command` is plugin-specific (e.g. "listCollections", "find",
   * "deleteDocument"); `args` carry operation-specific params. The plugin
   * returns whatever payload the UI expects for that command.
   */
  executeNoSqlCommand?(
    typeId: string,
    resourceId: string,
    accountId: string,
    command: string,
    args: (string | number)[],
  ): PluginEffect<unknown>;
  /**
   * Send one round-trip in a chat conversation, streaming token deltas back
   * to the host. Called by the host's Playground tab when the user submits a
   * message. The plugin receives the full message history (including the
   * latest user turn) and yields:
   *   - zero or more `{ kind: "delta", text }` events as tokens arrive,
   *   - then exactly one terminal event: `{ kind: "done", message, usage? }`
   *     on success, or `{ kind: "error", message }` on failure.
   *
   * Plugins that can't stream natively can yield a single `delta` carrying
   * the full text followed by `done`. The host's wire protocol (Electron
   * IPC / NDJSON over HTTP) preserves the stream end-to-end.
   */
  streamChatMessage?(
    typeId: string,
    resourceId: string,
    accountId: string,
    messages: ChatMessage[],
    /**
     * Optional per-turn context. `model` is set when the resource's chat panel
     * declares a model picker (see {@link ChatPanelCapability.models}); plugins
     * whose model is fixed by the resource can ignore it.
     */
    options?: { model?: string },
  ): PluginStream<ChatStreamEvent>;
  /**
   * Paging: the places an alert can be sent (services, alert sources). Required
   * when the manifest declares `paging`. See `paging.ts`.
   */
  listPagingTargets?(): PluginEffect<PagingTarget[]>;
  /**
   * Paging: trigger, acknowledge or resolve one alert on a target under the
   * host's dedup key. The plugin resolves whatever secret the provider needs
   * (a routing key, a source token) from the target id. Throws with a numeric
   * `status` on failure so the host can tell retryable errors from permanent ones.
   */
  sendPagingEvent?(targetId: string, event: PagingEvent): PluginEffect<PagingEventResult>;
  /** Paging: schedules and escalation policies that can name who is on call. */
  listPagingOnCallSources?(): PluginEffect<PagingOnCallSource[]>;
  /** Paging: who is on call on one source at `at` (first level first). */
  resolvePagingOnCall?(sourceId: string, at: Date): PluginEffect<PagingOnCallPerson[]>;
  /** Paging: incidents created or changed since `query.since`. */
  listPagingIncidents?(query: PagingIncidentQuery): PluginEffect<PagingIncident[]>;
  /** Paging: one incident's current state, or null when it no longer exists. */
  getPagingIncident?(incidentId: string): PluginEffect<PagingIncident | null>;
  /** Paging: acknowledge or resolve an incident, returning its new state. */
  updatePagingIncident?(
    incidentId: string,
    update: PagingIncidentUpdate,
  ): PluginEffect<PagingIncident>;
  /** Paging: subscribe `url` to incident events (`webhook.mode: "managed"`). */
  registerPagingWebhook?(url: string): PluginEffect<PagingWebhookRegistration>;
  /** Paging: remove a subscription made by `registerPagingWebhook`. */
  removePagingWebhook?(webhookId: string): PluginEffect<void>;
  /**
   * Just-in-time access: the places a role can be granted (accounts,
   * projects, namespaces). Required when the manifest declares `jitAccess`.
   */
  listJitScopes?(): PluginEffect<JitScope[]>;
  /** Just-in-time access: the roles grantable inside one scope. Required with `jitAccess`. */
  listJitRoles?(scopeId: string): PluginEffect<JitRole[]>;
  /**
   * Just-in-time access: the provider principal for a host member, matched by
   * email, or null when the provider has nobody by that address. Required
   * with `jitAccess`.
   */
  resolveJitPrincipal?(identity: JitIdentity): PluginEffect<JitPrincipal | null>;
  /**
   * Just-in-time access: principals a requester may pick when their name in
   * the provider is not their email. Required when `jitAccess.principalPicker`.
   */
  listJitPrincipals?(query?: string): PluginEffect<JitPrincipal[]>;
  /**
   * Just-in-time access: create (or, on a retry, find) the grant. Idempotent
   * by `spec.grantId`; calling it again with a later `expiresAt` extends a
   * provider-enforced expiry. Required with `jitAccess`.
   */
  grantJitAccess?(spec: JitGrantSpec): PluginEffect<JitGrantResult>;
  /**
   * Just-in-time access: remove the grant. Idempotent: a grant that is
   * already gone (or never finished being created) is a success. Must not
   * need `spec.ref`. Required with `jitAccess`.
   */
  revokeJitAccess?(spec: JitGrantSpec): PluginEffect<void>;
  /**
   * Just-in-time access: whether the grant's access exists upstream. Called
   * before granting (so standing access is never revoked) and after revoking
   * (so a revoke that did not take is raised). Required with `jitAccess`.
   */
  checkJitAccess?(spec: JitGrantSpec): PluginEffect<JitAccessPresence>;
  /**
   * Publish one message to a pub/sub resource: Cloudflare Queue, AWS SQS/SNS/
   * Kinesis/EventBridge, GCP Pub/Sub topic, GCP Cloud Tasks, Azure Service
   * Bus / Event Hub, Kafka topic, etc. Called by the host's Publish tab when
   * the user clicks Send. The plugin parses `payload.body` according to the
   * declared `bodyFormat` and pulls plugin-specific extras (subject,
   * partition key, attributes, ...) out of `payload.extras`. Returns a short
   * confirmation that the host renders under the form.
   */
  publishMessage?(
    typeId: string,
    resourceId: string,
    accountId: string,
    payload: PublishMessagePayload,
  ): PluginEffect<PublishMessageResult>;
  /**
   * Synthesise one clip of speech for the Speech tab's TTS half. Called when
   * the user clicks Synthesize. Return audio the browser can play directly:
   * mp3 wherever the provider offers a choice of container.
   *
   * Only called when `renderDetail` set `speechPanel.modes` to include "tts".
   */
  synthesizeSpeech?(
    typeId: string,
    resourceId: string,
    accountId: string,
    payload: SynthesizeSpeechPayload,
  ): PluginEffect<SynthesizeSpeechResult>;
  /**
   * Transcribe one clip for the Speech tab's STT half. The clip arrives
   * base64-encoded from either the microphone recorder or a file picker; the
   * plugin decodes it and posts it however the provider expects (multipart,
   * raw bytes, or a pre-signed upload followed by a poll).
   *
   * Only called when `renderDetail` set `speechPanel.modes` to include "stt".
   */
  transcribeAudio?(
    typeId: string,
    resourceId: string,
    accountId: string,
    payload: TranscribeAudioPayload,
  ): PluginEffect<TranscribeAudioResult>;
  /**
   * Attach a resource of `sourceTypeId` onto a resource of `targetTypeId`, e.g. a
   * persistent disk onto a VM. Only called when both resources live in the same
   * account and the source type declares the target in its `attachTargets`.
   */
  attachResource?(
    sourceTypeId: string,
    sourceResourceId: string,
    targetTypeId: string,
    targetResourceId: string,
    accountId: string,
  ): PluginEffect<void>;
  /** Create a new resource of the given type. Fields are the raw form values.
   * When creating a child resource from its parent's detail page, `parentResourceId` is the full
   * `{accountId}:{typeId}:{externalId}` id of the parent. */
  createResource?(
    typeId: string,
    accountId: string,
    fields: Record<string, string>,
    parentResourceId?: string,
  ): PluginEffect<ResourceCreateReturn>;
  /**
   * Apply edits to an existing resource. `fields` carries only the keys the
   * user changed (host diffs the form against the current values); plugins
   * should merge against the current upstream state when the provider API
   * needs a full payload. Returns the refreshed `ResourceInstance` so the
   * host can persist the new field/display values without a follow-up
   * `getResource` round-trip. Only called for resource types that declare
   * `supportsUpdate: true`.
   */
  updateResource?(
    typeId: string,
    resourceId: string,
    accountId: string,
    fields: Record<string, string>,
  ): PluginEffect<ResourceInstance>;
  /**
   * Execute a SQL query against a specific resource without using the node SQL driver.
   * Used for providers with REST-based query APIs (e.g. BigQuery).
   * The host calls this in place of the standard sql driver path when present.
   */
  executeQuery?(
    resourceId: string,
    accountId: string,
    sql: string,
  ): PluginEffect<{ rows: Record<string, unknown>[]; durationMs: number }>;
  /**
   * Introspect a specific resource's schema (tables, columns) for SQL autocomplete.
   * Counterpart to introspect() but resource-scoped, for REST-based query providers.
   */
  introspectResource?(resourceId: string, accountId: string): PluginEffect<SqlTableMeta[]>;
  /**
   * Estimate the cost of running a SQL query without executing it (a "dry run").
   * Used by backends that charge per byte scanned (e.g. BigQuery). The host
   * calls this when the user clicks the "Estimate" button in the SQL editor.
   */
  estimateQueryCost?(
    resourceId: string,
    accountId: string,
    sql: string,
  ): PluginEffect<QueryCostEstimate>;
  /**
   * Import secret data into this plugin's target (e.g. create a K8s Secret).
   * Called by the host after resolving all output values from the source resource.
   */
  importSecret?(
    accountId: string,
    config: { namespace: string; secretName: string; data: Record<string, string> },
  ): PluginEffect<void>;
  /**
   * List namespaces available for secret import targeting.
   * The host uses this to populate the namespace dropdown in the secret export modal.
   */
  listNamespacesForImport?(accountId: string): PluginEffect<string[]>;
  /**
   * Fetch the full manifest for a resource as a text string (JSON or YAML).
   * Called when the user opens the manifest editor tab.
   */
  getManifest?(resourceId: string, accountId: string): PluginEffect<string>;
  /**
   * Apply an updated manifest back to the resource.
   * The host is responsible for confirming destructive changes with the user first.
   */
  applyManifest?(resourceId: string, accountId: string, manifest: string): PluginEffect<void>;
  /**
   * Apply arbitrary (possibly multi-document) YAML to this account's target:
   * `kubectl apply -f` equivalent. Used for bulk import of resources by pasting
   * YAML. Returns the number of documents applied.
   */
  importYaml?(accountId: string, yaml: string): PluginEffect<{ applied: number }>;
  /**
   * Return a plain-text "describe" summary for a resource; in the spirit of
   * `kubectl describe`: object status, events, related objects, etc. Called
   * when the user opens the Describe tab.
   */
  describeResource?(typeId: string, resourceId: string, accountId: string): PluginEffect<string>;
  /**
   * Fetch the last N lines of log output for a resource; in the spirit of
   * `kubectl logs`: stdout + stderr of a pod/container. The host polls this
   * periodically when follow mode is on. Plugins should return the list of
   * available containers on the first call so the UI can populate a dropdown.
   */
  getLogs?(
    typeId: string,
    resourceId: string,
    accountId: string,
    params: LogsFetchParams,
  ): PluginEffect<LogsFetchResult>;
  /**
   * List artifacts (images/packages/versions) inside a registry-shaped resource.
   * Only called when the resource's DetailViewSchema declares an artifactRegistry
   * capability. Results are paginated; callers pass back the returned
   * nextPageToken to fetch subsequent pages.
   */
  listArtifacts?(
    typeId: string,
    resourceId: string,
    accountId: string,
    params?: { pageToken?: string; prefix?: string },
  ): PluginEffect<{ items: ArtifactEntry[]; nextPageToken?: string }>;
  /**
   * Generate downloadable credentials for a resource (e.g. AWS access key, GCP SA JSON key).
   * Only called for resource types that declare `credentialFormats`. The host is responsible
   * for showing a reveal-once modal and warning the user that the secret cannot be re-fetched.
   */
  exportCredential?(
    typeId: string,
    resourceId: string,
    accountId: string,
    formatId: string,
  ): PluginEffect<CredentialExport>;
  /**
   * List the versions of a secret-shaped resource (e.g. GCP Secret Manager Secret,
   * AWS Secrets Manager Secret). Only called when the detail view declares
   * `secretVersions`.
   */
  listSecretVersions?(
    typeId: string,
    resourceId: string,
    accountId: string,
  ): PluginEffect<SecretVersion[]>;
  /**
   * Return the decoded plaintext value of a specific version. Plugins should
   * surface an error for versions in `destroyed` state.
   */
  accessSecretVersion?(
    typeId: string,
    resourceId: string,
    accountId: string,
    versionId: string,
  ): PluginEffect<string>;
  /**
   * Add a new version to a secret with the given plaintext value. The new
   * version becomes the latest enabled version.
   */
  addSecretVersion?(
    typeId: string,
    resourceId: string,
    accountId: string,
    value: string,
  ): PluginEffect<SecretVersion>;
  /**
   * Enable, disable, or destroy a specific version. The host confirms the
   * destructive action before dispatching.
   */
  modifySecretVersion?(
    typeId: string,
    resourceId: string,
    accountId: string,
    versionId: string,
    action: SecretVersionMutation,
  ): PluginEffect<SecretVersion>;
}

/** A single field in a credential export, e.g. "Access Key ID" and "Secret Access Key". */
export interface CredentialExportField {
  label: string;
  value: string;
  /** True for fields the UI should mask by default (e.g. secret key). */
  sensitive?: boolean;
  /** Optional short hint to show next to the field, e.g. "Only shown once". */
  hint?: string;
}

/**
 * Result of `exportCredential`. `content` is the primary payload for download (e.g. the full
 * JSON key file). `fields` is optional structured display for credentials that have multiple
 * named parts (e.g. AccessKeyId + SecretAccessKey).
 */
export interface CredentialExport {
  /** Raw payload, already decoded. For `binary-base64` media type this is the base64 string. */
  content: string;
  /** Suggested filename for download. */
  filename: string;
  /** MIME type for download (e.g. "application/json", "text/plain", "application/x-pkcs12"). */
  mimeType: string;
  /** Optional structured fields displayed as a key/value table. */
  fields?: CredentialExportField[];
  /** Short warning shown prominently, e.g. "Save this now: it cannot be retrieved later." */
  warning?: string;
}

/** Parameters passed to `PluginClient.getLogs`. */
export interface LogsFetchParams {
  /** Max lines to return from the tail. */
  tailLines?: number;
  /** Container name to fetch: required when the resource has more than one. */
  container?: string;
  /** If true, fetch logs from the previous container instance (pre-restart). */
  previous?: boolean;
}

/** Return shape of `PluginClient.getLogs`. */
export interface LogsFetchResult {
  /** Raw log text. Each line is a log entry including its trailing newline. */
  text: string;
  /** Container names available for this resource (drives the UI dropdown). */
  containers: string[];
  /** The container the returned `text` came from. */
  activeContainer: string;
}

export interface Plugin extends OAuthPluginHooks {
  manifest: PluginManifest;
  resourceTypes: ResourceTypeDefinition[];
  /** Create a scoped client for a set of credentials: host never exposes raw credentials */
  createClient(credentials: Record<string, string>, services?: HostServices): PluginClient;
  /**
   * Made-up credentials that construct a client without contacting anything, for
   * the conformance tests. Must never match a real token format.
   */
  testCredentials: Readonly<Record<string, string>>;
  /**
   * Optional "eject to Terraform" capability. Declared on the plugin (not the
   * client) because mapping works purely from stored resource state (no
   * credentials or provider API calls) so hosts can export from persisted
   * inventory. Secrets must be referenced as `var.*`, never inlined.
   */
  terraformExport?: TerraformExportCapability;
  /**
   * Ready-to-run remediation commands for a savings finding (orphan, oversized,
   * sleep schedule, idle commitment) on this plugin's resources: provider CLI
   * lines filled with the stored ids, region and target size. Pure string work
   * over synced fields, so it lives on the Plugin (no credentials, no API
   * calls) and runs on every host. Return `[]` for finding kinds or types the
   * plugin has nothing to say about; precede a destructive command with a
   * snapshot/backup command where the provider offers one. Hosts call it
   * through `resolveRemediationCommands`, which catches and validates.
   */
  remediationCommands?(finding: RemediationFinding): RemediationCommand[];
  /**
   * Turn synced deploy/run rows into deploy events for the host's DORA
   * metrics. Pure work over stored fields (no credentials, no API calls), so
   * it lives on the Plugin. Hosts call it through `resolveDeployEvent`, which
   * catches and validates. See `deploy-events.ts`.
   */
  deployEvents?: DeployEventsCapability;
  /**
   * Ready-to-run commands for a seat finding (inactive, duplicate, downgrade):
   * the provider CLI or `curl` against its admin API, filled from the stored
   * seat and its `context`, tokens as placeholders. Same rules and the same
   * defensive caller (`resolveSeatRemediationCommands`) as
   * `remediationCommands`.
   */
  seatRemediationCommands?(finding: SeatRemediationFinding): RemediationCommand[];
  /**
   * Parse the raw body fetched from `manifest.statusFeed.url` into normalized
   * incidents. Required when the manifest declares `statusFeed`. Lives on the
   * Plugin (not the client) because it needs no credentials: the feed is
   * public. Malformed bodies should throw; the host logs the failure against
   * the feed rather than silently treating it as "no incidents".
   */
  parseStatusFeed?(body: string): StatusIncident[];
  /**
   * The public half of the price catalog: required when the manifest declares
   * `priceCatalog` with `requiresCredentials: false`. Lives on the Plugin
   * (not the client) because a public price list needs no account, so the
   * catalog works for an org that has never connected this provider. `services`
   * carries the host's HTTP plumbing when it has one; a plugin may fall back
   * to the global fetch.
   */
  fetchPriceCatalog?(
    request: PriceCatalogRequest,
    services?: HostServices,
  ): PluginEffect<PriceCatalogResult>;
  /**
   * Build the paste-ready least-privilege credential document scoped to the
   * given capability ids (a subset of `manifest.preflight.capabilities`).
   * Required when `manifest.preflight.templateFormat` is set. Lives on the
   * Plugin (not the client) because generating a template needs no
   * credentials: the host offers it even before the user has working keys.
   */
  policyTemplate?(capabilityIds: string[]): PolicyTemplate;
  /**
   * A resource the user just created in the peer pane, as a row of its group, so
   * the host can show it before the next `renderPeerPane`. Pure work over the
   * created resource (no credentials, no API calls), so it lives on the Plugin
   * and works for a cloud account as well as a local one. Omit it and the host
   * draws a plain row from the resource's name and fields.
   */
  peerPaneResource?(resource: ResourceInstance): PeerPaneResource;
  /**
   * Reject credentials that are fine on a user's own machine but unsafe on
   * a shared, multi-tenant server host: anything that would make the host
   * run a local command, read a local file, or otherwise act outside the
   * provider's API (a kubeconfig `exec` plugin, for instance). Returns a
   * user-facing error message, or null when the credentials are acceptable.
   * Only the cloud host calls this, when credentials are entered or
   * probed; the desktop never does. The plugin's own server-side code must
   * still refuse such credentials at use time, since they can also arrive
   * by paths that skip this check.
   */
  validateServerCredentials?(credentials: Record<string, string>): string | null;
  /**
   * Options for a credential field that declares `providerOptions`, loaded
   * from the provider with the (possibly incomplete) credentials entered so
   * far. Lives on the Plugin rather than the client because it runs before an
   * account exists, and `createClient` may require the very field being
   * picked. Throw a user-facing error when the credentials cannot list; the
   * host shows it and lets the user type the value instead. Hosts route
   * requests through `services` exactly as they would for an account, so
   * bastion egress and custom CAs apply.
   */
  listCredentialOptions?(
    fieldKey: string,
    credentials: Record<string, string>,
    services?: HostServices,
  ): PluginEffect<CredentialFieldOption[]>;
  /**
   * Verify and interpret one inbound paging webhook delivery. Required when
   * `manifest.paging.webhook` is set. Lives on the Plugin rather than the
   * client because it needs only the signing secret, not the account's
   * credentials. Must return `valid: false` (never throw) for a bad signature.
   */
  verifyPagingWebhook?(request: PagingWebhookRequest): PluginEffect<PagingWebhookResult>;
}

// Forward declarations: defined in their own modules but used here
import type {
  LeakedSecretPage,
  LeakedSecretQuery,
  LeakedSecretResolution,
  SecretScanningDeclaration,
  TokenFormatDeclaration,
} from "./leaked-secrets.js";
import type { OAuthDeclaration, OAuthHostServices, OAuthPluginHooks } from "./oauth.js";
import type {
  RemediationCommand,
  RemediationFinding,
  SeatRemediationFinding,
} from "./remediation.js";
import type { DeployEventsCapability } from "./deploy-events.js";
import type {
  BusinessMetricSourceDeclaration,
  BusinessMetricSourceDryRun,
  BusinessMetricSourceOption,
  BusinessMetricSourceRange,
  BusinessMetricSourceResult,
} from "./business-metric-source.js";
import type {
  CommitmentRecord,
  CommitmentsCapabilityDeclaration,
  CostCapabilityDeclaration,
  CostEstimate,
  CostFetchRange,
  CostFetchResult,
  CostRow,
} from "./cost.js";
import type { CreditBalance, CreditsCapabilityDeclaration } from "./credits.js";
import type {
  NetworkFlowCapabilityDeclaration,
  NetworkFlowFetchRange,
  NetworkFlowFetchResult,
  NetworkFlowRateCard,
  NetworkFlowRecord,
} from "./network-flow.js";
import type {
  AiModelRateCard,
  AiRequestLogFetchRange,
  AiRequestLogFetchResult,
  AiRequestLogLocation,
  AiRequestLogsCapabilityDeclaration,
} from "./ai-requests.js";
import type { PolicyTemplate, PreflightDeclaration, PreflightResult } from "./preflight.js";
import type {
  CiComputeStatus,
  CiCredentialDeclaration,
  CiCredentialRequest,
  CiExecutorDeclaration,
  CiExecutorKind,
  CiHandle,
  CiLentMaterial,
  CiPreflightResult,
  CiStartSpec,
  CiTaggedCompute,
} from "./ci.js";
import type {
  DeployInvokeDetails,
  DeployPreflightResult,
  DeployRouterCredentials,
  DeploySpec,
  DeployTaggedVersion,
  DeployTargetDeclaration,
  DeployedVersion,
} from "./deploy-target.js";
import type { QuotaCapabilityDeclaration, QuotaUsage } from "./quotas.js";
import type {
  IdleFindingRecord,
  IdleFindingsCapabilityDeclaration,
  IdleScanRequest,
} from "./idle-findings.js";
import type {
  VulnerabilityCapabilityDeclaration,
  VulnerabilityFinding,
} from "./vulnerabilities.js";
import type {
  WarehouseLoadRequest,
  WarehouseLoadResult,
  WarehouseSetupGuide,
  WarehouseSinkDeclaration,
} from "./warehouse-sink.js";
import type {
  PriceCatalogDeclaration,
  PriceCatalogRequest,
  PriceCatalogResult,
} from "./price-catalog.js";
import type { ExtendedSupportCharge } from "./extended-support.js";
import type {
  SeatFetchOptions,
  SeatRecord,
  SeatRef,
  SeatRemovalResult,
  SeatsCapabilityDeclaration,
} from "./seats.js";
import type { StatusFeedDeclaration, StatusIncident } from "./status-feed.js";
import type { ResourceCreateReturn, ResourceInstance } from "./instance.js";
import type {
  ArtifactEntry,
  ChatMessage,
  ChatStreamEvent,
  DashboardStat,
  DetailViewSchema,
  KvListResult,
  MetricSeries,
  PeerPaneResource,
  PeerPaneSchema,
  PublishMessagePayload,
  PublishMessageResult,
  QueryCostEstimate,
  SecretVersion,
  SecretVersionMutation,
  SidebarItemSchema,
  SqlTableMeta,
  StorageObject,
  SynthesizeSpeechPayload,
  SynthesizeSpeechResult,
  TranscribeAudioPayload,
  TranscribeAudioResult,
} from "./schema.js";
import type {
  CreateResourceConfig,
  CreateSizePricingRequest,
  FieldActionResult,
} from "./create.js";
import type { TerraformExportCapability } from "./terraform.js";
import type {
  PagingCapabilityDeclaration,
  PagingEvent,
  PagingEventResult,
  PagingIncident,
  PagingIncidentQuery,
  PagingIncidentUpdate,
  PagingOnCallPerson,
  PagingOnCallSource,
  PagingTarget,
  PagingWebhookRegistration,
  PagingWebhookRequest,
  PagingWebhookResult,
} from "./paging.js";
import type {
  JitAccessDeclaration,
  JitAccessPresence,
  JitGrantResult,
  JitGrantSpec,
  JitIdentity,
  JitPrincipal,
  JitRole,
  JitScope,
} from "./jit-access.js";
