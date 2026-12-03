import { describe, expect, it } from "vitest";
import {
  algorithmLabel,
  assessmentActive,
  needingAttention,
  priorityLabel,
  scanGaps,
  statusLabel,
  statusTone,
  usageLabel,
  verdictLabel,
} from "../inventory";

describe("the cryptography page's words", () => {
  it("names what it knows and shows what it does not as it is", () => {
    expect(statusLabel("pq")).toBe("Post-quantum");
    expect(statusLabel("retired")).toBe("retired");
    expect(statusTone("vulnerable")).toBe("danger");
    // Unknown is not safe: it is never drawn as fine.
    expect(statusTone("unknown")).toBe("warning");
    expect(statusTone("retired")).toBe("outline");
    expect(usageLabel("key-exchange")).toBe("Key exchange");
    expect(usageLabel("kem")).toBe("kem");
    expect(priorityLabel(1)).toBe("Key exchange and encryption");
    expect(priorityLabel(9)).toBe("Priority 9");
  });

  it("says what a model called an asset's code, and when its run is still going", () => {
    expect(verdictLabel("test")).toBe("Test fixture");
    expect(verdictLabel("real")).toBe("In use");
    // A verdict a newer server sends is shown as it is.
    expect(verdictLabel("generated")).toBe("generated");
    expect(assessmentActive(null)).toBe(false);
    expect(assessmentActive(undefined)).toBe(false);
    expect(assessmentActive({ status: "queued" })).toBe(true);
    expect(assessmentActive({ status: "running" })).toBe(true);
    expect(assessmentActive({ status: "failed" })).toBe(false);
  });

  it("sizes an algorithm by its curve, else its key", () => {
    expect(algorithmLabel({ algorithm: "RSA", keySize: 2048, curve: null })).toBe("RSA-2048");
    expect(algorithmLabel({ algorithm: "ECDSA", keySize: 256, curve: "P-256" })).toBe(
      "ECDSA P-256",
    );
    expect(algorithmLabel({ algorithm: "X25519", keySize: null, curve: null })).toBe("X25519");
  });

  it("says what a scan left out, and nothing when it left nothing", () => {
    expect(scanGaps({ capsHit: [], skippedCounts: {} })).toEqual([]);
    expect(
      scanGaps({
        capsHit: ["file-size", "a-new-cap"],
        skippedCounts: { "too-large": 2, lockfile: 1200, generated: 0 },
      }),
    ).toEqual([
      "Limit reached: files over 1 MB",
      "Limit reached: a-new-cap",
      "Not read: 1,200 lockfiles, 2 too large",
    ]);
  });

  it("counts the unknown with the vulnerable", () => {
    expect(
      needingAttention({
        total: 9,
        byStatus: { vulnerable: 3, unknown: 2, hybrid: 4 },
        byPriority: {},
      }),
    ).toBe(5);
  });
});
