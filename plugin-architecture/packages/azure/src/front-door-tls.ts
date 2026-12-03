/**
 * Azure Front Door (Standard and Premium) TLS key exchange policies: which
 * groups a custom domain or a default `*.azurefd.net` domain offers clients.
 *
 * Policy names and the two service-managed sets are from
 * https://learn.microsoft.com/azure/frontdoor/tls-key-exchange-policy
 * (dated 2026-11-03, read 2026-12-03). The fields are
 * `properties.tlsSettings.serverTlsGroupPolicy` and
 * `properties.tlsSettings.serverTlsGroups` on a custom domain, added in API
 * version 2026-07-01 (`AFDDomainHttpsParameters` in Azure/azure-rest-api-specs,
 * `specification/cdn/resource-manager/Microsoft.Cdn/Cdn/models.tsp`).
 * Hybrid groups are only negotiated on TLS 1.3.
 */

/** The API version that first carries the key exchange policy. */
export const FRONT_DOOR_API_VERSION = "2026-07-01";

/** Azure's group names, in the order the documentation lists them. */
export const FRONT_DOOR_TLS_GROUPS = [
  "SecP256r1MLKEM768",
  "SecP384r1MLKEM1024",
  "X25519MLKEM768",
  "prime256v1",
  "secp384r1",
  "secp521r1",
  "X25519",
] as const;

/**
 * The groups of the two service-managed policies. `Custom` has no row: its
 * groups are whatever the domain's `serverTlsGroups` says.
 */
export const FRONT_DOOR_MANAGED_GROUP_POLICIES: Record<string, readonly string[]> = {
  Standard: ["SecP256r1MLKEM768", "X25519MLKEM768", "prime256v1", "secp384r1", "secp521r1"],
  Enhanced: ["SecP256r1MLKEM768", "prime256v1", "secp384r1", "secp521r1"],
};

/**
 * "Standard is the default key exchange policy for new and existing profiles
 * ... Custom domains use Standard unless you select another policy. Default
 * Front Door domains always use Standard."
 */
export const FRONT_DOOR_DEFAULT_GROUP_POLICY = "Standard";

export const FRONT_DOOR_GROUP_POLICIES = ["Standard", "Enhanced", "Custom"] as const;

/**
 * Each group Azure names, mapped to the algorithm name the quantum readiness
 * inventory reads. A group Azure adds later is not here and reads as unknown.
 */
export const FRONT_DOOR_TLS_GROUP_VALUES: Record<string, string> = {
  SecP256r1MLKEM768: "SecP256r1MLKEM768",
  SecP384r1MLKEM1024: "SecP384r1MLKEM1024",
  X25519MLKEM768: "X25519MLKEM768",
  prime256v1: "secp256r1",
  secp384r1: "secp384r1",
  secp521r1: "secp521r1",
  X25519: "x25519",
};

/**
 * The groups a domain offers, comma-separated: the documented set for a
 * service-managed policy, the domain's own list for `Custom`. "" when the
 * policy is one this table does not know, or `Custom` came with no list, so
 * the inventory reads it as unknown rather than as a guess.
 */
export function frontDoorEffectiveGroups(policy: string, customGroups: unknown): string {
  const managed = FRONT_DOOR_MANAGED_GROUP_POLICIES[policy];
  if (managed) return managed.join(",");
  if (policy !== "Custom" || !Array.isArray(customGroups)) return "";
  return customGroups.filter((g): g is string => typeof g === "string" && g !== "").join(",");
}
