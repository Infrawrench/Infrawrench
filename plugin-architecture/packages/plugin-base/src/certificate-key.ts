import { base64ToBytes } from "./base64.js";

/**
 * The public key algorithm of an X.509 certificate, as a short name a person
 * can read and the quantum readiness inventory can classify: `RSA-2048`,
 * `ECDSA-P256`, `Ed25519`, `ML-DSA-65`.
 *
 * For listers whose provider returns a certificate but no key type field (a
 * Kubernetes TLS Secret, a Compute Engine certificate, a PKI issuer), so they
 * can store the algorithm instead of the certificate. Only the certificate is
 * read: this never takes a private key, and a lister must never hand it one.
 *
 * Just enough DER to reach `tbsCertificate.subjectPublicKeyInfo`. The
 * algorithm is its OID, the curve of an EC key is the OID in the algorithm's
 * parameters (RFC 5480), and an RSA key's size is the bit length of the
 * modulus inside the key (RFC 8017). An OID this table does not know comes
 * back as the dotted OID, which the inventory shows as unknown rather than
 * guessing.
 */

interface Tlv {
  tag: number;
  /** First content byte. */
  start: number;
  /** One past the last content byte. */
  end: number;
}

function readTlv(b: Uint8Array, pos: number): Tlv {
  const tag = b[pos];
  let len = b[pos + 1];
  if (tag === undefined || len === undefined) throw new Error("truncated DER");
  let start = pos + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4) throw new Error("unsupported DER length");
    len = 0;
    for (let i = 0; i < n; i++) {
      const byte = b[start + i];
      if (byte === undefined) throw new Error("truncated DER");
      len = len * 256 + byte;
    }
    start += n;
  }
  const end = start + len;
  if (end > b.length) throw new Error("truncated DER");
  return { tag, start, end };
}

function children(b: Uint8Array, parent: Tlv): Tlv[] {
  const out: Tlv[] = [];
  let pos = parent.start;
  while (pos < parent.end) {
    const t = readTlv(b, pos);
    out.push(t);
    pos = t.end;
  }
  return out;
}

function oid(b: Uint8Array, t: Tlv): string {
  const first = b[t.start];
  if (t.tag !== 0x06 || first === undefined) return "";
  const arcs = [Math.min(Math.floor(first / 40), 2)];
  arcs.push(first - arcs[0]! * 40);
  let value = 0;
  for (let i = t.start + 1; i < t.end; i++) {
    const byte = b[i]!;
    value = value * 128 + (byte & 0x7f);
    if (!(byte & 0x80)) {
      arcs.push(value);
      value = 0;
    }
  }
  return arcs.join(".");
}

const RSA_OIDS = new Set(["1.2.840.113549.1.1.1", "1.2.840.113549.1.1.10"]);
/** id-ecPublicKey, id-ecDH, id-ecMQV: the curve is in the parameters. */
const EC_OIDS = new Set(["1.2.840.10045.2.1", "1.3.132.1.12", "1.3.132.1.13"]);

const CURVES: Record<string, string> = {
  "1.2.840.10045.3.1.1": "P192",
  "1.3.132.0.33": "P224",
  "1.2.840.10045.3.1.7": "P256",
  "1.3.132.0.34": "P384",
  "1.3.132.0.35": "P521",
  "1.3.132.0.10": "secp256k1",
};

const SLH_DSA_SETS = [
  "SHA2-128s",
  "SHA2-128f",
  "SHA2-192s",
  "SHA2-192f",
  "SHA2-256s",
  "SHA2-256f",
  "SHAKE-128s",
  "SHAKE-128f",
  "SHAKE-192s",
  "SHAKE-192f",
  "SHAKE-256s",
  "SHAKE-256f",
];

const NIST_SIG = "2.16.840.1.101.3.4.3.";
const NIST_KEM = "2.16.840.1.101.3.4.4.";
/** RFC 10073: eighteen composite ML-DSA algorithms, .37 to .54. */
const COMPOSITE = "1.3.6.1.5.5.7.6.";

function fixedName(algorithm: string): string | undefined {
  switch (algorithm) {
    case "1.2.840.10040.4.1":
      return "DSA";
    case "1.2.840.10046.2.1":
      return "DH";
    case "1.3.101.110":
      return "X25519";
    case "1.3.101.111":
      return "X448";
    case "1.3.101.112":
      return "Ed25519";
    case "1.3.101.113":
      return "Ed448";
  }
  if (algorithm.startsWith(NIST_KEM)) {
    const set = { 1: "512", 2: "768", 3: "1024" }[Number(algorithm.slice(NIST_KEM.length))];
    return set ? `ML-KEM-${set}` : undefined;
  }
  if (algorithm.startsWith(NIST_SIG)) {
    const arc = Number(algorithm.slice(NIST_SIG.length));
    // 17 to 19 are ML-DSA, 32 to 34 the same keys used pre-hashed.
    const mlDsa = { 17: "44", 18: "65", 19: "87", 32: "44", 33: "65", 34: "87" }[arc];
    if (mlDsa) return `ML-DSA-${mlDsa}`;
    // 20 to 31 are SLH-DSA, 35 to 46 the pre-hash variants in the same order.
    const slh = SLH_DSA_SETS[arc >= 35 ? arc - 35 : arc - 20];
    if (arc >= 20 && arc <= 46 && slh) return `SLH-DSA-${slh}`;
    return undefined;
  }
  if (algorithm.startsWith(COMPOSITE)) {
    const arc = Number(algorithm.slice(COMPOSITE.length));
    if (arc >= 37 && arc <= 54) return "Composite ML-DSA";
  }
  return undefined;
}

/** The bit length of the modulus in an `RSAPublicKey` wrapped in a BIT STRING. */
function rsaBits(b: Uint8Array, bitString: Tlv): number | undefined {
  // The first content byte of a BIT STRING counts unused bits; the key follows.
  const key = readTlv(b, bitString.start + 1);
  const modulus = children(b, key)[0];
  if (!modulus || modulus.tag !== 0x02) return undefined;
  let start = modulus.start;
  while (start < modulus.end - 1 && b[start] === 0) start++;
  const top = b[start];
  if (top === undefined) return undefined;
  return (modulus.end - start - 1) * 8 + (32 - Math.clz32(top));
}

function firstCertificateDer(pem: string): Uint8Array | undefined {
  const m = /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/.exec(pem);
  if (!m) return undefined;
  return base64ToBytes(m[1]!.replace(/\s+/g, ""));
}

/**
 * The public key algorithm of the first certificate in a PEM bundle (the leaf,
 * in every order a provider serves one). `undefined` for anything that is not
 * a readable certificate, which a lister stores as an empty value.
 */
export function certificateKeyAlgorithm(pem: string): string | undefined {
  try {
    const der = firstCertificateDer(pem);
    if (!der) return undefined;
    const tbs = children(der, readTlv(der, 0))[0];
    if (!tbs) return undefined;
    const parts = children(der, tbs);
    // [0] version (optional), serial, signature, issuer, validity, subject, SPKI.
    const spki = parts[(parts[0]?.tag === 0xa0 ? 1 : 0) + 5];
    if (!spki) return undefined;
    const [algorithmId, publicKey] = children(der, spki);
    if (!algorithmId) return undefined;
    const [algorithmOid, parameters] = children(der, algorithmId);
    if (!algorithmOid) return undefined;
    const algorithm = oid(der, algorithmOid);
    if (!algorithm) return undefined;
    if (RSA_OIDS.has(algorithm)) {
      const bits = publicKey ? rsaBits(der, publicKey) : undefined;
      return bits ? `RSA-${bits}` : "RSA";
    }
    if (EC_OIDS.has(algorithm)) {
      const curve = parameters ? CURVES[oid(der, parameters)] : undefined;
      return curve ? `ECDSA-${curve}` : "EC";
    }
    return fixedName(algorithm) ?? algorithm;
  } catch {
    return undefined;
  }
}
