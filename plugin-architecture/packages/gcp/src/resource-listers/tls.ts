import {
  certificateKeyAlgorithm,
  reportUnreadListPart,
  type ResourceInstance,
} from "@infrawrench/plugin-base";
import { CA_KEY_SPEC_ALGORITHMS } from "../resources/certificate-authority.js";
import { isApiDisabled, lastSegment, paginateAggregated, type ListerContext } from "./shared.js";

type Row = Record<string, unknown>;

function record(value: unknown): Row | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Row)
    : undefined;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/** `locations/{location}` out of a full resource name. */
function locationOf(fullName: string): string {
  return fullName.split("/locations/")[1]?.split("/")[0] ?? "";
}

/**
 * Certificate Manager and CA Service are off in most projects. That reads as
 * none, and the type's stored rows are kept while it stays off, as the KMS
 * listers do.
 */
async function noneWhileApiIsOff<T>(idPrefix: string, read: () => Promise<T[]>): Promise<T[]> {
  try {
    return await read();
  } catch (err) {
    if (!isApiDisabled(err) || !reportUnreadListPart({ idPrefixes: [idPrefix] })) throw err;
    return [];
  }
}

/**
 * Global and regional SSL policies in one aggregated read. The external id is
 * the policy's path under the project (`global/sslPolicies/{name}` or
 * `regions/{region}/sslPolicies/{name}`), which is what get, patch and delete
 * take.
 */
export async function listSslPolicies(
  ctx: ListerContext,
  accountId: string,
  p: string,
): Promise<ResourceInstance[]> {
  const items = await paginateAggregated<Row>(
    ctx,
    `https://compute.googleapis.com/compute/v1/projects/${p}/aggregated/sslPolicies`,
    "sslPolicies",
  );
  return items.map((policy) => sslPolicyInstance(ctx, accountId, policy));
}

export function sslPolicyInstance(
  ctx: Pick<ListerContext, "id" | "now">,
  accountId: string,
  policy: Row,
): ResourceInstance {
  const name = String(policy["name"]);
  const region = lastSegment(policy["region"]);
  const externalId = region
    ? `regions/${region}/sslPolicies/${name}`
    : `global/sslPolicies/${name}`;
  const warnings = Array.isArray(policy["warnings"]) ? policy["warnings"] : [];
  return {
    id: ctx.id(accountId, "ssl-policy", externalId),
    pluginId: "gcp",
    resourceTypeId: "ssl-policy",
    accountId,
    displayName: name,
    fields: {
      name,
      scope: region || "global",
      description: String(policy["description"] ?? ""),
      profile: String(policy["profile"] ?? ""),
      minTlsVersion: String(policy["minTlsVersion"] ?? ""),
      // A policy that does not set it behaves as DEFAULT, in the API's words.
      postQuantumKeyExchange: String(policy["postQuantumKeyExchange"] ?? "DEFAULT"),
      customFeatures: strings(policy["customFeatures"]).join(", "),
      enabledFeatureCount: strings(policy["enabledFeatures"]).length,
      warnings: warnings
        .map((w) => String(record(w)?.["message"] ?? record(w)?.["code"] ?? ""))
        .filter(Boolean)
        .join("; "),
    },
    resolvedOutputs: {},
    secretStates: [],
    externalId,
    createdAt: String(policy["creationTimestamp"] ?? ctx.now()),
    updatedAt: ctx.now(),
  };
}

/**
 * Certificate Manager certificates in every location (`locations/-`). The
 * list returns each certificate's PEM chain, leaf first; only the leaf's key
 * algorithm is kept, never the certificate.
 */
export async function listCertificateManagerCertificates(
  ctx: ListerContext,
  accountId: string,
  p: string,
): Promise<ResourceInstance[]> {
  const typeId = "certificate-manager-certificate";
  const items = await noneWhileApiIsOff(ctx.id(accountId, typeId, ""), () =>
    ctx.paginate<Row>(
      `https://certificatemanager.googleapis.com/v1/projects/${p}/locations/-/certificates`,
      "certificates",
    ),
  );
  return items.map((cert) => {
    const fullName = String(cert["name"]);
    const name = lastSegment(fullName);
    const managed = record(cert["managed"]);
    const identity = record(cert["managedIdentity"]);
    const type = managed ? "MANAGED" : identity ? "MANAGED_IDENTITY" : "SELF_MANAGED";
    // Before a managed certificate is issued this holds the requested domains.
    const sans = strings(cert["sanDnsnames"]);
    const domains = (sans.length > 0 ? sans : strings(managed?.["domains"])).join(", ");
    return {
      id: ctx.id(accountId, typeId, fullName),
      pluginId: "gcp",
      resourceTypeId: typeId,
      accountId,
      displayName: name,
      fields: {
        name,
        location: locationOf(fullName),
        type,
        // A self-managed certificate has no provisioning state: it is there.
        state: String(managed?.["state"] ?? identity?.["state"] ?? "ACTIVE"),
        scope: String(cert["scope"] ?? "DEFAULT"),
        domains,
        expireTime: String(cert["expireTime"] ?? ""),
        // A managed certificate still provisioning has no chain yet.
        keyAlgorithm: certificateKeyAlgorithm(String(cert["pemCertificate"] ?? "")) ?? "",
        issuanceConfig: lastSegment(managed?.["issuanceConfig"]),
        inUse: Array.isArray(cert["usedBy"]) && cert["usedBy"].length > 0,
        description: String(cert["description"] ?? ""),
      },
      resolvedOutputs: { domains },
      secretStates: [],
      externalId: fullName,
      createdAt: String(cert["createTime"] ?? ctx.now()),
      updatedAt: String(cert["updateTime"] ?? ctx.now()),
    };
  });
}

/** One allowed key type of a pool's issuance policy, in a few words. */
function describeAllowedKeyType(value: unknown): string {
  const type = record(value);
  const rsa = record(type?.["rsa"]);
  if (rsa) {
    // int64 fields arrive as strings; zero or absent is no bound of the pool's own.
    const min = Number(rsa["minModulusSize"] ?? 0);
    const max = Number(rsa["maxModulusSize"] ?? 0);
    if (min > 0 && max > 0) return min === max ? `RSA ${min}` : `RSA ${min} to ${max}`;
    if (min > 0) return `RSA ${min} or larger`;
    if (max > 0) return `RSA up to ${max}`;
    return "RSA";
  }
  const curve = record(type?.["ellipticCurve"]);
  if (curve) {
    const algorithm = String(curve["signatureAlgorithm"] ?? "");
    if (algorithm === "ECDSA_P256") return "ECDSA P-256";
    if (algorithm === "ECDSA_P384") return "ECDSA P-384";
    if (algorithm === "EDDSA_25519") return "Ed25519";
    return "Any elliptic curve";
  }
  return "";
}

/** CA pools in every location (`locations/-`). */
export async function listCaPools(
  ctx: ListerContext,
  accountId: string,
  p: string,
): Promise<ResourceInstance[]> {
  const items = await noneWhileApiIsOff(ctx.id(accountId, "ca-pool", ""), () =>
    ctx.paginate<Row>(
      `https://privateca.googleapis.com/v1/projects/${p}/locations/-/caPools`,
      "caPools",
    ),
  );
  return items.map((pool) => {
    const fullName = String(pool["name"]);
    const name = lastSegment(fullName);
    const policy = record(pool["issuancePolicy"]);
    const publishing = record(pool["publishingOptions"]);
    const allowed = Array.isArray(policy?.["allowedKeyTypes"]) ? policy["allowedKeyTypes"] : [];
    return {
      id: ctx.id(accountId, "ca-pool", fullName),
      pluginId: "gcp",
      resourceTypeId: "ca-pool",
      accountId,
      displayName: name,
      fields: {
        name,
        location: locationOf(fullName),
        tier: String(pool["tier"] ?? ""),
        allowedKeyTypes:
          [...new Set(allowed.map(describeAllowedKeyType).filter(Boolean))].join(", ") || "Any",
        maximumLifetime: String(policy?.["maximumLifetime"] ?? ""),
        publishCaCert: publishing?.["publishCaCert"] === true,
        publishCrl: publishing?.["publishCrl"] === true,
      },
      resolvedOutputs: {},
      secretStates: [],
      externalId: fullName,
      createdAt: ctx.now(),
      updatedAt: ctx.now(),
    };
  });
}

/**
 * Certificate authorities in every pool of every location
 * (`locations/-/caPools/-`). A soft-deleted CA is still listed, in the
 * `DELETED` state, until Google purges it.
 */
export async function listCertificateAuthorities(
  ctx: ListerContext,
  accountId: string,
  p: string,
): Promise<ResourceInstance[]> {
  const typeId = "certificate-authority";
  const items = await noneWhileApiIsOff(ctx.id(accountId, typeId, ""), () =>
    ctx.paginate<Row>(
      `https://privateca.googleapis.com/v1/projects/${p}/locations/-/caPools/-/certificateAuthorities`,
      "certificateAuthorities",
    ),
  );
  return items.map((ca) => {
    const fullName = String(ca["name"]);
    const name = lastSegment(fullName);
    const poolName = fullName.split("/certificateAuthorities/")[0] ?? "";
    const keySpec = record(ca["keySpec"]);
    const specAlgorithm = String(keySpec?.["algorithm"] ?? "");
    const kmsKeyVersion = String(keySpec?.["cloudKmsKeyVersion"] ?? "");
    // The chain runs from this CA to the root, so the first certificate is its own.
    const ownCertificate = strings(ca["pemCaCertificates"])[0] ?? "";
    const descriptions = Array.isArray(ca["caCertificateDescriptions"])
      ? ca["caCertificateDescriptions"]
      : [];
    const subject = record(record(descriptions[0])?.["subjectDescription"]);
    const configSubject = record(record(record(ca["config"])?.["subjectConfig"])?.["subject"]);
    return {
      id: ctx.id(accountId, typeId, fullName),
      pluginId: "gcp",
      resourceTypeId: typeId,
      accountId,
      displayName: name,
      fields: {
        name,
        caPool: lastSegment(poolName),
        location: locationOf(fullName),
        type: String(ca["type"] ?? ""),
        tier: String(ca["tier"] ?? ""),
        state: String(ca["state"] ?? ""),
        // The certificate says what the key is whichever way the key was made.
        // A CA waiting for activation has none yet: its spec names the key, and
        // a customer's own KMS key version names nothing, which stays empty.
        keyAlgorithm:
          certificateKeyAlgorithm(ownCertificate) ?? CA_KEY_SPEC_ALGORITHMS[specAlgorithm] ?? "",
        keySpec: specAlgorithm || kmsKeyVersion,
        commonName: String(
          record(subject?.["subject"])?.["commonName"] ?? configSubject?.["commonName"] ?? "",
        ),
        lifetime: String(ca["lifetime"] ?? ""),
        expireTime: String(subject?.["notAfterTime"] ?? ""),
      },
      resolvedOutputs: {},
      secretStates: [],
      externalId: fullName,
      parentResourceId: ctx.id(accountId, "ca-pool", poolName),
      createdAt: String(ca["createTime"] ?? ctx.now()),
      updatedAt: String(ca["updateTime"] ?? ctx.now()),
    };
  });
}
