import { cryptoAssetKey, type CryptoAsset, type CryptoAssetSource } from "./asset";
import {
  classifyCryptoAlgorithm,
  cryptoAlgorithmLabel,
  lookupCryptoAlgorithm,
  lookupCryptoCurve,
  type CryptoPrimitive,
  type CryptoUsage,
  type QuantumStatus,
} from "./classify";
import { SCANNER_VERSION } from "./scan/version";

/**
 * A CycloneDX cryptography bill of materials (CBOM) from a list of assets,
 * so the inventory can leave the product.
 *
 * **CycloneDX 1.7**, the current version: its `cryptoProperties` gained
 * `algorithmFamily`, a namespaced `ellipticCurve` and
 * `relatedCryptographicAssets`, and deprecated `curve`, `algorithmRef`,
 * `signatureAlgorithmRef` and `subjectPublicKeyRef`, none of which this
 * writes. A 1.6 consumer rejects the new fields; there is no 1.6 fallback.
 *
 * How assets become components:
 *
 * - Every distinct algorithm (with its size, curve and what it is used as)
 *   is one `algorithm` component, carrying the occurrences of the assets
 *   that are nothing more specific.
 * - A parsed certificate is a `certificate` component, a key that was
 *   actually seen (a public key, an SSH key, a committed private key, a key
 *   a provider or Infrawrench holds) is `related-crypto-material`, and a TLS
 *   or SSH setting or handshake is a `protocol` component. Each points at
 *   its algorithm through `relatedCryptographicAssets` and `dependencies`.
 * - Quantum status, priority and source ride along as `infrawrench:`
 *   properties; CycloneDX has no field for them beyond
 *   `nistQuantumSecurityLevel`.
 *
 * The output is deterministic: components, occurrences, properties and
 * dependencies are sorted, and there is no timestamp or serial number unless
 * the caller passes one. The same assets give the same bytes. No value is
 * ever written: `relatedCryptoMaterialProperties.value` is never set.
 */

export const CBOM_SPEC_VERSION = "1.7";

export interface CbomOptions {
  /** `metadata.timestamp`, ISO 8601. Left out when absent, to keep the output reproducible. */
  timestamp?: string;
  /** `serialNumber`, a `urn:uuid:` URN. Left out when absent. */
  serialNumber?: string;
  /** What the inventory is of: `metadata.component` (a repository, an organisation). */
  subject?: { name: string; version?: string };
}

export interface CbomOccurrence {
  location: string;
  line?: number;
  offset?: number;
  additionalContext?: string;
}

export interface CbomRelatedAsset {
  type: "algorithm" | "publicKey" | "privateKey";
  ref: string;
}

export interface CbomAlgorithmProperties {
  primitive: CryptoPrimitive;
  algorithmFamily?: string;
  parameterSetIdentifier?: string;
  ellipticCurve?: string;
  cryptoFunctions: string[];
  classicalSecurityLevel?: number;
  nistQuantumSecurityLevel?: number;
}

export interface CbomCryptoProperties {
  assetType: "algorithm" | "certificate" | "related-crypto-material" | "protocol";
  algorithmProperties?: CbomAlgorithmProperties;
  certificateProperties?: {
    subjectName?: string;
    issuerName?: string;
    notValidBefore?: string;
    notValidAfter?: string;
    certificateFormat: string;
    fingerprint?: { alg: "SHA-256"; content: string };
    relatedCryptographicAssets: CbomRelatedAsset[];
  };
  relatedCryptoMaterialProperties?: {
    type: "private-key" | "public-key" | "key";
    size?: number;
    fingerprint?: { alg: "SHA-256"; content: string };
    relatedCryptographicAssets: CbomRelatedAsset[];
  };
  protocolProperties?: {
    type: "tls" | "ssh";
    cipherSuites?: { tlsGroups: string[] }[];
    relatedCryptographicAssets: CbomRelatedAsset[];
  };
  oid?: string;
}

export interface CbomComponent {
  type: "cryptographic-asset";
  "bom-ref": string;
  name: string;
  cryptoProperties: CbomCryptoProperties;
  evidence?: { occurrences: CbomOccurrence[] };
  properties: { name: string; value: string }[];
}

export interface CryptoCbom {
  bomFormat: "CycloneDX";
  specVersion: typeof CBOM_SPEC_VERSION;
  serialNumber?: string;
  version: 1;
  metadata: {
    timestamp?: string;
    tools: { components: { type: "application"; name: string; version: string }[] };
    component?: { type: "application"; name: string; version?: string; "bom-ref": string };
  };
  components: CbomComponent[];
  dependencies: { ref: string; dependsOn: string[] }[];
}

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** What an algorithm with no fixed primitive (RSA, a bare EC key) is being used as. */
function primitiveForUsage(usage: CryptoUsage): CryptoPrimitive {
  switch (usage) {
    case "key-exchange":
      return "key-agree";
    case "encryption":
      return "pke";
    case "signature":
    case "certificate":
    case "ssh-host-key":
    case "ssh-user-key":
      return "signature";
    case "stored-key":
    case "library":
      return "unknown";
  }
}

function functionsFor(primitive: CryptoPrimitive, usage: CryptoUsage): string[] {
  if (usage === "library") return ["unknown"];
  switch (primitive) {
    case "signature":
      return usage === "certificate" ? ["verify"] : ["sign", "verify"];
    case "pke":
      return ["decrypt", "encrypt"];
    case "kem":
      return ["decapsulate", "encapsulate"];
    case "key-agree":
    case "combiner":
      return ["keyderive", "keygen"];
    case "block-cipher":
    case "stream-cipher":
    case "ae":
      return ["decrypt", "encrypt"];
    case "hash":
    case "xof":
      return ["digest"];
    case "mac":
      return ["tag"];
    case "kdf":
      return ["keyderive"];
    case "other":
    case "unknown":
      return usage === "stored-key" ? ["keygen"] : ["unknown"];
  }
}

function occurrenceOf(asset: CryptoAsset): CbomOccurrence {
  const context = `${asset.ruleId} (${asset.source}, ${asset.confidence})`;
  const location = asset.location;
  switch (location.kind) {
    case "file":
      return {
        location: location.path,
        line: location.line,
        offset: location.column,
        additionalContext: context,
      };
    case "resource":
      return {
        location: `resource:${location.pluginId}/${location.resourceTypeId}/${location.resourceId}${
          location.field ? `#${location.field}` : ""
        }`,
        additionalContext: context,
      };
    case "endpoint":
      return {
        location: `${location.protocol}://${location.host}:${location.port}`,
        additionalContext: context,
      };
    case "held-key":
      return { location: `held-key:${location.store}/${location.id}`, additionalContext: context };
  }
}

function occurrenceKey(o: CbomOccurrence): string {
  return `${o.location}\u001f${String(o.line ?? 0).padStart(8, "0")}\u001f${String(o.offset ?? 0).padStart(6, "0")}\u001f${o.additionalContext ?? ""}`;
}

const STATUS_RANK: Record<QuantumStatus, number> = {
  vulnerable: 0,
  unknown: 1,
  hybrid: 2,
  pq: 3,
  "not-affected": 4,
};

interface Draft {
  component: CbomComponent;
  occurrences: Map<string, CbomOccurrence>;
  statuses: Set<QuantumStatus>;
  sources: Set<CryptoAssetSource>;
  priority: number;
  dependsOn: Set<string>;
}

/** A hex SHA-256 from a `sha256:<hex>` fingerprint, which is the only form CycloneDX takes. */
function hexFingerprint(value: unknown): { alg: "SHA-256"; content: string } | undefined {
  const m = typeof value === "string" ? /^sha256:([0-9a-f]{64})$/.exec(value) : null;
  return m ? { alg: "SHA-256", content: m[1]! } : undefined;
}

/** Which kind of component an asset is, beyond its algorithm. */
function specificKind(asset: CryptoAsset): "certificate" | "material" | "protocol" | null {
  const detail = asset.detail;
  if (
    asset.location.kind === "endpoint" ||
    detail.protocol === "tls" ||
    detail.protocol === "ssh"
  ) {
    return "protocol";
  }
  if (asset.usage === "certificate") {
    return detail.subject !== undefined || detail.fingerprint !== undefined ? "certificate" : null;
  }
  if (
    asset.usage === "stored-key" ||
    asset.usage === "ssh-host-key" ||
    asset.usage === "ssh-user-key"
  ) {
    const seen =
      detail.fingerprint !== undefined ||
      detail.leakedPrivateKey === true ||
      asset.location.kind === "held-key" ||
      asset.location.kind === "resource";
    return seen ? "material" : null;
  }
  return null;
}

/** Build the CBOM. Pure: the same assets and options give the same document. */
export function buildCryptoCbom(
  assets: readonly CryptoAsset[],
  options: CbomOptions = {},
): CryptoCbom {
  const drafts = new Map<string, Draft>();

  const draft = (ref: string, make: () => CbomComponent): Draft => {
    let existing = drafts.get(ref);
    if (!existing) {
      existing = {
        component: make(),
        occurrences: new Map(),
        statuses: new Set(),
        sources: new Set(),
        priority: 4,
        dependsOn: new Set(),
      };
      drafts.set(ref, existing);
    }
    return existing;
  };

  const record = (target: Draft, asset: CryptoAsset, withOccurrence: boolean) => {
    target.statuses.add(asset.status);
    target.sources.add(asset.source);
    target.priority = Math.min(target.priority, asset.priority);
    if (withOccurrence) {
      const occurrence = occurrenceOf(asset);
      target.occurrences.set(occurrenceKey(occurrence), occurrence);
    }
  };

  for (const asset of assets) {
    const entry = lookupCryptoAlgorithm(asset.algorithm)?.entry;
    const classified = classifyCryptoAlgorithm({
      algorithm: asset.algorithm,
      keySize: asset.keySize,
      curve: asset.curve,
      usage: asset.usage,
    });
    const primitive: CryptoPrimitive =
      entry?.primitive ?? (entry ? primitiveForUsage(asset.usage) : "unknown");
    const label = cryptoAlgorithmLabel(asset);
    const algorithmRef = `crypto/algorithm/${slug(label)}${entry?.primitive ? "" : `-${primitive}`}`;

    const algorithm = draft(algorithmRef, () => {
      const properties: CbomAlgorithmProperties = { primitive, cryptoFunctions: [] };
      if (entry?.cbomFamily !== undefined) properties.algorithmFamily = entry.cbomFamily;
      const family = entry?.family;
      const parameterSet =
        entry?.parameterSet ??
        (asset.keySize !== undefined &&
        (family === "rsa" || family === "dsa" || family === "dh" || family === "symmetric")
          ? String(asset.keySize)
          : undefined);
      if (parameterSet !== undefined) properties.parameterSetIdentifier = parameterSet;
      const curve = asset.curve !== undefined ? lookupCryptoCurve(asset.curve) : undefined;
      const curveName =
        curve?.cbomCurve ??
        (classified.curve !== undefined
          ? lookupCryptoCurve(classified.curve)?.cbomCurve
          : undefined);
      if (curveName !== undefined) properties.ellipticCurve = curveName;
      if (classified.classicalSecurityBits !== undefined) {
        properties.classicalSecurityLevel = classified.classicalSecurityBits;
      }
      if (classified.nistQuantumSecurityLevel !== undefined) {
        properties.nistQuantumSecurityLevel = classified.nistQuantumSecurityLevel;
      }
      const cryptoProperties: CbomCryptoProperties = {
        assetType: "algorithm",
        algorithmProperties: properties,
      };
      if (classified.oid !== undefined) cryptoProperties.oid = classified.oid;
      return {
        type: "cryptographic-asset",
        "bom-ref": algorithmRef,
        name: label,
        cryptoProperties,
        properties: [],
      };
    });
    const functions = new Set([
      ...algorithm.component.cryptoProperties.algorithmProperties!.cryptoFunctions,
      ...functionsFor(primitive, asset.usage),
    ]);
    // `unknown` says nothing once a real function is known.
    if (functions.size > 1) functions.delete("unknown");
    algorithm.component.cryptoProperties.algorithmProperties!.cryptoFunctions = [
      ...functions,
    ].sort();

    const kind = specificKind(asset);
    record(algorithm, asset, kind === null);
    if (kind === null) continue;

    const related: CbomRelatedAsset[] = [{ type: "algorithm", ref: algorithmRef }];
    const detail = asset.detail;
    const fingerprint = hexFingerprint(detail.fingerprint);
    let specific: Draft;
    if (kind === "certificate") {
      const ref = `crypto/certificate/${cryptoAssetKey(asset)}`;
      specific = draft(ref, () => {
        const certificateProperties: NonNullable<CbomCryptoProperties["certificateProperties"]> = {
          certificateFormat: "X.509",
          relatedCryptographicAssets: related,
        };
        if (detail.subject !== undefined) certificateProperties.subjectName = detail.subject;
        if (detail.issuer !== undefined) certificateProperties.issuerName = detail.issuer;
        if (detail.notBefore !== undefined) certificateProperties.notValidBefore = detail.notBefore;
        if (detail.notAfter !== undefined) certificateProperties.notValidAfter = detail.notAfter;
        if (fingerprint) certificateProperties.fingerprint = fingerprint;
        return {
          type: "cryptographic-asset",
          "bom-ref": ref,
          name: detail.subject ?? `Certificate (${label})`,
          cryptoProperties: { assetType: "certificate", certificateProperties },
          properties: [],
        };
      });
    } else if (kind === "material") {
      const ref = `crypto/key/${cryptoAssetKey(asset)}`;
      specific = draft(ref, () => {
        const material: NonNullable<CbomCryptoProperties["relatedCryptoMaterialProperties"]> = {
          type:
            detail.leakedPrivateKey === true
              ? "private-key"
              : detail.fingerprint !== undefined
                ? "public-key"
                : "key",
          relatedCryptographicAssets: related,
        };
        if (asset.keySize !== undefined) material.size = asset.keySize;
        if (fingerprint) material.fingerprint = fingerprint;
        return {
          type: "cryptographic-asset",
          "bom-ref": ref,
          name: `${label} ${material.type.replace("-", " ")}`,
          cryptoProperties: {
            assetType: "related-crypto-material",
            relatedCryptoMaterialProperties: material,
          },
          properties: [{ name: "infrawrench:usage", value: asset.usage }],
        };
      });
    } else {
      const protocol: "tls" | "ssh" =
        asset.location.kind === "endpoint"
          ? asset.location.protocol
          : detail.protocol === "ssh"
            ? "ssh"
            : "tls";
      const list = typeof detail.list === "string" ? detail.list.split(",") : [];
      const ref = `crypto/protocol/${protocol}/${slug(label)}${list.length > 0 ? `-${slug(list.join("-")).slice(0, 80)}` : ""}`;
      specific = draft(ref, () => {
        const protocolProperties: NonNullable<CbomCryptoProperties["protocolProperties"]> = {
          type: protocol,
          relatedCryptographicAssets: related,
        };
        if (protocol === "tls" && list.length > 0) {
          protocolProperties.cipherSuites = [{ tlsGroups: list }];
        }
        return {
          type: "cryptographic-asset",
          "bom-ref": ref,
          name: `${protocol.toUpperCase()} ${asset.usage === "key-exchange" ? "key exchange" : "authentication"} (${label})`,
          cryptoProperties: { assetType: "protocol", protocolProperties },
          properties:
            protocol === "ssh" && list.length > 0
              ? [{ name: "infrawrench:algorithm-list", value: list.join(",") }]
              : [],
        };
      });
    }
    specific.dependsOn.add(algorithmRef);
    record(specific, asset, true);
  }

  const components: CbomComponent[] = [];
  const dependencies: { ref: string; dependsOn: string[] }[] = [];
  for (const ref of [...drafts.keys()].sort(compare)) {
    const item = drafts.get(ref)!;
    const component = item.component;
    const occurrences = [...item.occurrences.entries()]
      .sort(([a], [b]) => compare(a, b))
      .map(([, occurrence]) => occurrence);
    if (occurrences.length > 0) component.evidence = { occurrences };
    // The most urgent status any of its assets has.
    const status = [...item.statuses].sort((a, b) => STATUS_RANK[a] - STATUS_RANK[b])[0];
    component.properties = [
      ...component.properties,
      { name: "infrawrench:priority", value: String(item.priority) },
      ...(status ? [{ name: "infrawrench:quantum-status", value: status }] : []),
      { name: "infrawrench:source", value: [...item.sources].sort(compare).join(",") },
    ].sort((a, b) => compare(a.name, b.name));
    components.push(component);
    if (item.dependsOn.size > 0) {
      dependencies.push({ ref, dependsOn: [...item.dependsOn].sort(compare) });
    }
  }

  const bom: CryptoCbom = {
    bomFormat: "CycloneDX",
    specVersion: CBOM_SPEC_VERSION,
    version: 1,
    metadata: {
      tools: {
        components: [
          {
            type: "application",
            name: "Infrawrench cryptography inventory",
            version: SCANNER_VERSION,
          },
        ],
      },
    },
    components,
    dependencies,
  };
  if (options.serialNumber !== undefined) bom.serialNumber = options.serialNumber;
  if (options.timestamp !== undefined) bom.metadata.timestamp = options.timestamp;
  if (options.subject) {
    bom.metadata.component = {
      type: "application",
      name: options.subject.name,
      "bom-ref": `subject/${slug(options.subject.name)}`,
      ...(options.subject.version !== undefined ? { version: options.subject.version } : {}),
    };
  }
  return bom;
}

/** The CBOM as the bytes a download serves: two-space JSON with a trailing newline. */
export function serializeCryptoCbom(bom: CryptoCbom): string {
  return `${JSON.stringify(bom, null, 2)}\n`;
}
