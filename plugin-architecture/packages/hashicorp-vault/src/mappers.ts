/**
 * Raw Vault shapes (only the fields the plugin reads) and their mapping to
 * `ResourceInstance`s. Field names follow the Vault HTTP API reference
 * (developer.hashicorp.com/vault/api-docs, Vault 1.21, read 2026-10).
 */
import type { ResourceInstance } from "@infrawrench/plugin-base";
import type { CertInfo } from "./x509.js";

export const PLUGIN_ID = "hashicorp-vault";

export interface VaultHealth {
  initialized?: boolean;
  sealed?: boolean;
  standby?: boolean;
  performance_standby?: boolean;
  replication_performance_mode?: string;
  replication_dr_mode?: string;
  server_time_utc?: number;
  version?: string;
  enterprise?: boolean;
  cluster_name?: string;
  cluster_id?: string;
  ha_connection_healthy?: boolean;
  last_request_forwarding_heartbeat_ms?: number;
  clock_skew_ms?: number;
}

export interface VaultSealStatus {
  type?: string;
  initialized?: boolean;
  sealed?: boolean;
  t?: number;
  n?: number;
  progress?: number;
  version?: string;
  build_date?: string;
  storage_type?: string;
  cluster_name?: string;
  recovery_seal?: boolean;
}

export interface VaultLeader {
  ha_enabled?: boolean;
  is_self?: boolean;
  leader_address?: string;
  leader_cluster_address?: string;
  raft_committed_index?: number;
  raft_applied_index?: number;
}

export interface VaultMount {
  type?: string;
  description?: string;
  accessor?: string;
  local?: boolean;
  seal_wrap?: boolean;
  options?: Record<string, string> | null;
  config?: {
    default_lease_ttl?: number;
    max_lease_ttl?: number;
    listing_visibility?: string;
    token_type?: string;
  };
  running_plugin_version?: string;
  deprecation_status?: string;
}

export interface VaultKvMetadata {
  cas_required?: boolean;
  created_time?: string;
  current_version?: number;
  delete_version_after?: string;
  max_versions?: number;
  oldest_version?: number;
  updated_time?: string;
  custom_metadata?: Record<string, string> | null;
  versions?: Record<string, { created_time?: string; deletion_time?: string; destroyed?: boolean }>;
}

export interface VaultPkiRole {
  allowed_domains?: string[] | string;
  allow_subdomains?: boolean;
  allow_bare_domains?: boolean;
  allow_glob_domains?: boolean;
  allow_any_name?: boolean;
  allow_ip_sans?: boolean;
  allow_localhost?: boolean;
  enforce_hostnames?: boolean;
  server_flag?: boolean;
  client_flag?: boolean;
  key_type?: string;
  key_bits?: number;
  ttl?: number;
  max_ttl?: number;
  issuer_ref?: string;
  no_store?: boolean;
}

/**
 * `GET /{mount}/keys/{name}`, minus `keys`: for an asymmetric type that map
 * holds each version's public key, which is never kept. Only the creation
 * time of a version is read from it.
 * https://developer.hashicorp.com/vault/api-docs/secret/transit#read-key and
 * `pathPolicyRead` in builtin/logical/transit/path_keys.go (read 2026-12-03).
 */
export interface VaultTransitKey {
  type?: string;
  /** The newest version's type, which differs from `type` after a rotation with an algorithm change (Enterprise). */
  latest_version_type?: string;
  /** ML-DSA: `44`, `65`, `87`. SLH-DSA: `slh-dsa-sha2-128s` and the like. A hybrid key: its ML-DSA set. */
  parameter_set?: string;
  hybrid_key_type_pqc?: string;
  hybrid_key_type_ec?: string;
  latest_version?: number;
  min_available_version?: number;
  min_decryption_version?: number;
  min_encryption_version?: number;
  deletion_allowed?: boolean;
  exportable?: boolean;
  allow_plaintext_backup?: boolean;
  derived?: boolean;
  convergent_encryption?: boolean;
  /** Seconds; 0 is off. */
  auto_rotate_period?: number;
  imported_key?: boolean;
  supports_encryption?: boolean;
  supports_decryption?: boolean;
  supports_signing?: boolean;
  supports_derivation?: boolean;
  /** Version to a creation time (symmetric: Unix seconds) or an object with `creation_time` (asymmetric). */
  keys?: Record<string, unknown> | null;
}

export interface VaultLease {
  id?: string;
  issue_time?: string;
  expire_time?: string | null;
  last_renewal_time?: string | null;
  renewable?: boolean;
  ttl?: number;
}

export interface VaultTokenInfo {
  accessor?: string;
  creation_time?: number;
  creation_ttl?: number;
  display_name?: string;
  entity_id?: string;
  expire_time?: string | null;
  explicit_max_ttl?: number;
  issue_time?: string;
  meta?: Record<string, string> | null;
  num_uses?: number;
  orphan?: boolean;
  path?: string;
  policies?: string[];
  identity_policies?: string[];
  renewable?: boolean;
  ttl?: number;
  type?: string;
}

export interface VaultAuditDevice {
  type?: string;
  description?: string;
  local?: boolean;
  options?: Record<string, string> | null;
}

/** Separator between a mount and the object inside it in composite ids. */
export const SEP = "::";

export function splitId(id: string): { mount: string; rest: string } {
  const i = id.indexOf(SEP);
  if (i <= 0) throw new Error(`Vault plugin: "${id}" is not a mount-scoped id`);
  return { mount: id.slice(0, i), rest: id.slice(i + SEP.length) };
}

/** `secret/` → `secret`. */
export const trimSlash = (p: string) => p.replace(/^\/+|\/+$/g, "");

export function ttlText(seconds: number | undefined): string | undefined {
  if (seconds === undefined || seconds === null) return undefined;
  if (seconds === 0) return "system default";
  if (seconds % 86400 === 0) return `${seconds / 86400}d`;
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

function instance(
  accountId: string,
  typeId: string,
  externalId: string,
  displayName: string,
  fields: Record<string, string | number | boolean | undefined | null>,
  extra: Partial<ResourceInstance> = {},
): ResourceInstance {
  const now = new Date().toISOString();
  const clean: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null) clean[k] = v;
  return {
    id: `${accountId}:${typeId}:${externalId}`,
    pluginId: PLUGIN_ID,
    resourceTypeId: typeId,
    accountId,
    displayName,
    fields: clean,
    resolvedOutputs: {},
    secretStates: [],
    externalId,
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
}

export function mapCluster(
  accountId: string,
  address: string,
  namespace: string | undefined,
  health: VaultHealth | undefined,
  seal: VaultSealStatus | undefined,
  leader: VaultLeader | undefined,
): ResourceInstance {
  const host = address.replace(/^https?:\/\//, "");
  const sealed = seal?.sealed ?? health?.sealed;
  return instance(
    accountId,
    "vault-cluster",
    host,
    health?.cluster_name || seal?.cluster_name || host,
    {
      address,
      namespace: namespace || undefined,
      version: health?.version ?? seal?.version,
      enterprise: health?.enterprise,
      clusterName: health?.cluster_name ?? seal?.cluster_name,
      clusterId: health?.cluster_id,
      initialized: health?.initialized ?? seal?.initialized,
      sealed,
      sealType: seal?.type,
      storageType: seal?.storage_type,
      threshold: seal?.t,
      shares: seal?.n,
      standby: health?.standby,
      performanceStandby: health?.performance_standby,
      haEnabled: leader?.ha_enabled,
      leaderAddress: leader?.leader_address || undefined,
      isLeader: leader?.is_self,
      replicationPerformance: health?.replication_performance_mode,
      replicationDr: health?.replication_dr_mode,
      raftCommittedIndex: leader?.raft_committed_index,
      raftAppliedIndex: leader?.raft_applied_index,
      buildDate: seal?.build_date,
    },
    { resolvedOutputs: { address, ...(namespace ? { namespace } : {}) } },
  );
}

export function mapMount(accountId: string, path: string, m: VaultMount): ResourceInstance {
  const p = trimSlash(path);
  const version = m.options?.["version"];
  const type = m.type === "kv" && version === "2" ? "kv-v2" : (m.type ?? "");
  return instance(accountId, "vault-mount", p, `${p}/`, {
    path: p,
    type,
    description: m.description ?? "",
    accessor: m.accessor,
    local: m.local,
    sealWrap: m.seal_wrap,
    defaultLeaseTtl: m.config?.default_lease_ttl,
    maxLeaseTtl: m.config?.max_lease_ttl,
    listingVisibility: m.config?.listing_visibility || undefined,
    pluginVersion: m.running_plugin_version || undefined,
    deprecationStatus: m.deprecation_status,
  });
}

export function mapAuthMethod(accountId: string, path: string, m: VaultMount): ResourceInstance {
  const p = trimSlash(path);
  return instance(accountId, "vault-auth-method", p, `${p}/`, {
    path: p,
    type: m.type ?? "",
    description: m.description ?? "",
    accessor: m.accessor,
    local: m.local,
    defaultLeaseTtl: m.config?.default_lease_ttl,
    maxLeaseTtl: m.config?.max_lease_ttl,
    listingVisibility: m.config?.listing_visibility || undefined,
    tokenType: m.config?.token_type,
    pluginVersion: m.running_plugin_version || undefined,
  });
}

export function mapPolicy(accountId: string, name: string, policy?: string): ResourceInstance {
  const rules = policy ? (policy.match(/\bpath\s+"/g) ?? []).length : undefined;
  const builtIn = name === "root" || name === "default";
  return instance(
    accountId,
    "vault-policy",
    name,
    name,
    {
      name,
      paths: rules,
      builtIn,
      grantsSudo: policy ? /"sudo"/.test(policy) : undefined,
    },
    policy !== undefined ? { resolvedOutputs: { policy } } : {},
  );
}

export function mapKvSecret(
  accountId: string,
  mount: string,
  path: string,
  meta?: VaultKvMetadata,
): ResourceInstance {
  const versions = Object.values(meta?.versions ?? {});
  const current =
    meta?.current_version !== undefined ? meta.versions?.[String(meta.current_version)] : undefined;
  return instance(
    accountId,
    "vault-kv-secret",
    `${mount}${SEP}${path}`,
    path,
    {
      mount,
      path,
      currentVersion: meta?.current_version,
      versions: meta ? versions.length : undefined,
      currentDeleted: current
        ? Boolean(current.deletion_time) || Boolean(current.destroyed)
        : undefined,
      createdAt: meta?.created_time,
      updatedAt: meta?.updated_time,
      maxVersions: meta?.max_versions,
      casRequired: meta?.cas_required,
      deleteVersionAfter: meta?.delete_version_after,
      customMetadata: meta?.custom_metadata
        ? Object.entries(meta.custom_metadata)
            .map(([k, v]) => `${k}=${v}`)
            .join(", ")
        : undefined,
    },
    {
      parentResourceId: `${accountId}:vault-mount:${mount}`,
      resolvedOutputs: { path: `${mount}/${path}` },
    },
  );
}

const list = (v: string[] | string | undefined) => (Array.isArray(v) ? v.join(", ") : (v ?? ""));

export function mapPkiRole(
  accountId: string,
  mount: string,
  name: string,
  r?: VaultPkiRole,
): ResourceInstance {
  return instance(
    accountId,
    "vault-pki-role",
    `${mount}${SEP}${name}`,
    name,
    {
      mount,
      name,
      allowedDomains: r ? list(r.allowed_domains) : undefined,
      allowSubdomains: r?.allow_subdomains,
      allowBareDomains: r?.allow_bare_domains,
      allowGlobDomains: r?.allow_glob_domains,
      allowAnyName: r?.allow_any_name,
      allowIpSans: r?.allow_ip_sans,
      allowLocalhost: r?.allow_localhost,
      enforceHostnames: r?.enforce_hostnames,
      serverFlag: r?.server_flag,
      clientFlag: r?.client_flag,
      keyType: r?.key_type,
      keyBits: r?.key_bits,
      keyAlgorithm: r ? pkiRoleKeyAlgorithm(r.key_type, r.key_bits) : undefined,
      ttl: r?.ttl,
      maxTtl: r?.max_ttl,
      issuerRef: r?.issuer_ref,
      noStore: r?.no_store,
    },
    { parentResourceId: `${accountId}:vault-mount:${mount}` },
  );
}

/**
 * The key a PKI role issues with, as one name: `key_type` and `key_bits` only
 * mean something together. `key_bits` 0 is the type's default (RSA 2048, EC
 * P-256) and is ignored for `ed25519` and `ml-dsa`. `any` lets the requester
 * choose, so it stays `any`.
 * https://developer.hashicorp.com/vault/api-docs/secret/pki#create-update-role
 */
export function pkiRoleKeyAlgorithm(keyType?: string, keyBits?: number): string | undefined {
  switch (keyType) {
    case undefined:
    case "":
      return undefined;
    case "rsa":
      return `RSA-${keyBits || 2048}`;
    case "ec":
      return `ECDSA-P${keyBits || 256}`;
    case "ed25519":
      return "Ed25519";
    case "ml-dsa":
      return "ML-DSA";
    default:
      return keyType;
  }
}

/** Vault takes serials colon- or hyphen-separated; ids use hyphens so `::` stays unambiguous. */
export const hyphenSerial = (s: string) => s.replace(/:/g, "-");

export function mapPkiCert(
  accountId: string,
  mount: string,
  serial: string,
  info: CertInfo,
  revocationTime?: number,
): ResourceInstance {
  const s = hyphenSerial(serial);
  const revoked = typeof revocationTime === "number" && revocationTime > 0;
  return instance(
    accountId,
    "vault-pki-cert",
    `${mount}${SEP}${s}`,
    info.commonName ?? s,
    {
      mount,
      serial: s,
      commonName: info.commonName,
      issuer: info.issuerCommonName,
      keyAlgorithm: info.keyAlgorithm,
      notBefore: info.notBefore,
      notAfter: revoked ? undefined : info.notAfter,
      expires: info.notAfter,
      revoked,
      revokedAt: revoked ? new Date(revocationTime! * 1000).toISOString() : undefined,
    },
    { parentResourceId: `${accountId}:vault-mount:${mount}` },
  );
}

const SLH_DSA_SETS = ["128s", "128f", "192s", "192f", "256s", "256f"].flatMap((set) => [
  `slh-dsa-sha2-${set}`,
  `slh-dsa-shake-${set}`,
]);
const HYBRID_EC = {
  "ecdsa-p256": "ECDSA-P256",
  "ecdsa-p384": "ECDSA-P384",
  "ecdsa-p521": "ECDSA-P521",
  ed25519: "Ed25519",
} as const;

/**
 * What `transitKeyAlgorithm` can say, mapped to algorithm names: the `values`
 * of the transit key's `crypto` flag. Types are from "Create key" in
 * https://developer.hashicorp.com/vault/api-docs/secret/transit (read
 * 2026-12-03). The post-quantum and hybrid types are Vault Enterprise only.
 * `managed_key` is left out on purpose: the key lives in an external KMS or
 * HSM and Vault does not say what it is, so it reads as unknown.
 */
export const TRANSIT_KEY_ALGORITHMS: Record<string, string> = {
  "aes128-gcm96": "AES-128",
  "aes256-gcm96": "AES-256",
  "aes128-cbc": "AES-128",
  "aes256-cbc": "AES-256",
  "aes128-cmac": "AES-128",
  "aes192-cmac": "AES-192",
  "aes256-cmac": "AES-256",
  "chacha20-poly1305": "ChaCha20-Poly1305",
  hmac: "HMAC",
  ed25519: "Ed25519",
  "ecdsa-p256": "ECDSA-P256",
  "ecdsa-p384": "ECDSA-P384",
  "ecdsa-p521": "ECDSA-P521",
  "rsa-2048": "RSA-2048",
  "rsa-3072": "RSA-3072",
  "rsa-4096": "RSA-4096",
  // A parameter set Vault did not return: still post-quantum, set unknown.
  "ml-dsa": "ML-DSA",
  "slh-dsa": "SLH-DSA",
  hybrid: "Composite ML-DSA",
  ...Object.fromEntries(["44", "65", "87"].map((set) => [`ml-dsa-${set}`, `ML-DSA-${set}`])),
  ...Object.fromEntries(
    SLH_DSA_SETS.map((set) => [
      set,
      `SLH-DSA-${set.slice("slh-dsa-".length, -1).toUpperCase()}${set.slice(-1)}`,
    ]),
  ),
  ...Object.fromEntries(
    ["44", "65", "87"].flatMap((set) =>
      Object.entries(HYBRID_EC).map(([ec, name]) => [
        `hybrid-ml-dsa-${set}-${ec}`,
        `ML-DSA-${set}-${name}`,
      ]),
    ),
  ),
};

/**
 * One word for what a transit key is, since `type` alone does not say for the
 * three post-quantum types: `ml-dsa` needs its parameter set (`ml-dsa-65`),
 * `slh-dsa` is named by its set (`slh-dsa-sha2-128s`), and `hybrid` is its
 * ML-DSA set and its elliptic curve half (`hybrid-ml-dsa-65-ecdsa-p256`).
 * Every other type is returned as Vault wrote it. The newest version's type
 * wins, because that is the key new signatures and ciphertexts are made with.
 */
export function transitKeyAlgorithm(k: VaultTransitKey): string | undefined {
  const type = (k.latest_version_type || k.type || "").trim().toLowerCase();
  if (!type) return undefined;
  const set = (k.parameter_set ?? "").trim().toLowerCase();
  switch (type) {
    case "ml-dsa":
      return /^(44|65|87)$/.test(set) ? `ml-dsa-${set}` : type;
    case "slh-dsa":
      return SLH_DSA_SETS.includes(set) ? set : type;
    case "hybrid": {
      const ec = (k.hybrid_key_type_ec ?? "").trim().toLowerCase();
      const pqc = (k.hybrid_key_type_pqc ?? "ml-dsa").trim().toLowerCase();
      return pqc === "ml-dsa" && /^(44|65|87)$/.test(set) && ec in HYBRID_EC
        ? `hybrid-ml-dsa-${set}-${ec}`
        : type;
    }
    default:
      return type;
  }
}

/** When a key version was made: Unix seconds for a symmetric key, `creation_time` for an asymmetric one. */
function transitVersionTime(entry: unknown): string | undefined {
  if (typeof entry === "number" && entry > 0) return new Date(entry * 1000).toISOString();
  if (entry && typeof entry === "object") {
    const at = (entry as { creation_time?: unknown }).creation_time;
    if (typeof at === "string" && Number.isFinite(Date.parse(at)))
      return new Date(Date.parse(at)).toISOString();
  }
  return undefined;
}

export function mapTransitKey(
  accountId: string,
  mount: string,
  name: string,
  k?: VaultTransitKey,
): ResourceInstance {
  const versions = Object.keys(k?.keys ?? {})
    .map(Number)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const at = (version: number | undefined) =>
    version === undefined ? undefined : transitVersionTime(k?.keys?.[String(version)]);
  return instance(
    accountId,
    "vault-transit-key",
    `${mount}${SEP}${name}`,
    name,
    {
      mount,
      name,
      type: k?.type,
      keyAlgorithm: k ? transitKeyAlgorithm(k) : undefined,
      parameterSet: k?.parameter_set || undefined,
      hybridKeyTypePqc: k?.hybrid_key_type_pqc || undefined,
      hybridKeyTypeEc: k?.hybrid_key_type_ec || undefined,
      latestVersion: k?.latest_version,
      minAvailableVersion: k?.min_available_version,
      minDecryptionVersion: k?.min_decryption_version,
      minEncryptionVersion: k?.min_encryption_version,
      createdAt: at(versions[0]),
      rotatedAt: at(k?.latest_version ?? versions[versions.length - 1]),
      autoRotatePeriod: k?.auto_rotate_period,
      deletionAllowed: k?.deletion_allowed,
      exportable: k?.exportable,
      allowPlaintextBackup: k?.allow_plaintext_backup,
      derived: k?.derived,
      convergentEncryption: k?.convergent_encryption,
      imported: k?.imported_key,
      supportsEncryption: k?.supports_encryption,
      supportsDecryption: k?.supports_decryption,
      supportsSigning: k?.supports_signing,
      supportsDerivation: k?.supports_derivation,
    },
    {
      parentResourceId: `${accountId}:vault-mount:${mount}`,
      resolvedOutputs: { name, path: `${mount}/keys/${name}` },
    },
  );
}

export function mapLease(accountId: string, id: string, l?: VaultLease): ResourceInstance {
  const prefix = id.split("/").slice(0, -1).join("/");
  return instance(accountId, "vault-lease", id, id.split("/").slice(-2).join("/"), {
    leaseId: id,
    prefix,
    issueTime: l?.issue_time,
    expireTime: l?.expire_time ?? undefined,
    lastRenewal: l?.last_renewal_time ?? undefined,
    renewable: l?.renewable,
    ttl: l?.ttl,
  });
}

export function mapToken(accountId: string, t: VaultTokenInfo): ResourceInstance {
  const accessor = t.accessor ?? "";
  const policies = [...(t.policies ?? []), ...(t.identity_policies ?? [])];
  return instance(accountId, "vault-token", accessor, t.display_name || accessor, {
    accessor,
    displayName: t.display_name,
    policies: policies.join(", "),
    root: policies.includes("root"),
    path: t.path,
    type: t.type,
    createdAt: t.creation_time ? new Date(t.creation_time * 1000).toISOString() : t.issue_time,
    expireTime: t.expire_time ?? undefined,
    neverExpires: !t.expire_time,
    ttl: t.ttl,
    renewable: t.renewable,
    orphan: t.orphan,
    numUses: t.num_uses,
    entityId: t.entity_id || undefined,
    meta: t.meta
      ? Object.entries(t.meta)
          .map(([k, v]) => `${k}=${v}`)
          .join(", ")
      : undefined,
  });
}

export function mapAudit(accountId: string, path: string, a: VaultAuditDevice): ResourceInstance {
  const p = trimSlash(path);
  return instance(accountId, "vault-audit-device", p, `${p}/`, {
    path: p,
    type: a.type ?? "",
    description: a.description ?? "",
    local: a.local,
    options: a.options
      ? Object.entries(a.options)
          .map(([k, v]) => `${k}=${v}`)
          .join(", ")
      : undefined,
    filePath: a.options?.["file_path"],
  });
}
