/**
 * What the `crypto` static check said of a version: the seam the AI
 * `crypto` review point's `read_static_results` tool reads. The static
 * check's findings are never changed from here; this only reads.
 */
import type { CryptoAsset } from "@infrawrench/client-core";
import { cryptoFindingFingerprint } from "./crypto";
import { finishedStaticRun } from "./store";
import type { CryptoCheckSummary } from "./types";

export interface VersionCryptoHits {
  readonly runId: string;
  readonly summary: CryptoCheckSummary;
  /** Each asset the version introduces, with the fingerprint of its `static:crypto` finding. */
  readonly hits: ReadonlyArray<{ readonly asset: CryptoAsset; readonly fingerprint: string }>;
}

/**
 * The static cryptography hits of one version of a branch page, or null
 * when no static run of it has finished or the check did not run in it.
 * Decides no access: its caller has the branch page already.
 */
export const versionStaticCryptoHits = async (
  pullRequestId: string,
  versionNumber: number,
): Promise<VersionCryptoHits | null> => {
  const run = await finishedStaticRun(pullRequestId, versionNumber);
  const summary = run?.results["crypto"] as CryptoCheckSummary | undefined;
  if (!run || summary === undefined) return null;
  return {
    runId: run.id,
    summary,
    hits: summary.introduced.map((asset) => ({
      asset,
      fingerprint: cryptoFindingFingerprint(asset),
    })),
  };
};
