import { CRYPTO_ALGORITHMS, CRYPTO_CURVES } from "../classify";

/**
 * A small ASN.1 DER reader: enough to say what kind of public key a
 * certificate or a SubjectPublicKeyInfo holds, and how big it is.
 *
 * It reads untrusted bytes in a Worker, so every length is checked against
 * the buffer before anything is read, nesting is walked by explicit calls
 * rather than recursion, and anything it does not understand returns `null`
 * instead of throwing. It never reads private key material: the only private
 * structures the scanner meets are recognised by their PEM header and not
 * decoded at all.
 */

export interface DerNode {
  /** The identifier octet: class, constructed bit and tag number. */
  tag: number;
  /** Offset of the first content byte. */
  start: number;
  /** Offset just past the last content byte. */
  end: number;
}

const SEQUENCE = 0x30;
const SET = 0x31;
const INTEGER = 0x02;
const BIT_STRING = 0x03;
const OCTET_STRING = 0x04;
const OID = 0x06;
const BOOLEAN = 0x01;
const UTC_TIME = 0x17;
const GENERALIZED_TIME = 0x18;
const BMP_STRING = 0x1e;

/** Read one tag-length-value at `offset`, or `null` when it does not fit in `[offset, limit)`. */
export function readDer(bytes: Uint8Array, offset: number, limit = bytes.length): DerNode | null {
  if (offset + 2 > limit) return null;
  const tag = bytes[offset]!;
  // High tag numbers are not used by anything read here.
  if ((tag & 0x1f) === 0x1f) return null;
  const first = bytes[offset + 1]!;
  let length: number;
  let start = offset + 2;
  if (first < 0x80) {
    length = first;
  } else {
    const count = first & 0x7f;
    // Indefinite lengths are not DER; more than four octets is not a file.
    if (count === 0 || count > 4 || start + count > limit) return null;
    length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + bytes[start + i]!;
    start += count;
  }
  const end = start + length;
  if (end > limit) return null;
  return { tag, start, end };
}

/** The children of a constructed node, or `null` when they do not tile it exactly. */
export function derChildren(bytes: Uint8Array, node: DerNode, max = 64): DerNode[] | null {
  const children: DerNode[] = [];
  let offset = node.start;
  while (offset < node.end) {
    if (children.length >= max) return null;
    const child = readDer(bytes, offset, node.end);
    if (!child) return null;
    children.push(child);
    offset = child.end;
  }
  return children;
}

/** An OBJECT IDENTIFIER in dotted form, or `null`. */
export function derOid(bytes: Uint8Array, node: DerNode): string | null {
  if (node.tag !== OID || node.end <= node.start || node.end - node.start > 32) return null;
  const arcs: number[] = [];
  let value = 0;
  let octets = 0;
  for (let i = node.start; i < node.end; i++) {
    const b = bytes[i]!;
    value = value * 128 + (b & 0x7f);
    if (++octets > 5) return null;
    if ((b & 0x80) === 0) {
      if (arcs.length === 0) {
        const firstArc = value < 40 ? 0 : value < 80 ? 1 : 2;
        arcs.push(firstArc, value - firstArc * 40);
      } else {
        arcs.push(value);
      }
      value = 0;
      octets = 0;
    }
  }
  return octets === 0 ? arcs.join(".") : null;
}

/** The bit length of a non-negative INTEGER's value. */
export function derIntegerBits(bytes: Uint8Array, node: DerNode): number | null {
  if (node.tag !== INTEGER) return null;
  let i = node.start;
  while (i < node.end && bytes[i] === 0) i++;
  if (i === node.end) return 0;
  let top = bytes[i]!;
  let bits = (node.end - i - 1) * 8;
  while (top > 0) {
    bits++;
    top >>= 1;
  }
  return bits;
}

/** Public key algorithm OIDs: the table's own, plus the ones that are other names for a row. */
const KEY_ALGORITHM_BY_OID: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const entry of CRYPTO_ALGORITHMS) {
    // Hash OIDs are in the table for the CBOM; they never name a key.
    if (entry.oid && entry.status !== "not-affected") map.set(entry.oid, entry.name);
  }
  map.set("1.2.840.10046.2.1", "DH");
  map.set("1.3.132.1.12", "ECDH");
  map.set("1.3.132.1.13", "ECDH");
  // Pre-hash ML-DSA and SLH-DSA (NIST CSOR): the same keys, hashed first.
  map.set("2.16.840.1.101.3.4.3.32", "ML-DSA-44");
  map.set("2.16.840.1.101.3.4.3.33", "ML-DSA-65");
  map.set("2.16.840.1.101.3.4.3.34", "ML-DSA-87");
  for (let arc = 35; arc <= 46; arc++) map.set(`2.16.840.1.101.3.4.3.${arc}`, "SLH-DSA");
  // Composite ML-DSA (RFC 10073): a post-quantum and a classical key together.
  for (let arc = 37; arc <= 54; arc++) map.set(`1.3.6.1.5.5.7.6.${arc}`, "Composite ML-DSA");
  return map;
})();

const CURVE_BY_OID: ReadonlyMap<string, string> = new Map(
  CRYPTO_CURVES.filter((curve) => curve.oid !== undefined).map((curve) => [curve.oid!, curve.name]),
);

/** Signature algorithm OIDs, as names the classifier reads. */
const SIGNATURE_BY_OID: Readonly<Record<string, string>> = {
  "1.2.840.113549.1.1.4": "MD5withRSA",
  "1.2.840.113549.1.1.5": "SHA1withRSA",
  "1.2.840.113549.1.1.14": "SHA224withRSA",
  "1.2.840.113549.1.1.11": "SHA256withRSA",
  "1.2.840.113549.1.1.12": "SHA384withRSA",
  "1.2.840.113549.1.1.13": "SHA512withRSA",
  "1.2.840.113549.1.1.10": "RSA-PSS",
  "1.2.840.10045.4.1": "SHA1withECDSA",
  "1.2.840.10045.4.3.1": "SHA224withECDSA",
  "1.2.840.10045.4.3.2": "SHA256withECDSA",
  "1.2.840.10045.4.3.3": "SHA384withECDSA",
  "1.2.840.10045.4.3.4": "SHA512withECDSA",
  "1.2.840.10040.4.3": "SHA1withDSA",
  "2.16.840.1.101.3.4.3.2": "SHA256withDSA",
};

/** The name of a signature algorithm OID, or the OID itself when nothing names it. */
export function signatureAlgorithmName(oid: string): string {
  return SIGNATURE_BY_OID[oid] ?? KEY_ALGORITHM_BY_OID.get(oid) ?? oid;
}

export interface DerPublicKey {
  /** A name the classifier reads, or the dotted OID when nothing names it (which classifies as unknown). */
  algorithm: string;
  oid: string;
  /** Modulus size for RSA, DSA and DH. Elliptic-curve sizes come from the curve. */
  keySize?: number;
  curve?: string;
}

/** Read a SubjectPublicKeyInfo: `SEQUENCE { AlgorithmIdentifier, BIT STRING }`. */
export function parseSubjectPublicKeyInfo(bytes: Uint8Array, node?: DerNode): DerPublicKey | null {
  const spki = node ?? readDer(bytes, 0);
  if (!spki || spki.tag !== SEQUENCE) return null;
  const parts = derChildren(bytes, spki, 4);
  if (!parts || parts.length !== 2) return null;
  const [algorithmId, keyBits] = parts as [DerNode, DerNode];
  if (algorithmId.tag !== SEQUENCE || keyBits.tag !== BIT_STRING) return null;
  const algorithmParts = derChildren(bytes, algorithmId, 4);
  if (!algorithmParts || algorithmParts.length === 0) return null;
  const oid = derOid(bytes, algorithmParts[0]!);
  if (!oid) return null;

  const out: DerPublicKey = { algorithm: KEY_ALGORITHM_BY_OID.get(oid) ?? oid, oid };
  const parameters = algorithmParts[1];

  if (out.algorithm === "RSA" || out.algorithm === "RSA-PSS" || out.algorithm === "RSA-OAEP") {
    // BIT STRING { unused-bits octet, RSAPublicKey ::= SEQUENCE { modulus, publicExponent } }
    const inner = readDer(bytes, keyBits.start + 1, keyBits.end);
    const numbers = inner && inner.tag === SEQUENCE ? derChildren(bytes, inner, 4) : null;
    const bits = numbers && numbers[0] ? derIntegerBits(bytes, numbers[0]) : null;
    if (bits) out.keySize = bits;
  } else if (out.algorithm === "EC" || out.algorithm === "ECDH") {
    const curveOid = parameters ? derOid(bytes, parameters) : null;
    if (curveOid) out.curve = CURVE_BY_OID.get(curveOid) ?? curveOid;
  } else if (out.algorithm === "DSA" || out.algorithm === "DH") {
    // Parameters ::= SEQUENCE { p, q, g }: the key is as big as p.
    const numbers =
      parameters && parameters.tag === SEQUENCE ? derChildren(bytes, parameters, 6) : null;
    const bits = numbers && numbers[0] ? derIntegerBits(bytes, numbers[0]) : null;
    if (bits) out.keySize = bits;
  }
  return out;
}

/** Read a PKCS #1 `RSAPublicKey ::= SEQUENCE { modulus, publicExponent }`. */
export function parseRsaPublicKey(bytes: Uint8Array): DerPublicKey | null {
  const root = readDer(bytes, 0);
  if (!root || root.tag !== SEQUENCE) return null;
  const numbers = derChildren(bytes, root, 4);
  if (!numbers || numbers.length !== 2) return null;
  const bits = derIntegerBits(bytes, numbers[0]!);
  if (!bits || numbers[1]!.tag !== INTEGER) return null;
  return { algorithm: "RSA", oid: "1.2.840.113549.1.1.1", keySize: bits };
}

const NAME_ATTRIBUTES: Readonly<Record<string, string>> = {
  "2.5.4.3": "CN",
  "2.5.4.6": "C",
  "2.5.4.7": "L",
  "2.5.4.8": "ST",
  "2.5.4.10": "O",
  "2.5.4.11": "OU",
  "2.5.4.5": "serialNumber",
  "1.2.840.113549.1.9.1": "emailAddress",
  "0.9.2342.19200300.100.1.25": "DC",
};

function derText(bytes: Uint8Array, node: DerNode): string {
  const slice = bytes.subarray(node.start, Math.min(node.end, node.start + 256));
  let text: string;
  if (node.tag === BMP_STRING) {
    text = "";
    for (let i = 0; i + 1 < slice.length; i += 2)
      text += String.fromCharCode(slice[i]! * 256 + slice[i + 1]!);
  } else {
    text = new TextDecoder("utf-8", { fatal: false }).decode(slice);
  }
  // Control characters have no place in a name and would corrupt a key or a log line.
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
}

/** A Name as `C=…, O=…, CN=…`, in the order the certificate gives it. */
function derName(bytes: Uint8Array, node: DerNode): string | null {
  if (node.tag !== SEQUENCE) return null;
  const sets = derChildren(bytes, node, 32);
  if (!sets) return null;
  const parts: string[] = [];
  for (const set of sets) {
    if (set.tag !== SET) return null;
    for (const attribute of derChildren(bytes, set, 8) ?? []) {
      const pair = attribute.tag === SEQUENCE ? derChildren(bytes, attribute, 2) : null;
      if (!pair || pair.length !== 2) continue;
      const oid = derOid(bytes, pair[0]!);
      if (!oid) continue;
      parts.push(`${NAME_ATTRIBUTES[oid] ?? oid}=${derText(bytes, pair[1]!)}`);
    }
  }
  return parts.join(", ");
}

/** UTCTime or GeneralizedTime as ISO 8601, or `null`. */
function derTime(bytes: Uint8Array, node: DerNode): string | null {
  if (node.tag !== UTC_TIME && node.tag !== GENERALIZED_TIME) return null;
  const text = derText(bytes, node);
  const m =
    node.tag === UTC_TIME
      ? /^(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?Z$/.exec(text)
      : /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?(?:\.\d+)?Z$/.exec(text);
  if (!m) return null;
  const year = node.tag === UTC_TIME ? (Number(m[1]) >= 50 ? `19${m[1]}` : `20${m[1]}`) : m[1]!;
  return `${year}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? "00"}Z`;
}

export interface DerCertificate {
  publicKey: DerPublicKey;
  /** The algorithm the issuer signed with: a name the classifier reads, or an OID. */
  signatureAlgorithm: string;
  subject?: string;
  issuer?: string;
  notBefore?: string;
  notAfter?: string;
  /** basicConstraints says this certificate is a CA. */
  ca: boolean;
  selfSigned: boolean;
}

function sameBytes(bytes: Uint8Array, a: DerNode, b: DerNode): boolean {
  if (a.end - a.start !== b.end - b.start) return false;
  for (let i = 0; i < a.end - a.start; i++) {
    if (bytes[a.start + i] !== bytes[b.start + i]) return false;
  }
  return true;
}

/** Whether the extensions (the content of TBSCertificate's `[3]`) mark a CA. */
function isCa(bytes: Uint8Array, wrapper: DerNode): boolean {
  const list = readDer(bytes, wrapper.start, wrapper.end);
  const extensions = list && list.tag === SEQUENCE ? derChildren(bytes, list, 64) : null;
  for (const extension of extensions ?? []) {
    const fields = extension.tag === SEQUENCE ? derChildren(bytes, extension, 3) : null;
    if (!fields || fields.length < 2 || derOid(bytes, fields[0]!) !== "2.5.29.19") continue;
    const value = fields[fields.length - 1]!;
    if (value.tag !== OCTET_STRING) return false;
    const constraints = readDer(bytes, value.start, value.end);
    const inner =
      constraints && constraints.tag === SEQUENCE ? derChildren(bytes, constraints, 2) : null;
    const flag = inner?.[0];
    return (
      flag !== undefined && flag.tag === BOOLEAN && flag.end > flag.start && bytes[flag.start] !== 0
    );
  }
  return false;
}

/** Read an X.509 certificate's public key and the few fields the inventory shows. */
export function parseCertificate(bytes: Uint8Array): DerCertificate | null {
  const root = readDer(bytes, 0);
  if (!root || root.tag !== SEQUENCE) return null;
  const top = derChildren(bytes, root, 3);
  if (!top || top.length !== 3 || top[0]!.tag !== SEQUENCE || top[1]!.tag !== SEQUENCE) return null;
  const tbs = derChildren(bytes, top[0]!, 10);
  if (!tbs) return null;
  // version [0] is optional; everything after it is positional.
  const base = tbs[0]?.tag === 0xa0 ? 1 : 0;
  const [serial, , issuer, validity, subject, spki] = tbs.slice(base);
  if (!serial || serial.tag !== INTEGER || !issuer || !validity || !subject || !spki) return null;
  if (validity.tag !== SEQUENCE) return null;
  const publicKey = parseSubjectPublicKeyInfo(bytes, spki);
  if (!publicKey) return null;

  const signatureParts = derChildren(bytes, top[1]!, 4);
  const signatureOid = signatureParts?.[0] ? derOid(bytes, signatureParts[0]) : null;
  const out: DerCertificate = {
    publicKey,
    signatureAlgorithm: signatureOid ? signatureAlgorithmName(signatureOid) : "unknown",
    ca: false,
    selfSigned: sameBytes(bytes, issuer, subject),
  };
  const subjectName = derName(bytes, subject);
  if (subjectName) out.subject = subjectName;
  const issuerName = derName(bytes, issuer);
  if (issuerName) out.issuer = issuerName;
  const times = derChildren(bytes, validity, 2);
  const notBefore = times?.[0] ? derTime(bytes, times[0]) : null;
  const notAfter = times?.[1] ? derTime(bytes, times[1]) : null;
  if (notBefore) out.notBefore = notBefore;
  if (notAfter) out.notAfter = notAfter;
  const extensions = tbs.slice(base + 6).find((node) => node.tag === 0xa3);
  if (extensions) out.ca = isCa(bytes, extensions);
  return out;
}

/** Read the public key and subject of a PKCS #10 certificate request. */
export function parseCertificateRequest(
  bytes: Uint8Array,
): { publicKey: DerPublicKey; subject?: string } | null {
  const root = readDer(bytes, 0);
  if (!root || root.tag !== SEQUENCE) return null;
  const top = derChildren(bytes, root, 3);
  if (!top || top.length !== 3 || top[0]!.tag !== SEQUENCE) return null;
  const info = derChildren(bytes, top[0]!, 6);
  if (!info || info.length < 3 || info[0]!.tag !== INTEGER) return null;
  const publicKey = parseSubjectPublicKeyInfo(bytes, info[2]!);
  if (!publicKey) return null;
  const subject = derName(bytes, info[1]!);
  return subject ? { publicKey, subject } : { publicKey };
}
