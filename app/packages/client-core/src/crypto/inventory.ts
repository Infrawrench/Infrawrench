/**
 * The infrastructure half of the cryptography inventory: synced resources and
 * the keys a host holds, turned into `CryptoAsset`s.
 *
 * Plugins flag the fields and outputs that say which public-key cryptography
 * a resource uses (`crypto` on a field or output definition, `CryptoFieldFlag`
 * in `@infrawrench/plugin-base`). This module reads the stored value under
 * each flagged key and classifies it. Rows in, assets out: no plugin client,
 * no credentials, no provider call, the posture and expiry radar contract.
 * Nothing here names a provider, a resource type or a field.
 *
 * The plugin-base import is type-only (the posture stance): client-core must
 * not gain a runtime dependency on it.
 *
 * Three rules hold for every value:
 *
 * - **Unknown is not safe.** A flagged value nothing can read, a word the
 *   plugin's own table does not have, and a value the lister could not fetch
 *   are all `unknown` assets. None is dropped.
 * - **No values.** An asset keeps an algorithm, a size, a fingerprint and the
 *   provider's own word for a policy. A PEM or a key line is parsed and then
 *   forgotten.
 * - **An endpoint is not an asset.** A value flagged `endpoint` is a place to
 *   probe (`cryptoEndpointTargets`); what it negotiates is known only after a
 *   handshake, so it has no status here.
 */
import type {
  CryptoFieldFlag,
  CryptoFieldRole,
  TerraformExportCapability,
} from "@infrawrench/plugin-base";

import { deriveTerraformAttributeFieldMap } from "../iac/attribute-map";
import { deriveTerraformTypeMap } from "../iac/type-map";
import {
  compareCryptoAssetsByUrgency,
  cryptoAssetKey,
  type CryptoAsset,
  type CryptoAssetDetail,
  type CryptoConfidence,
} from "./asset";
import {
  classifyCryptoAlgorithm,
  classifyCryptoAlgorithmList,
  cryptoPriority,
  type CryptoClassification,
  type CryptoUsage,
} from "./classify";
import { signatureAlgorithmName } from "./scan/asn1";
import type { CryptoFinding } from "./scan/finding";
import { scanPemBlocks } from "./scan/pem";
import { scanSshPublicKeys } from "./scan/ssh-keys";
import type { TerraformCryptoAttribute, TerraformCryptoAttributes } from "./scan/terraform";

export type { CryptoFieldFlag } from "@infrawrench/plugin-base";

/** The part of a field or output definition the inventory reads. */
export interface CryptoInventoryValueDefinition {
  key: string;
  label?: string | undefined;
  /** Outputs only. A sensitive output is never read, flagged or not. */
  sensitive?: boolean | undefined;
  crypto?: CryptoFieldFlag | undefined;
}

/** The part of a resource type definition the inventory reads. */
export interface CryptoInventoryResourceType {
  id: string;
  displayName: string;
  fields: readonly CryptoInventoryValueDefinition[];
  outputs: readonly CryptoInventoryValueDefinition[];
}

/** The part of a loaded plugin the inventory reads. */
export interface CryptoInventoryPlugin {
  id: string;
  displayName: string;
  resourceTypes: readonly CryptoInventoryResourceType[];
}

export interface CryptoInventoryAccount {
  id: string;
  displayName: string;
}

/**
 * The part of a stored resource row the inventory reads. Hosts map their own
 * store onto this (Postgres jsonb, SQLite TEXT bags).
 */
export interface CryptoInventoryResource {
  id: string;
  pluginId: string;
  resourceTypeId: string;
  accountId: string;
  displayName: string;
  /** The stored `fields` bag. Anything that is not a plain object reads as empty. */
  fields: unknown;
  /** The stored outputs. Sensitive ones are skipped by their definition. */
  outputs: unknown;
}

/**
 * A key the host holds itself: an organisation SSH key, a trusted SSH host
 * key, a tunnel's key. Described, never carried: the host passes what it
 * already stores about the key (its type word, its fingerprint) or the public
 * half, and never a private key.
 */
export interface CryptoHeldKey {
  /** Which store holds it: `ssh-keys`, `trusted-ssh-hosts`, `ssh-tunnels`. */
  store: string;
  id: string;
  label?: string | undefined;
  usage: Extract<CryptoUsage, "ssh-user-key" | "ssh-host-key" | "stored-key">;
  /** The stored type word (`ssh-ed25519`), or an algorithm name. */
  keyType?: string | null | undefined;
  /** A whole OpenSSH public key line, when the host has it in the clear. */
  publicKey?: string | null | undefined;
  keySize?: number | undefined;
  /** `SHA256:...`, as the host stores it. */
  fingerprint?: string | null | undefined;
  /** Why the algorithm is not known, when it is not. */
  note?: string | undefined;
}

export interface CryptoInventoryInput {
  plugins: readonly CryptoInventoryPlugin[];
  resources: readonly CryptoInventoryResource[];
  /**
   * When given, a resource whose account is not listed is skipped (a
   * soft-deleted account), and each asset carries its account's name.
   */
  accounts?: readonly CryptoInventoryAccount[] | undefined;
  heldKeys?: readonly CryptoHeldKey[] | undefined;
}

/** A resource an endpoint target was read from. */
export interface CryptoEndpointResourceRef {
  pluginId: string;
  accountId: string;
  resourceTypeId: string;
  resourceId: string;
  /** The flagged field or output. */
  field: string;
  displayName: string;
}

/** One place to probe, with every resource that names it. */
export interface CryptoEndpointTarget {
  host: string;
  port: number;
  protocol: "tls" | "ssh";
  resources: CryptoEndpointResourceRef[];
}

const USAGE_BY_ROLE: Record<Exclude<CryptoFieldRole, "endpoint">, CryptoUsage> = {
  "certificate-key": "certificate",
  "stored-key": "stored-key",
  "tls-policy": "key-exchange",
  "kex-setting": "key-exchange",
  "ssh-key": "ssh-user-key",
  "ssh-host-key": "ssh-host-key",
};

/** The rule id of an infrastructure asset: the role its plugin gave the value. */
export function cryptoInfrastructureRuleId(role: Exclude<CryptoFieldRole, "endpoint">): string {
  return `infrastructure.${role}`;
}

/** The rule id of a held key: the store it is in. */
export function cryptoHeldKeyRuleId(store: string): string {
  return `held-key.${store}`;
}

const VALUE_MAX = 120;
const NOT_REPORTED = "The provider did not report this value at the last sync.";
const NOT_READABLE = "The stored value is not an algorithm name, a public key or a certificate.";
const NOT_IN_TABLE = "The plugin's table has no entry for this value.";

function isBag(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A stored value as the strings it holds: a scalar is one, an array of scalars is each. */
function scalarStrings(raw: unknown): string[] | null {
  if (typeof raw === "string") return [raw];
  if (typeof raw === "number" || typeof raw === "boolean") return [String(raw)];
  if (Array.isArray(raw)) {
    const out: string[] = [];
    for (const item of raw) {
      if (typeof item === "string") out.push(item);
      else if (typeof item === "number" || typeof item === "boolean") out.push(String(item));
      else return null;
    }
    return out;
  }
  return null;
}

function mappedValue(
  values: CryptoFieldFlag["values"],
  word: string,
): string | readonly string[] | undefined {
  if (!values) return undefined;
  if (Object.prototype.hasOwnProperty.call(values, word)) return values[word];
  const lower = word.toLowerCase();
  for (const key of Object.keys(values)) {
    if (key.toLowerCase() === lower) return values[key];
  }
  return undefined;
}

interface Reading {
  classification: CryptoClassification & { hybridOffered?: boolean };
  confidence: CryptoConfidence;
  detail: CryptoAssetDetail;
  forceUnknown?: boolean;
}

function unknownReading(usage: CryptoUsage, note: string, detail: CryptoAssetDetail = {}): Reading {
  return {
    classification: {
      status: "unknown",
      priority: cryptoPriority(usage, "unknown"),
      family: "unknown",
      algorithm: "unknown",
    },
    confidence: "possible",
    detail: { ...detail, note },
  };
}

/** A parser's finding as a reading, under the usage the plugin's role gives it. */
function readingFromFinding(finding: CryptoFinding, usage: CryptoUsage): Reading {
  const classification = classifyCryptoAlgorithm({
    algorithm: finding.algorithm,
    keySize: finding.keySize,
    curve: finding.curve,
    usage,
    lifetime: finding.lifetime,
  });
  const detail: CryptoAssetDetail = { ...finding.detail };
  // A key in a synced field was put there by the provider, not committed to a
  // repository: it is described by type and never handed to the leak flow.
  delete detail.leakedPrivateKey;
  return { classification, confidence: finding.confidence, detail };
}

function finish(reading: Reading): Reading {
  const { classification } = reading;
  if (classification.note !== undefined && reading.detail.note === undefined) {
    reading.detail.note = classification.note;
  }
  if (classification.hybridOffered && classification.status === "vulnerable") {
    reading.detail.hybridOffered = true;
  }
  return reading;
}

/** One word of a flagged value: a table lookup, an algorithm name or an OID. */
function readWord(word: string, flag: CryptoFieldFlag, usage: CryptoUsage): Reading {
  const detail: CryptoAssetDetail = { value: word.slice(0, VALUE_MAX) };
  const mapped = mappedValue(flag.values, word);
  if (mapped !== undefined) {
    if (typeof mapped === "string") {
      return finish({
        classification: classifyCryptoAlgorithm({ algorithm: mapped, usage }),
        confidence: "confirmed",
        detail,
      });
    }
    detail.list = mapped.join(",");
    return finish({
      classification: classifyCryptoAlgorithmList(mapped, usage, "ordered"),
      confidence: "confirmed",
      detail,
    });
  }
  // A dotted OID is what a plugin's certificate reader returns for a key
  // algorithm it has no name for; the core's OID table may know it.
  const name = /^\d+(?:\.\d+){2,}$/.test(word) ? signatureAlgorithmName(word) : word;
  const classification = classifyCryptoAlgorithm({ algorithm: name, usage });
  if (classification.status === "unknown") {
    return unknownReading(usage, flag.values ? NOT_IN_TABLE : NOT_READABLE, detail);
  }
  // A plugin with a table speaks its own vocabulary; a word outside the table
  // that happens to read as an algorithm is a guess, and is marked as one.
  return finish({
    classification,
    confidence: flag.values ? "likely" : "confirmed",
    detail,
  });
}

/**
 * Every reading one stored value gives.
 *
 * What cannot be read is `unknown`, with one exception that is not a failure
 * to read: a policy or key exchange setting that is present and empty means
 * the protocol it configures is off, so there is nothing to inventory. A
 * setting that is missing altogether was not reported, and is `unknown`.
 */
function readValue(
  raw: unknown,
  flag: CryptoFieldFlag,
  role: Exclude<CryptoFieldRole, "endpoint">,
): Reading[] {
  const usage = USAGE_BY_ROLE[role];
  if (raw === undefined || raw === null) return [unknownReading(usage, NOT_REPORTED)];
  const strings = scalarStrings(raw);
  if (strings === null) return [unknownReading(usage, NOT_READABLE)];
  const readings: Reading[] = [];
  for (const whole of strings) {
    const text = whole.trim();
    if (text === "") continue;
    if (text.includes("-----BEGIN ")) {
      const findings = scanPemBlocks(text);
      if (findings.length === 0) readings.push(unknownReading(usage, NOT_READABLE));
      for (const finding of findings) readings.push(finish(readingFromFinding(finding, usage)));
      continue;
    }
    if (text.includes("AAAA")) {
      const findings = scanSshPublicKeys(text, "");
      if (findings.length > 0) {
        for (const finding of findings) readings.push(finish(readingFromFinding(finding, usage)));
        continue;
      }
    }
    // A comma-separated value is several words (the policies of a load
    // balancer's listeners), each looked up on its own.
    const words = text
      .split(",")
      .map((word) => word.trim())
      .filter((word) => word !== "");
    for (const word of words) readings.push(readWord(word, flag, usage));
  }
  if (readings.length === 0) {
    return role === "tls-policy" || role === "kex-setting"
      ? []
      : [unknownReading(usage, NOT_REPORTED)];
  }
  return readings;
}

function assetFromReading(
  reading: Reading,
  base: Pick<CryptoAsset, "source" | "location" | "usage" | "ruleId">,
  extra: CryptoAssetDetail,
): CryptoAsset {
  const { classification } = reading;
  const asset: CryptoAsset = {
    ...base,
    algorithm: classification.algorithm,
    status: classification.status,
    priority: classification.priority,
    confidence: reading.confidence,
    detail: { ...extra, ...reading.detail },
  };
  if (classification.keySize !== undefined) asset.keySize = classification.keySize;
  if (classification.curve !== undefined) asset.curve = classification.curve;
  return asset;
}

/** Keep the first asset of each key and count the rest on it. */
function dedupe(assets: readonly CryptoAsset[]): CryptoAsset[] {
  const byKey = new Map<string, CryptoAsset>();
  for (const asset of assets) {
    const key = cryptoAssetKey(asset);
    const first = byKey.get(key);
    if (!first) {
      byKey.set(key, asset);
      continue;
    }
    first.detail.occurrences = (Number(first.detail.occurrences) || 1) + 1;
  }
  return [...byKey.values()];
}

interface FlaggedValue {
  definition: CryptoInventoryValueDefinition;
  flag: CryptoFieldFlag;
  from: "fields" | "outputs";
}

interface TypeIndexEntry {
  pluginName: string;
  typeName: string;
  flagged: FlaggedValue[];
}

function indexFlags(plugins: readonly CryptoInventoryPlugin[]): Map<string, TypeIndexEntry> {
  const index = new Map<string, TypeIndexEntry>();
  for (const plugin of plugins) {
    for (const type of plugin.resourceTypes) {
      const flagged: FlaggedValue[] = [];
      for (const definition of type.fields ?? []) {
        if (definition.crypto)
          flagged.push({ definition, flag: definition.crypto, from: "fields" });
      }
      for (const definition of type.outputs ?? []) {
        if (definition.crypto && !definition.sensitive) {
          flagged.push({ definition, flag: definition.crypto, from: "outputs" });
        }
      }
      if (flagged.length > 0) {
        index.set(`${plugin.id}\u0000${type.id}`, {
          pluginName: plugin.displayName,
          typeName: type.displayName,
          flagged,
        });
      }
    }
  }
  return index;
}

function storedValue(resource: CryptoInventoryResource, flagged: FlaggedValue): unknown {
  const bag = flagged.from === "fields" ? resource.fields : resource.outputs;
  return isBag(bag) ? bag[flagged.definition.key] : undefined;
}

/** The asset a held key is. Exported so a host can classify one key on its own. */
export function cryptoHeldKeyAsset(key: CryptoHeldKey): CryptoAsset {
  const base = {
    source: "held-key" as const,
    location: {
      kind: "held-key" as const,
      store: key.store,
      id: key.id,
      ...(key.label !== undefined ? { label: key.label } : {}),
    },
    usage: key.usage,
    ruleId: cryptoHeldKeyRuleId(key.store),
  };
  const extra: CryptoAssetDetail = {};
  if (key.fingerprint) extra.fingerprint = key.fingerprint;

  let reading: Reading | undefined;
  const publicKey = key.publicKey?.trim();
  if (publicKey) {
    const finding = scanSshPublicKeys(publicKey, "")[0];
    if (finding) reading = finish(readingFromFinding(finding, key.usage));
  }
  const keyType = key.keyType?.trim();
  if (!reading && keyType) {
    const classification = classifyCryptoAlgorithm({
      algorithm: keyType,
      keySize: key.keySize,
      usage: key.usage,
    });
    reading =
      classification.status === "unknown"
        ? unknownReading(key.usage, key.note ?? NOT_READABLE, { keyType })
        : finish({ classification, confidence: "confirmed", detail: { keyType } });
  }
  reading ??= unknownReading(
    key.usage,
    key.note ?? "The key's type is not stored, so its algorithm is not known.",
  );
  const asset = assetFromReading(reading, base, extra);
  // A fingerprint the host stores is the one it shows; a parsed key agrees with it.
  if (key.fingerprint) asset.detail.fingerprint = key.fingerprint;
  return asset;
}

/**
 * The infrastructure and held-key assets of a workspace, most urgent first.
 *
 * Pure and deterministic: two hosts reading the same rows get the same
 * assets with the same keys. Every flagged value that is not an endpoint
 * gives at least one asset; `unknown` when it could not be read.
 */
export function computeCryptoInventory(input: CryptoInventoryInput): CryptoAsset[] {
  const index = indexFlags(input.plugins);
  const accounts = input.accounts ? new Map(input.accounts.map((a) => [a.id, a])) : null;
  const assets: CryptoAsset[] = [];

  for (const resource of input.resources) {
    const entry = index.get(`${resource.pluginId}\u0000${resource.resourceTypeId}`);
    if (!entry) continue;
    const account = accounts?.get(resource.accountId);
    if (accounts && !account) continue;
    for (const flagged of entry.flagged) {
      const role = flagged.flag.role;
      if (role === "endpoint") continue;
      const extra: CryptoAssetDetail = {
        pluginName: entry.pluginName,
        resourceTypeName: entry.typeName,
        role,
      };
      if (flagged.definition.label !== undefined) extra.fieldLabel = flagged.definition.label;
      if (account) extra.accountName = account.displayName;
      const base = {
        source: "infrastructure" as const,
        location: {
          kind: "resource" as const,
          pluginId: resource.pluginId,
          accountId: resource.accountId,
          resourceTypeId: resource.resourceTypeId,
          resourceId: resource.id,
          field: flagged.definition.key,
          displayName: resource.displayName,
        },
        usage: USAGE_BY_ROLE[role],
        ruleId: cryptoInfrastructureRuleId(role),
      };
      for (const reading of readValue(storedValue(resource, flagged), flagged.flag, role)) {
        assets.push(assetFromReading(reading, base, extra));
      }
    }
  }

  for (const key of input.heldKeys ?? []) assets.push(cryptoHeldKeyAsset(key));

  return dedupe(assets).sort(compareCryptoAssetsByUrgency);
}

const HOST_LABEL = /^(?!-)[a-z0-9_-]{1,63}(?<!-)$/;
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

/**
 * A hostname or an IP literal in the form an endpoint is stored and compared
 * in: lower case, no trailing dot, no brackets. Null for anything that is not
 * one host: a wildcard, a path, a name with a space, an empty string.
 */
export function normalizeCryptoEndpointHost(raw: string): string | null {
  let host = raw.trim().toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (host === "" || host.length > 253) return null;
  if (host.includes(":")) return /^[0-9a-f:.]{2,45}$/.test(host) ? host : null;
  if (IPV4.test(host)) return host.split(".").every((part) => Number(part) <= 255) ? host : null;
  const labels = host.split(".");
  return labels.every((label) => HOST_LABEL.test(label)) ? host : null;
}

function validPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

/**
 * Read one endpoint word: a hostname, `host:port`, or a URL. A port in the
 * value beats `defaults.port`. Null when the word is not probeable: a
 * wildcard, a plain `http://` URL (nothing to negotiate), something that is
 * not a host. Anything a URL carries besides host and port (a user, a path, a
 * query) is dropped unread.
 */
export function parseCryptoEndpointValue(
  word: string,
  defaults: { port?: number | undefined; protocol?: "tls" | "ssh" | undefined } = {},
): { host: string; port: number; protocol: "tls" | "ssh" } | null {
  let text = word.trim();
  if (text === "" || text.includes("*")) return null;
  let protocol: "tls" | "ssh" = defaults.protocol ?? "tls";
  let schemePort: number | undefined;

  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text);
  if (scheme) {
    const name = scheme[1]!.toLowerCase();
    if (name === "http" || name === "ws") return null;
    if (name === "ssh" || name === "sftp") {
      protocol = "ssh";
      schemePort = 22;
    }
    text = text.slice(scheme[0].length);
  }
  // The authority ends at the first `/`, `?` or `#`; a user part ends at the last `@`.
  text = text.split(/[/?#]/, 1)[0]!;
  const at = text.lastIndexOf("@");
  if (at !== -1) text = text.slice(at + 1);

  let hostText = text;
  let port: number | undefined;
  const bracketed = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(text);
  if (bracketed) {
    hostText = bracketed[1]!;
    if (bracketed[2] !== undefined) port = Number(bracketed[2]);
  } else if ((text.match(/:/g) ?? []).length === 1) {
    const [name, portText] = text.split(":") as [string, string];
    if (!/^\d{1,5}$/.test(portText)) return null;
    hostText = name;
    port = Number(portText);
  }
  const host = normalizeCryptoEndpointHost(hostText);
  if (host === null) return null;
  const resolved = port ?? schemePort ?? defaults.port ?? (protocol === "ssh" ? 22 : 443);
  if (!validPort(resolved)) return null;
  return { host, port: resolved, protocol };
}

/** `host:port/protocol`: what makes two endpoint targets the same one. */
export function cryptoEndpointKey(target: {
  host: string;
  port: number;
  protocol: "tls" | "ssh";
}): string {
  return `${target.host.toLowerCase()}:${target.port}/${target.protocol}`;
}

/**
 * The places a workspace's synced resources say can be probed: every value
 * flagged `endpoint`, read as hosts, deduplicated by host, port and protocol
 * with every resource that names it. Sorted by host, so the result is the
 * same for the same rows. Wildcards and plain-HTTP URLs are skipped; a
 * missing value names nothing.
 */
export function cryptoEndpointTargets(
  input: Pick<CryptoInventoryInput, "plugins" | "resources" | "accounts">,
): CryptoEndpointTarget[] {
  const index = indexFlags(input.plugins);
  const accounts = input.accounts ? new Set(input.accounts.map((a) => a.id)) : null;
  const targets = new Map<string, CryptoEndpointTarget>();

  for (const resource of input.resources) {
    const entry = index.get(`${resource.pluginId}\u0000${resource.resourceTypeId}`);
    if (!entry) continue;
    if (accounts && !accounts.has(resource.accountId)) continue;
    for (const flagged of entry.flagged) {
      if (flagged.flag.role !== "endpoint") continue;
      const strings = scalarStrings(storedValue(resource, flagged));
      if (!strings) continue;
      for (const word of strings.flatMap((text) => text.split(/[,\s]+/))) {
        const parsed = parseCryptoEndpointValue(word, flagged.flag);
        if (!parsed) continue;
        const key = cryptoEndpointKey(parsed);
        let target = targets.get(key);
        if (!target) {
          target = { ...parsed, resources: [] };
          targets.set(key, target);
        }
        const seen = target.resources.some(
          (ref) => ref.resourceId === resource.id && ref.field === flagged.definition.key,
        );
        if (!seen) {
          target.resources.push({
            pluginId: resource.pluginId,
            accountId: resource.accountId,
            resourceTypeId: resource.resourceTypeId,
            resourceId: resource.id,
            field: flagged.definition.key,
            displayName: resource.displayName,
          });
        }
      }
    }
  }
  return [...targets.values()].sort((a, b) => {
    const ka = cryptoEndpointKey(a);
    const kb = cryptoEndpointKey(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

/** The part of a loaded plugin `cryptoTerraformAttributes` reads. */
export interface CryptoTerraformPlugin {
  id: string;
  resourceTypes: readonly Pick<CryptoInventoryResourceType, "id" | "fields">[];
  terraformExport?: TerraformExportCapability | undefined;
}

/**
 * The static scanner's Terraform map, built from plugin flags: which
 * attribute of which Terraform resource type carries an algorithm.
 *
 * Nothing is written down twice. A plugin's `terraformExport.mapResource`
 * already says which stored field becomes which attribute, so the reverse is
 * derived (`deriveTerraformAttributeFieldMap`, the technique pull request
 * checks use for cost fields) and each attribute takes the `crypto` flag of
 * the field it round-trips to. A flagged field the mapper transforms or does
 * not emit maps to nothing, which is the honest answer. Calls plugin code
 * (pure, no I/O), so a host with only plugin metadata gets an empty map.
 */
export function cryptoTerraformAttributes(
  plugins: readonly CryptoTerraformPlugin[],
): TerraformCryptoAttributes {
  const out = new Map<string, Map<string, TerraformCryptoAttribute>>();
  for (const plugin of plugins) {
    const capability = plugin.terraformExport;
    if (!capability) continue;
    const typeMap = deriveTerraformTypeMap([{ pluginId: plugin.id, capability }]);
    for (const type of plugin.resourceTypes) {
      const flags = new Map<string, CryptoFieldFlag>();
      for (const field of type.fields ?? []) if (field.crypto) flags.set(field.key, field.crypto);
      if (flags.size === 0) continue;
      const terraformTypes = typeMap.byResourceType.get(`${plugin.id}/${type.id}`) ?? [];
      if (terraformTypes.length === 0) continue;
      const { fieldByAttribute } = deriveTerraformAttributeFieldMap(capability, plugin.id, type.id);
      for (const [attribute, fieldKey] of fieldByAttribute) {
        const flag = flags.get(fieldKey);
        if (!flag) continue;
        for (const terraformType of terraformTypes) {
          let attributes = out.get(terraformType);
          if (!attributes) {
            attributes = new Map();
            out.set(terraformType, attributes);
          }
          // Two plugin types on one Terraform type: the first to claim an attribute keeps it.
          if (attributes.has(attribute)) continue;
          attributes.set(attribute, {
            role: flag.role,
            ...(flag.values ? { values: flag.values } : {}),
          });
        }
      }
    }
  }
  return out;
}

/**
 * What one probe of an endpoint observed, in the form it is stored and sent:
 * the fields of a handshake and nothing else of the reply. `errorClass` is
 * set when the probe did not finish (`blocked-address`, `refused`, `timeout`,
 * `dns`, ...).
 */
export interface CryptoEndpointObservation {
  /** ISO 8601. */
  checkedAt?: string | undefined;
  tlsVersion?: string | null | undefined;
  /** The group the normal handshake negotiated, when the runtime could read it. */
  negotiatedGroup?: string | null | undefined;
  /**
   * Whether the server accepts a hybrid key exchange. `unconfirmed` when it
   * answered with a classical group in a way that does not rule a hybrid out.
   */
  hybridSupported?: "yes" | "no" | "unconfirmed" | null | undefined;
  pqOnlySupported?: boolean | null | undefined;
  certificate?:
    | {
        algorithm: string;
        keySize?: number | null | undefined;
        curve?: string | null | undefined;
      }
    | null
    | undefined;
  ssh?:
    | {
        banner?: string | null | undefined;
        kexAlgorithms: readonly string[];
        hostKeyAlgorithms: readonly string[];
      }
    | null
    | undefined;
  errorClass?: string | null | undefined;
}

export const CRYPTO_ENDPOINT_RULES = {
  tlsKeyExchange: "endpoint.tls-key-exchange",
  tlsCertificate: "endpoint.tls-certificate",
  sshKeyExchange: "endpoint.ssh-key-exchange",
  sshHostKey: "endpoint.ssh-host-key",
} as const;

/** The hybrid group a TLS probe asks for, named when the handshake could not name its own. */
const PROBED_HYBRID_GROUP = "X25519MLKEM768";

/** Whether an observation saw anything of a handshake. A failed probe saw nothing. */
export function cryptoEndpointObserved(observation: CryptoEndpointObservation): boolean {
  return (
    Boolean(observation.tlsVersion) ||
    Boolean(observation.negotiatedGroup) ||
    Boolean(observation.hybridSupported) ||
    Boolean(observation.certificate) ||
    Boolean(observation.ssh)
  );
}

/**
 * The assets one probe of an endpoint gives: what it negotiates for key
 * exchange, and the key that identifies it (a certificate's, an SSH host
 * key's).
 *
 * **A probe that did not reach the endpoint gives no assets.** A private
 * address, a refused connection, a timeout and a failed lookup say nothing
 * about the endpoint's cryptography; the endpoint reads as unreachable where
 * it is listed, and never as vulnerable here.
 *
 * SSH lists are read as "offered anywhere": the client's order decides what
 * is negotiated, so a hybrid method the server lists is one a current client
 * gets.
 */
export function cryptoEndpointProbeAssets(
  target: { host: string; port: number; protocol: "tls" | "ssh" },
  observation: CryptoEndpointObservation,
): CryptoAsset[] {
  if (!cryptoEndpointObserved(observation)) return [];
  const location = {
    kind: "endpoint" as const,
    host: target.host.toLowerCase(),
    port: target.port,
    protocol: target.protocol,
  };
  const common: CryptoAssetDetail = { protocol: target.protocol };
  if (observation.checkedAt) common.checkedAt = observation.checkedAt;
  const assets: CryptoAsset[] = [];
  const push = (reading: Reading, usage: CryptoUsage, ruleId: string) =>
    assets.push(assetFromReading(reading, { source: "endpoint", location, usage, ruleId }, common));

  if (target.protocol === "tls") {
    const usage = "key-exchange" as const;
    const detail: CryptoAssetDetail = {};
    if (observation.tlsVersion) detail.tlsVersion = observation.tlsVersion;
    if (observation.pqOnlySupported) detail.pqOnlySupported = true;
    const group = observation.negotiatedGroup?.trim() || undefined;
    const negotiated = group ? classifyCryptoAlgorithm({ algorithm: group, usage }) : undefined;
    const negotiatedSafe = negotiated?.status === "hybrid" || negotiated?.status === "pq";

    if (observation.hybridSupported === "yes" || negotiatedSafe) {
      const classification = negotiatedSafe
        ? negotiated!
        : classifyCryptoAlgorithm({ algorithm: PROBED_HYBRID_GROUP, usage });
      if (group && !negotiatedSafe) detail.negotiatedGroup = group;
      push(
        finish({ classification, confidence: "confirmed", detail }),
        usage,
        CRYPTO_ENDPOINT_RULES.tlsKeyExchange,
      );
    } else if (observation.hybridSupported === "no") {
      if (negotiated && negotiated.status === "vulnerable") {
        push(
          finish({ classification: negotiated, confidence: "confirmed", detail }),
          usage,
          CRYPTO_ENDPOINT_RULES.tlsKeyExchange,
        );
      } else {
        // The server refused the hybrid group, so what it uses is classical,
        // whichever group that is.
        const classification = classifyCryptoAlgorithm({ algorithm: "ECDH", usage });
        push(
          {
            classification: { ...classification, status: "vulnerable", priority: 1 },
            confidence: "likely",
            detail: {
              ...detail,
              ...(group ? { negotiatedGroup: group } : {}),
              note: "The server did not accept a hybrid key exchange group. The classical group it uses was not read.",
            },
          },
          usage,
          CRYPTO_ENDPOINT_RULES.tlsKeyExchange,
        );
      }
    } else if (observation.hybridSupported === "unconfirmed" || observation.tlsVersion || group) {
      const reading = unknownReading(
        usage,
        observation.hybridSupported === "unconfirmed"
          ? "The server answered with a classical group, which does not rule out that it accepts a hybrid one."
          : "The probe could not test hybrid key exchange.",
        { ...detail, ...(group ? { negotiatedGroup: group } : {}) },
      );
      push(reading, usage, CRYPTO_ENDPOINT_RULES.tlsKeyExchange);
    }

    const certificate = observation.certificate;
    if (certificate) {
      const classification = classifyCryptoAlgorithm({
        algorithm: certificate.algorithm,
        keySize: certificate.keySize ?? undefined,
        curve: certificate.curve ?? undefined,
        usage: "certificate",
      });
      push(
        classification.status === "unknown"
          ? unknownReading("certificate", NOT_READABLE, {
              value: certificate.algorithm.slice(0, VALUE_MAX),
            })
          : finish({ classification, confidence: "confirmed", detail: {} }),
        "certificate",
        CRYPTO_ENDPOINT_RULES.tlsCertificate,
      );
    }
    return assets;
  }

  const ssh = observation.ssh;
  if (!ssh) return assets;
  const banner = ssh.banner ? { sshBanner: ssh.banner.slice(0, VALUE_MAX) } : {};
  const lists: [readonly string[], CryptoUsage, string][] = [
    [ssh.kexAlgorithms, "key-exchange", CRYPTO_ENDPOINT_RULES.sshKeyExchange],
    [ssh.hostKeyAlgorithms, "ssh-host-key", CRYPTO_ENDPOINT_RULES.sshHostKey],
  ];
  for (const [names, usage, ruleId] of lists) {
    if (names.length === 0) continue;
    const classification = classifyCryptoAlgorithmList(names, usage, "any");
    const detail: CryptoAssetDetail = { ...banner, list: names.join(",").slice(0, 2000) };
    push(
      classification.status === "unknown"
        ? unknownReading(usage, "None of the algorithms the server lists is recognised.", detail)
        : finish({ classification, confidence: "confirmed", detail }),
      usage,
      ruleId,
    );
  }
  return assets;
}

/**
 * How an endpoint reads in a list, from its latest probe: the worst status of
 * what the probe found, `unreachable` when the probe did not get through, and
 * `not-probed` before the first one.
 */
export type CryptoEndpointStatus =
  "vulnerable" | "unknown" | "hybrid" | "pq" | "unreachable" | "not-probed";

export function cryptoEndpointStatus(
  target: { host: string; port: number; protocol: "tls" | "ssh" },
  observation: CryptoEndpointObservation | null | undefined,
): CryptoEndpointStatus {
  if (!observation) return "not-probed";
  const assets = cryptoEndpointProbeAssets(target, observation);
  // The key exchange is what a probe is for; the certificate has its own row.
  const exchange = assets.filter((asset) => asset.usage === "key-exchange");
  if (exchange.length === 0) return observation.errorClass ? "unreachable" : "unknown";
  for (const status of ["vulnerable", "unknown", "hybrid", "pq"] as const) {
    if (exchange.some((asset) => asset.status === status)) return status;
  }
  return "unknown";
}
