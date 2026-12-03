/**
 * Quantum readiness: the app's cryptography inventory of an organisation's
 * infrastructure. The inventory itself is not stored (it is computed on read
 * from synced resources, held keys and the latest probes); these tables hold
 * what a computation cannot: the decisions people made about it, the
 * endpoints to probe and what each probe saw.
 *
 * Satellite-schema convention: imports only `core-schema.js`, re-exported
 * from `schema.ts`.
 *
 * No column holds a key, a certificate or anything else of a handshake's
 * reply beyond the named fields: a probe keeps algorithm names, a version
 * string and the server's SSH banner.
 */
import {
  pgTable,
  text,
  boolean,
  integer,
  jsonb,
  timestamp,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { organizations, users } from "./core-schema.js";

/**
 * Accepted assets: "yes, that key is RSA, and it is staying".
 *
 * Keyed by `(organization, asset key)`, the `posture_dismissals` stance: an
 * asset is recomputed on every read and has no row. `asset_key` is
 * `cryptoAssetKey` (client-core), which is made of where the asset is and
 * which algorithm it uses, so a key rotated to another algorithm is a new
 * asset the dismissal does not cover, and a dismissal whose asset is gone is
 * inert. No foreign key on the asset for that reason; cleanup rides the
 * organisation cascade.
 */
export const cryptoDismissals = pgTable(
  "crypto_dismissals",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** `ca1_` and 40 hex characters. */
    assetKey: text("asset_key").notNull(),
    /** The operator's note, when they left one. */
    reason: text("reason"),
    /** Nulled, not cascaded: the decision stays when the person is gone. */
    dismissedBy: text("dismissed_by").references(() => users.id, { onDelete: "set null" }),
    /** When the decision was last made; dismissing again rewrites it. */
    dismissedAt: timestamp("dismissed_at").notNull().defaultNow(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    assetUnique: uniqueIndex("crypto_dismissals_asset_idx").on(t.organizationId, t.assetKey),
  }),
);

/**
 * The endpoints an organisation's probes go to. `manual` rows are added by
 * someone with `org:settings:write`; `discovered` rows are kept in step with
 * synced resources by the `crypto-endpoints` pass, which never touches a
 * manual one.
 *
 * `resource_*` name the first resource a discovered endpoint was read from
 * (and how many name it), for the list to link to. Not foreign keys, the
 * `resource_changes` stance: resource rows are churned by sync.
 *
 * `last_probe_started_at` is the schedule and the claim in one: the pass
 * claims an endpoint by moving it forward, so two replicas never probe the
 * same endpoint, and an endpoint is probed at most once a day.
 */
export const cryptoEndpoints = pgTable(
  "crypto_endpoints",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Lower case, no trailing dot: a hostname or an IP literal. */
    host: text("host").notNull(),
    port: integer("port").notNull(),
    protocol: text("protocol").$type<"tls" | "ssh">().notNull(),
    origin: text("origin").$type<"manual" | "discovered">().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    resourcePluginId: text("resource_plugin_id"),
    resourceAccountId: text("resource_account_id"),
    resourceTypeId: text("resource_type_id"),
    resourceId: text("resource_id"),
    resourceField: text("resource_field"),
    resourceName: text("resource_name"),
    resourceCount: integer("resource_count").notNull().default(0),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    lastProbeStartedAt: timestamp("last_probe_started_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    targetUnique: uniqueIndex("crypto_endpoints_target_idx").on(
      t.organizationId,
      t.host,
      t.port,
      t.protocol,
    ),
    dueIdx: index("crypto_endpoints_due_idx").on(t.enabled, t.lastProbeStartedAt),
  }),
);

/**
 * What a probe of an endpoint saw. The latest few per endpoint are kept
 * (`CRYPTO_ENDPOINT_LIMITS.probesKeptPerEndpoint`); the newest is what the
 * inventory reads. A probe that did not get through has `error_class` and
 * nothing else.
 */
export const cryptoEndpointProbes = pgTable(
  "crypto_endpoint_probes",
  {
    id: text("id").primaryKey(),
    endpointId: text("endpoint_id")
      .notNull()
      .references(() => cryptoEndpoints.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    checkedAt: timestamp("checked_at").notNull(),
    tlsVersion: text("tls_version"),
    negotiatedGroup: text("negotiated_group"),
    /** "yes" | "no" | "unconfirmed"; null when the probe could not test it. */
    hybridSupported: text("hybrid_supported").$type<"yes" | "no" | "unconfirmed">(),
    pqOnlySupported: boolean("pq_only_supported"),
    certificateAlgorithm: text("certificate_algorithm"),
    certificateKeySize: integer("certificate_key_size"),
    certificateCurve: text("certificate_curve"),
    sshBanner: text("ssh_banner"),
    sshKexAlgorithms: jsonb("ssh_kex_algorithms").$type<string[]>(),
    sshHostKeyAlgorithms: jsonb("ssh_host_key_algorithms").$type<string[]>(),
    errorClass: text("error_class"),
  },
  (t) => ({
    endpointIdx: index("crypto_endpoint_probes_endpoint_idx").on(t.endpointId, t.checkedAt),
    orgIdx: index("crypto_endpoint_probes_org_idx").on(t.organizationId, t.checkedAt),
  }),
);

/**
 * Per-organisation settings. A missing row means the shipped defaults:
 * probing on, newly introduced classical cryptography a `should-fix`.
 *
 * `last_discovery_at` is the `crypto-endpoints` pass's claim on the
 * organisation, moved forward when a discovery starts so replicas split the
 * work. It is not a setting and no API writes it.
 */
export const cryptoSettings = pgTable("crypto_settings", {
  organizationId: text("organization_id")
    .primaryKey()
    .references(() => organizations.id, { onDelete: "cascade" }),
  probingEnabled: boolean("probing_enabled").notNull().default(true),
  /** "note" | "should-fix" | "must-fix" */
  defaultNewClassicalSeverity: text("default_new_classical_severity")
    .$type<"note" | "should-fix" | "must-fix">()
    .notNull()
    .default("should-fix"),
  lastDiscoveryAt: timestamp("last_discovery_at"),
  /** Discovered endpoints past the cap at the last discovery: counted, not kept. */
  discoveredOmitted: integer("discovered_omitted").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
