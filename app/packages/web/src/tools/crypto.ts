/**
 * Quantum readiness tools: the MCP/chat view of the cryptography inventory.
 * The inventory is computed on read from synced resource fields, the keys
 * Infrawrench holds and stored endpoint probes (server-core `crypto/feed.ts`);
 * reading it calls no provider and opens no connection.
 *
 * Mirrors the posture tools (`list_posture_findings` and friends in
 * `./generic`) and the HTTP routes (`http/domains/crypto/`): the same
 * permissions and the same audit actions, so a dismissal made through chat is
 * indistinguishable from one made in the UI except for its `source`.
 */
import { Schema } from "effect";
import { maxLength, pattern } from "@infrawrench/api-contract/schemas";
import {
  CRYPTO_ASSET_KEY_PATTERN,
  CRYPTO_DISMISSAL_REASON_MAX_LENGTH,
  CRYPTO_INVENTORY_SOURCES,
  QUANTUM_STATUSES,
  type CryptoAssetRow,
  type CryptoInventorySource,
  type CryptoPriority,
  type QuantumStatus,
} from "@infrawrench/client-core";
import { dismissCryptoAsset, restoreCryptoAsset } from "@infrawrench/server-core/crypto/dismissals";
import { listCryptoEndpoints } from "@infrawrench/server-core/crypto/endpoints";
import { CryptoInputError } from "@infrawrench/server-core/crypto/errors";
import {
  countCryptoInventory,
  filterCryptoInventory,
  listCryptoInventory,
  type CryptoInventory,
} from "@infrawrench/server-core/crypto/feed";
import { hasPermission } from "@infrawrench/server-core/permissions/catalog";
import { pluginsAllowedFor } from "@infrawrench/server-core/agent-links/scopes";
import { logAudit } from "../services/audit";
import { effectiveToolPermissions } from "./permissions";
import { err, ok, type ToolDefinition } from "./types";

/** Default and ceiling for `limit`: an inventory can hold thousands of assets. */
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;

const ENDPOINT_STATUSES = [
  "vulnerable",
  "unknown",
  "hybrid",
  "pq",
  "unreachable",
  "not-probed",
] as const;

const AssetKey = Schema.String.check(pattern(CRYPTO_ASSET_KEY_PATTERN));

export function cryptoTools(): ToolDefinition[] {
  return [
    {
      name: "list_crypto_assets",
      title: "List cryptography assets",
      description:
        "The organization's inventory of public-key cryptography, for quantum readiness: " +
        "the algorithms its synced resources use (KMS keys, certificates, TLS policies, SSH " +
        "keys), the keys Infrawrench holds for it, and what its TLS and SSH endpoints " +
        "negotiated when last probed. Each asset has a `status` (`vulnerable`: RSA, " +
        "Diffie-Hellman and elliptic-curve algorithms a quantum computer breaks; `hybrid`; " +
        "`pq`; `not-affected`; `unknown`, which is not safe, only unread) and a `priority` " +
        "(1: key exchange and encryption, exposed to harvest-now-decrypt-later; 2: " +
        "certificates, host keys and stored keys; 3: short-lived signatures and SSH user " +
        "keys; 4: nothing to migrate). Most urgent first. `key` is what a dismissal is " +
        "recorded against. Purely a read over stored state; no provider API calls and no " +
        "connections. Code in repositories is not here. Assets the organization has dismissed " +
        "are excluded unless you ask for them.",
      inputSchema: {
        source: Schema.optionalKey(
          Schema.Literals(CRYPTO_INVENTORY_SOURCES).annotate({
            description:
              "`infrastructure`: synced resource fields. `endpoint`: what a probed endpoint " +
              "negotiated. `held-key`: a key Infrawrench stores.",
          }),
        ),
        status: Schema.optionalKey(
          Schema.Literals(QUANTUM_STATUSES).annotate({
            description: "Only return assets of this status.",
          }),
        ),
        priority: Schema.optionalKey(
          Schema.Literals([1, 2, 3, 4]).annotate({
            description: "Only return assets of this priority; 1 is the most urgent.",
          }),
        ),
        accountId: Schema.optionalKey(
          Schema.String.annotate({
            description:
              "Only assets on resources of this connected account (see list_accounts). " +
              "Endpoint and held-key assets belong to no account and are left out.",
          }),
        ),
        dismissed: Schema.optionalKey(
          Schema.Boolean.annotate({
            description:
              "true: list the assets the organization has dismissed (each with who accepted " +
              "it, when, and why) in place of the live ones.",
          }),
        ),
        limit: Schema.optionalKey(
          Schema.Int.check(
            Schema.isGreaterThanOrEqualTo(1),
            Schema.isLessThanOrEqualTo(MAX_LIMIT),
          ).annotate({
            description: `Maximum assets to return (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}).`,
          }),
        ),
      },
      risk: "read",
      // Mirrors `GET /crypto/assets`.
      permission: "resources:read",
      handler: async (input, auth) => {
        const granted = await effectiveToolPermissions(auth);
        // The organisation's SSH keys are named in the inventory only for a
        // caller who could list them anyway, as on the HTTP route.
        const full = await listCryptoInventory(auth.organizationId, {
          includeSshKeys: hasPermission(granted, "ssh-keys:read"),
        });
        // A provider-narrowed principal (an agent limited to some providers)
        // reads only those providers' resources. The gate pinned the call to
        // an allowed account; this narrows the whole inventory as well, so
        // every count below describes only what it may read.
        const allowedPlugins = hasPermission(granted, "resources:read")
          ? null
          : (pluginsAllowedFor(granted, "resources:read") ?? []);
        const inventory = allowedPlugins ? narrowToPlugins(full, allowedPlugins) : full;
        const limit = (input["limit"] as number | undefined) ?? DEFAULT_LIMIT;
        const list = filterCryptoInventory(inventory, {
          source: input["source"] as CryptoInventorySource | undefined,
          status: input["status"] as QuantumStatus | undefined,
          priority: input["priority"] as CryptoPriority | undefined,
          accountId: input["accountId"] as string | undefined,
          dismissed: input["dismissed"] === true,
          limit,
        });
        return ok({
          assets: list.assets,
          matchedCount: list.totalCount,
          truncated: list.totalCount > list.assets.length,
          matchedCounts: list.counts,
          // Counts always describe the whole (readable) live inventory so a
          // filtered view still shows the overall picture.
          totalCount: inventory.assets.length,
          counts: countCryptoInventory(inventory.assets),
          // Always reported as a number so a reader can tell "clean" from
          // "quiet because somebody accepted it"; the rows are opt-in.
          dismissedCount: inventory.dismissed.length,
          generatedAt: list.generatedAt,
        });
      },
    },

    {
      name: "list_crypto_endpoints",
      title: "List probed cryptography endpoints",
      description:
        "The TLS and SSH endpoints the organization's quantum readiness inventory probes: " +
        "those discovered from synced resources and SSH hosts it connects to, and those added " +
        "by hand. Each has its latest probe (TLS version, negotiated group, whether a hybrid " +
        "post-quantum key exchange is supported, the certificate's key, or an SSH server's " +
        "key exchange and host key algorithms) and a `status`: `vulnerable`, `hybrid`, `pq`, " +
        "`unknown`, `unreachable` (the probe did not get through, which says nothing about " +
        "the endpoint) or `not-probed`. Reads stored probes only; it does not connect to " +
        "anything.",
      inputSchema: {
        status: Schema.optionalKey(
          Schema.Literals(ENDPOINT_STATUSES).annotate({
            description: "Only return endpoints of this status.",
          }),
        ),
        protocol: Schema.optionalKey(
          Schema.Literals(["tls", "ssh"]).annotate({
            description: "Only return endpoints probed with this protocol.",
          }),
        ),
      },
      risk: "read",
      // Mirrors `GET /crypto/endpoints`.
      permission: "resources:read",
      handler: async (input, auth) => {
        const status = input["status"] as string | undefined;
        const protocol = input["protocol"] as string | undefined;
        const list = await listCryptoEndpoints(auth.organizationId);
        const endpoints = list.endpoints.filter(
          (e) => (!status || e.status === status) && (!protocol || e.protocol === protocol),
        );
        return ok({
          endpoints,
          matchedCount: endpoints.length,
          totalCount: list.endpoints.length,
          probingEnabled: list.probingEnabled,
          discoveredOmitted: list.discoveredOmitted,
          limits: list.limits,
        });
      },
    },

    {
      name: "dismiss_crypto_asset",
      title: "Dismiss a cryptography asset",
      description:
        "Accept one asset of the cryptography inventory as a known, intentional risk: it " +
        "leaves the list and the counts. Use only when the user has said the asset is " +
        "accepted (a key due for retirement, a system outside the migration); this silences " +
        "a security finding. The asset keeps being computed and the dismissal is reversible " +
        "with restore_crypto_asset, so nothing is destroyed. A dismissal covers one asset " +
        "with one algorithm: a rotated key is a new asset. Identify the asset by the `key` " +
        "list_crypto_assets returns.",
      inputSchema: {
        // Checked here so a malformed key is a tool-input error; the HTTP
        // route guards this, and this second entry point has to as well.
        assetKey: AssetKey.annotate({
          description: "The asset's `key`, as list_crypto_assets returns it.",
        }),
        reason: Schema.optionalKey(
          Schema.String.check(maxLength(CRYPTO_DISMISSAL_REASON_MAX_LENGTH)).annotate({
            description: "Why this asset is acceptable, recorded with the dismissal.",
          }),
        ),
      },
      risk: "write",
      // Mirrors `POST /crypto/dismissals`: the trust level of changing the
      // resource the asset is on, so members cannot silence what they can read.
      permission: "resources:write",
      handler: async (input, auth) => {
        try {
          const dismissal = await dismissCryptoAsset(auth.organizationId, {
            assetKey: input["assetKey"] as string,
            reason: (input["reason"] as string | undefined) ?? null,
            userId: auth.userId,
          });
          void logAudit({
            organizationId: auth.organizationId,
            userId: auth.userId,
            action: "crypto.asset.dismissed",
            entityType: "crypto-asset",
            entityId: dismissal.assetKey,
            metadata: { reason: dismissal.reason, source: auth.source },
          });
          return ok({ dismissed: dismissal });
        } catch (error) {
          if (error instanceof CryptoInputError) return err(error.message);
          throw error;
        }
      },
    },

    {
      name: "restore_crypto_asset",
      title: "Restore a dismissed cryptography asset",
      description:
        "Undo a dismissal; the asset returns to the cryptography inventory and its counts. " +
        "Use when an accepted risk is no longer acceptable, or when an asset was dismissed by " +
        "mistake. list_crypto_assets with `dismissed: true` shows the dismissed assets and " +
        "their keys.",
      inputSchema: {
        assetKey: AssetKey.annotate({ description: "The dismissed asset's `key`." }),
      },
      risk: "write",
      // Mirrors `DELETE /crypto/dismissals`.
      permission: "resources:write",
      handler: async (input, auth) => {
        const assetKey = (input["assetKey"] as string).trim();
        const restored = await restoreCryptoAsset(auth.organizationId, assetKey);
        if (!restored) return err("That asset is not dismissed.");
        void logAudit({
          organizationId: auth.organizationId,
          userId: auth.userId,
          action: "crypto.asset.restored",
          entityType: "crypto-asset",
          entityId: assetKey,
          metadata: { source: auth.source },
        });
        return ok({ restored: { assetKey } });
      },
    },
  ];
}

/**
 * The inventory with everything outside `plugins` removed, for a
 * provider-narrowed caller: only assets on resources of those providers.
 * Endpoints and held keys belong to no provider, so such a caller reads none
 * of them. A plugin id of `*` (a wildcard grant) keeps everything.
 */
function narrowToPlugins(inventory: CryptoInventory, plugins: readonly string[]): CryptoInventory {
  if (plugins.includes("*")) return inventory;
  const keep = (asset: CryptoAssetRow) =>
    asset.location.kind === "resource" && plugins.includes(asset.location.pluginId);
  return {
    ...inventory,
    assets: inventory.assets.filter(keep),
    dismissed: inventory.dismissed.filter(keep),
  };
}
