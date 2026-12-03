import { reportUnreadListPart, type ResourceInstance } from "@infrawrench/plugin-base";
import {
  isAccessRefused,
  isArmDeniedOrGone,
  mapBounded,
  ReadBudget,
  startingRow,
} from "../arm-list.js";
import { ARM, extractResourceGroup, listAllPages, type ListerContext } from "./shared.js";

/** The API version the vault lister and the vault create form already use. */
export const KEY_VAULT_API_VERSION = "2023-07-01";

const EC_CURVES: Record<string, string> = {
  "P-256": "ECDSA-P256",
  "P-384": "ECDSA-P384",
  "P-521": "ECDSA-P521",
  "P-256K": "ECDSA-secp256k1",
};

/**
 * `kty`, `keySize` and `curveName` as one algorithm name the quantum readiness
 * inventory reads (`RSA-2048`, `ECDSA-P384`, `AES-256`). A size or curve Azure
 * did not send leaves the bare family; a key type this does not know is passed
 * through as Azure spelled it, for the inventory to classify or call unknown.
 * https://learn.microsoft.com/azure/key-vault/keys/about-keys-details
 */
export function keyVaultKeyAlgorithm(kty: string, keySize: unknown, curveName: string): string {
  const family = kty.replace(/-HSM$/i, "");
  const size = typeof keySize === "number" && keySize > 0 ? `-${keySize}` : "";
  if (family === "RSA") return `RSA${size}`;
  if (family === "EC") return EC_CURVES[curveName] ?? (curveName ? `EC-${curveName}` : "EC");
  // Symmetric keys (`oct`) in Key Vault are AES keys.
  if (family === "oct") return `AES${size}`;
  return kty;
}

/** Seconds since the epoch, as Key Vault writes its dates, to ISO 8601. "" when unset. */
function epochSeconds(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value)
    ? new Date(value * 1000).toISOString()
    : "";
}

/** Whether a rotation policy has an action that rotates the key by itself. */
function rotates(rotationPolicy: unknown): boolean {
  const actions = (rotationPolicy as Record<string, unknown> | undefined)?.["lifetimeActions"];
  if (!Array.isArray(actions)) return false;
  return actions.some((entry: unknown) => {
    const action = (entry as Record<string, unknown> | undefined)?.["action"];
    const type = (action as Record<string, unknown> | undefined)?.["type"];
    return typeof type === "string" && type.toLowerCase() === "rotate";
  });
}

/**
 * The fields that say what a key is. Empty when `props` has no `kty`, which is
 * what the vault's key list returns: its rows carry attributes and the key URI
 * only, and the type, size and curve come from reading the key itself.
 */
function algorithmFields(props: Record<string, unknown> | undefined): Record<string, unknown> {
  const kty = String(props?.["kty"] ?? "");
  if (!kty) return {};
  const curve = String(props?.["curveName"] ?? "");
  const keySize = props?.["keySize"];
  const ops = props?.["keyOps"];
  return {
    keyAlgorithm: keyVaultKeyAlgorithm(kty, keySize, curve),
    keyType: kty,
    keySize: typeof keySize === "number" ? keySize : "",
    curve,
    hsmBacked: /-HSM$/i.test(kty),
    keyOps: Array.isArray(ops) ? ops.join(", ") : "",
    autoRotate: rotates(props?.["rotationPolicy"]),
  };
}

export function mapKeyVaultKey(
  ctx: Pick<ListerContext, "id" | "now">,
  accountId: string,
  rg: string,
  vaultName: string,
  key: Record<string, unknown>,
  details: Record<string, unknown> | undefined,
): ResourceInstance {
  const name = String(key["name"] ?? "");
  const props = key["properties"] as Record<string, unknown> | undefined;
  const detailProps = details?.["properties"] as Record<string, unknown> | undefined;
  const attributes = (detailProps?.["attributes"] ?? props?.["attributes"]) as
    Record<string, unknown> | undefined;
  const externalId = `${rg}/${vaultName}/${name}`;
  return {
    id: ctx.id(accountId, "azure-key-vault-key", externalId),
    pluginId: "azure",
    resourceTypeId: "azure-key-vault-key",
    accountId,
    displayName: `${vaultName}/${name}`,
    fields: {
      name,
      vaultName,
      resourceGroup: rg,
      location: String(key["location"] ?? ""),
      // The list row when it carries them, the key's own read otherwise. With
      // neither, the fields are left out and keep what an earlier sync stored.
      ...algorithmFields(props?.["kty"] ? props : detailProps),
      enabled: (attributes?.["enabled"] as boolean | undefined) ?? true,
      expiresAt: epochSeconds(attributes?.["exp"]),
      notBefore: epochSeconds(attributes?.["nbf"]),
    },
    resolvedOutputs: {
      keyUri: String(detailProps?.["keyUri"] ?? props?.["keyUri"] ?? ""),
      keyUriWithVersion: String(
        detailProps?.["keyUriWithVersion"] ?? props?.["keyUriWithVersion"] ?? "",
      ),
    },
    secretStates: [],
    externalId,
    createdAt: epochSeconds(attributes?.["created"]) || ctx.now(),
    updatedAt: ctx.now(),
  };
}

/**
 * Every key of every vault, through the management API
 * (`Microsoft.KeyVault/vaults/keys`), which a subscription Reader can call and
 * which never returns key material. One list per vault, then one read per key
 * for its type, size and curve, five at a time and inside the list's request
 * budget. A read that fails leaves those fields out.
 * https://learn.microsoft.com/rest/api/keyvault/keyvault/keys
 */
export async function listKeyVaultKeys(
  ctx: ListerContext,
  accountId: string,
): Promise<ResourceInstance[]> {
  const url = `${ARM}/subscriptions/${ctx.subscriptionId}/providers/Microsoft.KeyVault/vaults?api-version=${KEY_VAULT_API_VERSION}`;
  const budget = new ReadBudget();
  const reader = budget.reader(ctx);
  const vaults = await listAllPages(reader, url);
  const place = { vendor: "Azure", path: new URL(url).pathname };

  const perVault = await mapBounded(vaults, async (vault) => {
    const vaultName = String(vault["name"] ?? "");
    const vaultId = String(vault["id"] ?? "");
    const rg = extractResourceGroup(vaultId);
    try {
      const keys = await budget.rows(
        () => listAllPages(reader, `${ARM}${vaultId}/keys?api-version=${KEY_VAULT_API_VERSION}`),
        place,
        vaults.length,
      );
      return keys.map((key) => ({ rg, vaultName, vaultId, key }));
    } catch (err) {
      // A vault deleted since the list above took its keys with it. One this
      // principal can't read still has them: they keep their stored rows.
      if (!isArmDeniedOrGone(err)) throw err;
      if (isAccessRefused(err)) {
        const prefix = ctx.id(accountId, "azure-key-vault-key", `${rg}/${vaultName}/`);
        if (!reportUnreadListPart({ idPrefixes: [prefix] })) throw err;
      }
      return [];
    }
  });
  const rows = perVault.flat();

  return mapBounded(
    rows,
    async ({ rg, vaultName, vaultId, key }) => {
      const props = key["properties"] as Record<string, unknown> | undefined;
      const name = String(key["name"] ?? "");
      const details =
        props?.["kty"] || !name
          ? undefined
          : await budget.hydrate(() =>
              reader.get<Record<string, unknown>>(
                `${ARM}${vaultId}/keys/${encodeURIComponent(name)}?api-version=${KEY_VAULT_API_VERSION}`,
              ),
            );
      return mapKeyVaultKey(ctx, accountId, rg, vaultName, key, details);
    },
    { from: startingRow(rows) },
  );
}
