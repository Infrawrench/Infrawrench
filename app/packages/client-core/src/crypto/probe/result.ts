import { classifyCryptoAlgorithm, classifyCryptoAlgorithmList } from "../classify";
import { parseCertificate } from "../scan/asn1";
import type { SshKexInit } from "./ssh-wire";
import { canonicalTlsGroupName } from "./tls-groups";

/**
 * Why a probe has no answer. A fixed set on purpose: a raw socket or TLS
 * error message names addresses and is never stored or shown.
 */
export const CRYPTO_PROBE_ERROR_CLASSES = [
  /** The name did not resolve. */
  "dns",
  /** Nothing accepted the connection. */
  "refused",
  /** No answer inside the time allowed. */
  "timeout",
  /** The server ended the TLS handshake with an alert. */
  "tls-alert",
  /** Something answered, and it was not TLS. */
  "not-tls",
  /** Something answered, and it was not SSH protocol 2. */
  "not-ssh",
  /** The host is, or resolves to, an address the prober does not connect to. */
  "blocked-address",
  /** This runtime cannot run the probe. */
  "unsupported",
  "other",
] as const;

export type CryptoProbeErrorClass = (typeof CRYPTO_PROBE_ERROR_CLASSES)[number];

export type CryptoProbeProtocol = "tls" | "ssh";

export interface CryptoEndpointProbeTarget {
  host: string;
  port: number;
  protocol: CryptoProbeProtocol;
}

/**
 * Whether an endpoint offers hybrid key exchange.
 *
 * `unconfirmed` is the answer of a prober that could only list a hybrid group
 * without a key share for it: the server picked the classical share it was
 * handed, which a server that also supports the hybrid group is allowed to
 * do. `null` is no answer at all (the probe failed, or ran out of time).
 */
export type CryptoProbeHybridSupport = "yes" | "no" | "unconfirmed";

/** Everything a probe keeps of an endpoint's reply. Nothing else is stored. */
export interface CryptoEndpointProbeResult {
  protocol: CryptoProbeProtocol;
  checkedAt: Date;
  /** `TLSv1.3`, `TLSv1.2`: the version an ordinary handshake negotiated. */
  tlsVersion?: string;
  /** The key exchange group an ordinary handshake negotiated, in the IANA registry's spelling. */
  negotiatedGroup?: string;
  hybridSupported: CryptoProbeHybridSupport | null;
  /** The endpoint accepts a key exchange with no classical part (pure ML-KEM). */
  pqOnlySupported: boolean | null;
  /** The leaf certificate's public key. The certificate itself is not kept. */
  certificate?: { algorithm: string; keySize?: number; curve?: string };
  ssh?: { banner: string; kexAlgorithms: string[]; hostKeyAlgorithms: string[] };
  errorClass?: CryptoProbeErrorClass;
}

/** The part of a result a protocol's observations decide. */
export type CryptoProbeFindings = Omit<CryptoEndpointProbeResult, "protocol" | "checkedAt">;

/** What the TLS handshakes of one probe saw, before anything is concluded from it. */
export interface TlsProbeObservation {
  /** The version an ordinary handshake negotiated, as the TLS stack names it, or `null` when it does not say. */
  version: string | null;
  /**
   * The group of that handshake, when the stack reports it. Node 22 reports
   * nothing for a hybrid group, so absence under TLS 1.3 is not "classical".
   */
  reportedGroup?: string | undefined;
  /** The leaf certificate, DER. Read for its public key and dropped. */
  certificateDer?: Uint8Array | undefined;
  /**
   * Hybrid groups asked for one at a time, by registry name: `true` the
   * server took it, `false` it refused, `null` it was asked and no answer
   * could be read. A group that was not asked is absent.
   */
  hybridGroups: Readonly<Record<string, boolean | null>>;
  /** Pure post-quantum groups, asked the same way; `undefined` when not asked. */
  pqOnly?: boolean | null | undefined;
  /**
   * A hello that listed hybrid groups first with only a classical key share
   * was answered with the classical group.
   */
  hybridUnconfirmed?: boolean | undefined;
}

function isQuantumSafeGroup(name: string): "hybrid" | "pq" | null {
  const status = classifyCryptoAlgorithm({ algorithm: name, usage: "key-exchange" }).status;
  return status === "hybrid" || status === "pq" ? status : null;
}

/** The public key of a DER certificate, named the way the classifier names it. */
export function probeCertificateKey(
  der: Uint8Array,
): NonNullable<CryptoEndpointProbeResult["certificate"]> | undefined {
  const certificate = parseCertificate(der);
  if (!certificate) return undefined;
  const key = certificate.publicKey;
  const classified = classifyCryptoAlgorithm({
    algorithm: key.algorithm,
    keySize: key.keySize,
    curve: key.curve,
    usage: "certificate",
  });
  const out: NonNullable<CryptoEndpointProbeResult["certificate"]> = {
    algorithm: classified.algorithm,
  };
  const keySize = key.keySize ?? classified.keySize;
  if (keySize !== undefined) out.keySize = keySize;
  const curve = classified.curve ?? key.curve;
  if (curve !== undefined) out.curve = curve;
  return out;
}

/** Turn what the TLS handshakes saw into the fields of a result. Pure. */
export function interpretTlsProbe(observation: TlsProbeObservation): CryptoProbeFindings {
  const out: CryptoProbeFindings = { hybridSupported: null, pqOnlySupported: null };
  if (observation.version !== null) out.tlsVersion = observation.version;
  if (observation.certificateDer) {
    const certificate = probeCertificateKey(observation.certificateDer);
    if (certificate) out.certificate = certificate;
  }

  const asked = Object.entries(observation.hybridGroups);
  const accepted = asked.filter(([, answer]) => answer === true).map(([name]) => name);

  let negotiated =
    observation.reportedGroup !== undefined && observation.reportedGroup.trim() !== ""
      ? canonicalTlsGroupName(observation.reportedGroup)
      : undefined;
  if (negotiated === undefined && observation.version === "TLSv1.3" && accepted.length > 0) {
    // A stack that names classical groups and stays silent on this one
    // negotiated something that is not a plain (EC)DH group. The server
    // takes the hybrid group on its own, and the stack offers it first by
    // default (OpenSSL 3.5), so that is the group it was.
    negotiated = accepted.includes("X25519MLKEM768") ? "X25519MLKEM768" : accepted[0];
  }
  if (negotiated !== undefined) out.negotiatedGroup = negotiated;
  const negotiatedKind = negotiated !== undefined ? isQuantumSafeGroup(negotiated) : null;

  // Hybrid and pure ML-KEM groups exist in TLS 1.3 only.
  if (observation.version !== null && observation.version !== "TLSv1.3") {
    out.hybridSupported = "no";
    out.pqOnlySupported = false;
    return out;
  }

  if (accepted.length > 0 || negotiatedKind === "hybrid") out.hybridSupported = "yes";
  else if (observation.hybridUnconfirmed) out.hybridSupported = "unconfirmed";
  else if (asked.length > 0 && asked.every(([, answer]) => answer === false)) {
    out.hybridSupported = "no";
  }

  if (observation.pqOnly === true || negotiatedKind === "pq") out.pqOnlySupported = true;
  else if (observation.pqOnly === false) out.pqOnlySupported = false;
  return out;
}

/** Printable ASCII only, and no longer than an identification string may be. */
function cleanBanner(banner: string): string {
  return banner.replace(/[^\x20-\x7e]/g, "").slice(0, 255);
}

/**
 * Turn a server's identification string and KEXINIT into the fields of a
 * result. `kexInit` is `null` when the server sent its identification and
 * then nothing readable: the banner is kept and the support fields stay
 * unknown.
 */
export function interpretSshProbe(hello: {
  banner: string;
  kexInit: SshKexInit | null;
}): CryptoProbeFindings {
  const banner = cleanBanner(hello.banner);
  if (!hello.kexInit) {
    return {
      hybridSupported: null,
      pqOnlySupported: null,
      ssh: { banner, kexAlgorithms: [], hostKeyAlgorithms: [] },
    };
  }
  const { kexAlgorithms, hostKeyAlgorithms } = hello.kexInit;
  // The list also carries markers that are not methods (`ext-info-s`,
  // `kex-strict-s-v00@openssh.com`); the classifier does not know them and skips them.
  const kex = classifyCryptoAlgorithmList(kexAlgorithms, "key-exchange");
  const methods = kex.members.filter((m) => m.status !== "unknown" && m.status !== "not-affected");
  return {
    // SSH picks the client's first method the server also lists, so one
    // quantum-safe method anywhere in the server's list is support for it.
    hybridSupported: kex.hybridOffered ? "yes" : methods.length > 0 ? "no" : null,
    pqOnlySupported: methods.length > 0 ? methods.some((m) => m.status === "pq") : null,
    ssh: { banner, kexAlgorithms: [...kexAlgorithms], hostKeyAlgorithms: [...hostKeyAlgorithms] },
  };
}
