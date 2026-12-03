import type { CreateResourceConfig, ResourceInstance } from "@infrawrench/plugin-base";
import { listAllPages } from "./arm-list.js";
import { ARM, type AzureCreateContext } from "./create-handlers-shared.js";
import { KEY_VAULT_API_VERSION, mapKeyVaultKey } from "./resource-listers/key-vault-keys.js";
import { extractResourceGroup } from "./resource-listers/shared.js";

/**
 * What the management API's create accepts: `kty` with `keySize` (RSA) or
 * `curveName` (EC). Key Vault has no post-quantum key type to offer.
 * https://learn.microsoft.com/azure/key-vault/keys/about-keys-details
 */
const KEY_KINDS: Record<string, { label: string; kty: string; keySize?: number; curve?: string }> =
  {
    "RSA-2048": { label: "RSA 2048", kty: "RSA", keySize: 2048 },
    "RSA-3072": { label: "RSA 3072", kty: "RSA", keySize: 3072 },
    "RSA-4096": { label: "RSA 4096", kty: "RSA", keySize: 4096 },
    "EC-P-256": { label: "EC P-256", kty: "EC", curve: "P-256" },
    "EC-P-384": { label: "EC P-384", kty: "EC", curve: "P-384" },
    "EC-P-521": { label: "EC P-521", kty: "EC", curve: "P-521" },
    "EC-P-256K": { label: "EC P-256K (secp256k1)", kty: "EC", curve: "P-256K" },
  };

export async function getKeyVaultKeyCreateConfig(
  ctx: AzureCreateContext,
): Promise<CreateResourceConfig> {
  const vaults = await listAllPages<{ id: string; name: string }>(
    ctx,
    `${ARM}/subscriptions/${ctx.subscriptionId}/providers/Microsoft.KeyVault/vaults?api-version=${KEY_VAULT_API_VERSION}`,
  );
  return {
    fields: [
      {
        key: "vault",
        label: "Key Vault",
        kind: "select",
        required: true,
        options: vaults.map((v) => ({
          id: `${extractResourceGroup(v.id)}/${v.name}`,
          label: `${v.name} (${extractResourceGroup(v.id)})`,
        })),
      },
      {
        key: "name",
        label: "Key Name",
        kind: "text",
        required: true,
        description: "1-127 letters, digits and hyphens",
      },
      {
        key: "keyKind",
        label: "Key Type",
        kind: "select",
        required: true,
        defaultValue: "RSA-3072",
        options: Object.entries(KEY_KINDS).map(([id, kind]) => ({ id, label: kind.label })),
      },
      {
        key: "protection",
        label: "Protection",
        kind: "select",
        required: true,
        defaultValue: "software",
        options: [
          { id: "software", label: "Software" },
          { id: "hsm", label: "HSM (Premium vaults only)" },
        ],
      },
    ],
  };
}

export async function createKeyVaultKey(
  ctx: AzureCreateContext,
  accountId: string,
  fields: Record<string, string>,
): Promise<ResourceInstance> {
  const [rg, vaultName] = (fields["vault"] ?? "").split("/");
  const name = fields["name"] ?? "";
  if (!rg || !vaultName) throw new Error("Choose the Key Vault to create the key in");
  if (!/^[0-9a-zA-Z-]{1,127}$/.test(name)) {
    throw new Error("A key name is 1-127 letters, digits and hyphens");
  }
  const kind = KEY_KINDS[fields["keyKind"] ?? "RSA-3072"];
  if (!kind) throw new Error(`Unknown key type "${fields["keyKind"]}"`);
  const kty = fields["protection"] === "hsm" ? `${kind.kty}-HSM` : kind.kty;

  // Creates the first version of the key. If the key already exists, Azure
  // returns it unchanged.
  const result = await ctx.put<Record<string, unknown>>(
    `${ARM}/subscriptions/${ctx.subscriptionId}/resourceGroups/${rg}/providers/Microsoft.KeyVault/vaults/${vaultName}/keys/${name}?api-version=${KEY_VAULT_API_VERSION}`,
    {
      properties: {
        kty,
        ...(kind.keySize ? { keySize: kind.keySize } : {}),
        ...(kind.curve ? { curveName: kind.curve } : {}),
      },
    },
  );
  const props = (result["properties"] ?? {}) as Record<string, unknown>;
  return mapKeyVaultKey(
    { id: ctx.makeId, now: () => new Date().toISOString() },
    accountId,
    rg,
    vaultName,
    {
      ...result,
      name,
      properties: {
        kty,
        ...(kind.keySize ? { keySize: kind.keySize } : {}),
        ...(kind.curve ? { curveName: kind.curve } : {}),
        ...props,
      },
    },
    undefined,
  );
}
