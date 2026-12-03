import { f, rt } from "@infrawrench/plugin-base";

/** `SslPolicy.profile` (Compute v1 discovery document, revision 20261106). */
export const SSL_POLICY_PROFILES = [
  "COMPATIBLE",
  "MODERN",
  "RESTRICTED",
  "FIPS_202205",
  "CUSTOM",
] as const;

/** `SslPolicy.minTlsVersion`. */
export const SSL_POLICY_MIN_TLS_VERSIONS = ["TLS_1_0", "TLS_1_1", "TLS_1_2", "TLS_1_3"] as const;

/** `SslPolicy.postQuantumKeyExchange`. A policy that leaves it out behaves as `DEFAULT`. */
export const SSL_POLICY_PQ_KEY_EXCHANGE = ["DEFAULT", "ENABLED", "DEFERRED"] as const;

/**
 * "Cloud Load Balancing supports P-256, P-384, and X25519 curves", and the
 * curve is not something a policy configures
 * (https://cloud.google.com/load-balancing/docs/ssl-policies-concepts, read
 * 2026-12-03). The `FIPS_202205` profile narrows this to the two NIST curves,
 * which this one field cannot say; both are classical either way.
 */
const CLASSICAL_GROUPS = ["x25519", "secp256r1", "secp384r1"] as const;
const WITH_HYBRID = ["X25519MLKEM768", ...CLASSICAL_GROUPS] as const;

/**
 * `postQuantumKeyExchange` to the key exchange groups the load balancer
 * offers. The meaning depends on the date, in the API's own words:
 *
 * "When set to DEFAULT, or if no SSL Policy is attached to the target proxy,
 * the load balancer disallows X25519MLKEM768 key exchange before October
 * 2026, and allows it afterward. When set to ENABLED, the load balancer
 * allows X25519MLKEM768 key exchange. When set to DEFERRED, the load balancer
 * disallows X25519MLKEM768 key exchange until October 2027, and allows it
 * afterward."
 *
 * October 2026 has passed, so `DEFAULT` and `ENABLED` both offer the hybrid
 * group next to the classical ones (hybrid available, not required, and only
 * on TLS 1.3), and `DEFERRED` is the one value that is classical only.
 * **From October 2027 `DEFERRED` offers the hybrid group too: change its row
 * to `WITH_HYBRID` then.**
 */
export const SSL_POLICY_PQ_GROUPS: Record<string, readonly string[]> = {
  DEFAULT: WITH_HYBRID,
  ENABLED: WITH_HYBRID,
  DEFERRED: CLASSICAL_GROUPS,
};

export const SslPolicyResourceType = rt({
  name: "SSL Policy",
  plural: "SSL Policies",
  pinnable: false,
  id: "ssl-policy",
  iconKey: "shield",
  description:
    "A Compute Engine SSL policy: the TLS versions, cipher suites and key exchange a load balancer offers to clients",
  fields: [
    f("name", "Name", { editable: false }),
    f("scope", "Scope", {
      showcase: true,
      required: false,
      editable: false,
      description: "Global, or the region of a regional policy",
    }),
    f("description", "Description", { required: false }),
    f("profile", "Profile", {
      showcase: true,
      kind: "enum",
      required: false,
      enumValues: [...SSL_POLICY_PROFILES],
      description:
        "Which cipher suites are offered. FIPS_202205 needs a minimum of TLS 1.2, and a minimum of TLS 1.3 needs RESTRICTED",
    }),
    f("minTlsVersion", "Minimum TLS Version", {
      showcase: true,
      kind: "enum",
      required: false,
      enumValues: [...SSL_POLICY_MIN_TLS_VERSIONS],
    }),
    f("postQuantumKeyExchange", "Post-Quantum Key Exchange", {
      showcase: true,
      kind: "enum",
      required: false,
      enumValues: [...SSL_POLICY_PQ_KEY_EXCHANGE],
      description:
        "Whether the load balancer negotiates the hybrid X25519MLKEM768 key exchange with clients that support it. DEFERRED turns it off until October 2027",
      crypto: { role: "kex-setting", values: SSL_POLICY_PQ_GROUPS },
    }),
    f("customFeatures", "Custom Features", {
      required: false,
      editable: false,
      description: "The cipher suites of a CUSTOM profile",
    }),
    f("enabledFeatureCount", "Enabled Features", {
      kind: "number",
      required: false,
      editable: false,
    }),
    f("warnings", "Warnings", { required: false, editable: false }),
  ],
  outputs: [],
  supportsCreate: true,
  supportsUpdate: true,
});
