import { useMemo } from "react";
import { useGT } from "gt-react";
import type {
  CryptoAssetSource,
  CryptoConfidence,
  CryptoEndpointStatus,
  CryptoPriority,
  CryptoUsage,
  QuantumStatus,
} from "@infrawrench/client-core";

/** Pill tones per status. `unknown` is amber, never the neutral of "fine". */
export const STATUS_BADGE_CLASSES: Record<QuantumStatus, string> = {
  vulnerable: "bg-red-500/10 text-danger",
  unknown: "bg-amber-500/10 text-warning",
  hybrid: "bg-surface-overlay text-info",
  pq: "bg-emerald-500/10 text-success",
  "not-affected": "bg-surface-overlay text-on-surface-tertiary",
};

export const ENDPOINT_STATUS_BADGE_CLASSES: Record<CryptoEndpointStatus, string> = {
  vulnerable: STATUS_BADGE_CLASSES.vulnerable,
  unknown: STATUS_BADGE_CLASSES.unknown,
  hybrid: STATUS_BADGE_CLASSES.hybrid,
  pq: STATUS_BADGE_CLASSES.pq,
  unreachable: "bg-surface-overlay text-on-surface-secondary",
  "not-probed": "bg-surface-overlay text-on-surface-tertiary",
};

export interface CryptoLabels {
  status: (status: QuantumStatus) => string;
  endpointStatus: (status: CryptoEndpointStatus) => string;
  usage: (usage: CryptoUsage) => string;
  /** `1`, `2`, ...: what the priority is about. */
  priority: (priority: CryptoPriority) => string;
  confidence: (confidence: CryptoConfidence) => string;
  /** Where an asset was seen. Static and AI findings always say which they are. */
  source: (source: CryptoAssetSource) => string;
  /** A held key's store. An unknown store reads as its id. */
  store: (store: string) => string;
  /** Why a probe did not finish. An unknown class reads as its id. */
  probeError: (errorClass: string) => string;
}

/** Every enum the panel prints, translated. One hook so the sections agree. */
export function useCryptoLabels(): CryptoLabels {
  const gt = useGT();
  return useMemo<CryptoLabels>(
    () => ({
      status: (status) => {
        switch (status) {
          case "vulnerable":
            return gt("Vulnerable");
          case "hybrid":
            return gt("Hybrid");
          case "pq":
            return gt("Post-quantum");
          case "not-affected":
            return gt("Not affected");
          case "unknown":
            return gt("Unknown");
        }
      },
      endpointStatus: (status) => {
        switch (status) {
          case "vulnerable":
            return gt("Vulnerable");
          case "hybrid":
            return gt("Hybrid");
          case "pq":
            return gt("Post-quantum");
          case "unknown":
            return gt("Unknown");
          case "unreachable":
            return gt("Unreachable");
          case "not-probed":
            return gt("Not probed yet");
        }
      },
      usage: (usage) => {
        switch (usage) {
          case "key-exchange":
            return gt("Key exchange");
          case "encryption":
            return gt("Encryption");
          case "signature":
            return gt("Signature");
          case "certificate":
            return gt("Certificate");
          case "stored-key":
            return gt("Stored key");
          case "ssh-host-key":
            return gt("SSH host key");
          case "ssh-user-key":
            return gt("SSH user key");
          case "library":
            return gt("Library");
        }
      },
      priority: (priority) => {
        switch (priority) {
          case 1:
            return gt("Key exchange and encryption");
          case 2:
            return gt("Certificates, SSH host keys and stored keys");
          case 3:
            return gt("Short-lived signatures");
          case 4:
            return gt("Hybrid, post-quantum and library signals");
        }
      },
      confidence: (confidence) => {
        switch (confidence) {
          case "confirmed":
            return gt("Confirmed");
          case "likely":
            return gt("Likely");
          case "possible":
            return gt("Possible");
        }
      },
      source: (source) => {
        switch (source) {
          case "infrastructure":
            return gt("Synced resource");
          case "endpoint":
            return gt("Endpoint probe");
          case "held-key":
            return gt("Held key");
          case "static":
            return gt("Static analysis");
          case "ai":
            return gt("AI analysis");
          case "code-scanning":
            return gt("Code scanning");
        }
      },
      store: (store) => {
        switch (store) {
          case "ssh-keys":
            return gt("SSH keys");
          case "trusted-ssh-hosts":
            return gt("Trusted SSH hosts");
          case "ssh-tunnels":
            return gt("SSH tunnels");
          default:
            return store;
        }
      },
      probeError: (errorClass) => {
        switch (errorClass) {
          case "blocked-address":
            return gt("Not a public address");
          case "refused":
            return gt("Connection refused");
          case "timeout":
            return gt("Timed out");
          case "dns":
            return gt("Name did not resolve");
          default:
            return errorClass;
        }
      },
    }),
    [gt],
  );
}

/**
 * A published date as the documents print it. `2030-12-31` is a day and
 * `2026-10` a month; both are read as UTC so a reader west of Greenwich does
 * not see the day before.
 */
export function formatPublishedDate(value: string): string {
  const month = /^(\d{4})-(\d{2})$/.exec(value);
  if (month) {
    return new Date(Date.UTC(Number(month[1]), Number(month[2]) - 1, 1)).toLocaleDateString(
      undefined,
      { year: "numeric", month: "long", timeZone: "UTC" },
    );
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  return new Date(parsed).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** `2 Mar 2026, 14:05`: when something was checked or recorded, local time. */
export function formatInstant(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
