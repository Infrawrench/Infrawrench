/**
 * cert-manager `Certificate`s (`cert-manager.io/v1`), read from the object
 * alone: nothing here decodes a Secret, so no key material is ever touched.
 *
 * Field names and defaults are from `pkg/apis/certmanager/v1/types_certificate.go`
 * (read at v1.19.1 and at master on 2026-12-03):
 * https://github.com/cert-manager/cert-manager/blob/master/pkg/apis/certmanager/v1/types_certificate.go
 */

import type { CertManagerCertificate } from "./types.js";

const ECDSA_CURVES: Record<number, string> = { 256: "P256", 384: "P384", 521: "P521" };
const ML_DSA_SETS = new Set([44, 65, 87]);

/**
 * The key algorithm a Certificate asks cert-manager to generate, as a name
 * the cryptography inventory reads (`RSA-2048`, `ECDSA-P384`, `Ed25519`,
 * `ML-DSA-65`).
 *
 * `spec.privateKey` is optional and so is everything in it: a missing
 * `algorithm` is RSA, a missing `size` is 2048 for RSA, 256 for ECDSA and 44
 * for ML-DSA, and Ed25519 ignores `size`. `size` is bits for RSA, the curve
 * for ECDSA and the parameter set for `MLDSA` (on cert-manager's main branch
 * behind the `MLDSAPrivateKeys` feature gate, in no release as of 1.21).
 *
 * An algorithm or size this does not know is returned as written, so it reads
 * as unknown rather than as a guess.
 */
export function certificateRequestedKeyAlgorithm(
  privateKey: NonNullable<CertManagerCertificate["spec"]>["privateKey"],
): string {
  const algorithm = privateKey?.algorithm?.trim() || "RSA";
  const size = privateKey?.size;
  const hasSize = typeof size === "number" && size > 0;
  switch (algorithm) {
    case "RSA":
      return `RSA-${hasSize ? size : 2048}`;
    case "ECDSA": {
      const curve = ECDSA_CURVES[hasSize ? size : 256];
      return curve ? `ECDSA-${curve}` : `ECDSA-${size}`;
    }
    case "Ed25519":
      return "Ed25519";
    case "MLDSA": {
      const set = hasSize ? size : 44;
      return ML_DSA_SETS.has(set) ? `ML-DSA-${set}` : `MLDSA-${set}`;
    }
    default:
      return hasSize ? `${algorithm}-${size}` : algorithm;
  }
}

/** `ClusterIssuer/name` or `Issuer/name`; the kind defaults to `Issuer`. */
export function certificateIssuerLabel(
  issuerRef: NonNullable<CertManagerCertificate["spec"]>["issuerRef"],
): string {
  if (!issuerRef?.name) return "";
  return `${issuerRef.kind || "Issuer"}/${issuerRef.name}`;
}

/** The Ready condition, or `Unknown` before cert-manager has written one. */
export function certificateReadiness(certificate: CertManagerCertificate): {
  ready: string;
  message: string;
} {
  const condition = (certificate.status?.conditions ?? []).find((c) => c.type === "Ready");
  return {
    ready: condition?.status || "Unknown",
    message: [condition?.reason, condition?.message].filter(Boolean).join(": "),
  };
}
