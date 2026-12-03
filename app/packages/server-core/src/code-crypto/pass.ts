/**
 * The github-watcher's cryptography pass: keep an inventory of the
 * public-key cryptography on the default branch of every repository an
 * organisation listed (`code_crypto_repositories`).
 *
 * Polling, like the rest of the watcher. A repository is looked at every few
 * minutes (one request for its default branch, one for the branch's head)
 * and scanned when the head moved, when the scanner's version changed, or
 * when somebody pressed Scan now. A commit that was scanned, or whose scan
 * failed, is not scanned again on its own.
 *
 * **Nothing from the repository is run, and no file content is stored.**
 * Files are read as text by client-core's static scanner; what is kept is
 * an algorithm, a place and the matched call. A committed private key is its
 * type and its place: the scanner does not read past the key's header line.
 *
 * A scan is worked on in steps (`scan.ts`). A step that stops at its
 * deadline leaves the scan `running` with its lease given back, and a later
 * pass continues it from the blob cache.
 *
 * AI assessment is not here. `code_crypto_assessments` is its table and
 * {@link CodeCryptoPassHooks.afterScan} is where it would be started; the
 * static inventory never waits on it and is never changed by it.
 *
 * Never throws: every repository and every scan is independent, and every
 * failure is logged with the `[code-crypto]` prefix and kept on its row.
 */
import { SCANNER_VERSION } from "@infrawrench/client-core";

import { isGithubAppConfigured } from "../github/app.js";
import { githubCodeCryptoApi, type CodeCryptoGithub } from "./github.js";
import { scanRepositoryCommit, type CodeCryptoScanLimits } from "./scan.js";
import {
  blobCache,
  claimDueRepositories,
  claimUnfinishedScans,
  failScan,
  finishScan,
  latestScan,
  recordRepositoryCheck,
  releaseScan,
  startScan,
  type CodeCryptoRepositoryRow,
  type CodeCryptoScanRow,
} from "./store.js";
import { loadTerraformCryptoAttributes } from "./terraform.js";

/** Repositories looked at per pass across all organisations; the rest wait. */
const MAX_HEAD_CHECKS_PER_PASS = 20;
/** Scan steps run per pass. A step can be an archive download, so few. */
const MAX_SCAN_STEPS_PER_PASS = 2;

export interface CodeCryptoPassHooks {
  /**
   * Called after a scan is stored. The seam for the AI assessment of an
   * inventory (plan section 3), which is not built: nothing is passed here
   * today.
   */
  afterScan?: (scan: CodeCryptoScanRow, repository: CodeCryptoRepositoryRow) => Promise<void>;
}

export interface CodeCryptoPassOptions {
  github?: CodeCryptoGithub;
  now?: Date;
  limits?: Partial<CodeCryptoScanLimits>;
  maxHeadChecks?: number;
  maxScanSteps?: number;
  hooks?: CodeCryptoPassHooks;
}

export interface CodeCryptoPassOutcome {
  repositoriesChecked: number;
  scansStarted: number;
  scansFinished: number;
  scansContinuing: number;
  scansFailed: number;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Why a repository needs a scan now, or null when its inventory is current. */
export function scanReason(
  repository: Pick<CodeCryptoRepositoryRow, "scanRequestedAt">,
  latest: Pick<CodeCryptoScanRow, "commitSha" | "scannerVersion" | "status"> | null,
  headSha: string,
  scannerVersion: string = SCANNER_VERSION,
): "manual" | "push" | null {
  if (latest?.status === "running") return null;
  if (repository.scanRequestedAt !== null) return "manual";
  if (!latest) return "push";
  if (latest.commitSha !== headSha || latest.scannerVersion !== scannerVersion) return "push";
  return null;
}

async function runStep(
  scan: CodeCryptoScanRow,
  repository: CodeCryptoRepositoryRow,
  options: CodeCryptoPassOptions,
  outcome: CodeCryptoPassOutcome,
): Promise<void> {
  const github = options.github ?? githubCodeCryptoApi;
  try {
    const result = await scanRepositoryCommit(
      {
        installationId: repository.installationId,
        repo: repository.repo,
        commitSha: scan.commitSha,
      },
      {
        github,
        cache: blobCache(
          { organizationId: repository.organizationId, repositoryId: repository.id },
          scan.scannerVersion,
        ),
        terraformCryptoAttributes: await loadTerraformCryptoAttributes(),
        limits: options.limits,
      },
    );
    const now = new Date();
    if (!result.complete) {
      await releaseScan(scan.id, now);
      outcome.scansContinuing++;
      return;
    }
    await finishScan(scan, result, now);
    outcome.scansFinished++;
    await options.hooks?.afterScan?.(scan, repository);
  } catch (err) {
    console.error(`[code-crypto] scan of ${repository.repo} failed:`, err);
    await failScan(scan.id, errorMessage(err), new Date()).catch(() => {});
    outcome.scansFailed++;
  }
}

/** One pass. */
export async function runCodeCryptoPass(
  options: CodeCryptoPassOptions = {},
): Promise<CodeCryptoPassOutcome> {
  const outcome: CodeCryptoPassOutcome = {
    repositoriesChecked: 0,
    scansStarted: 0,
    scansFinished: 0,
    scansContinuing: 0,
    scansFailed: 0,
  };
  if (!options.github && !isGithubAppConfigured()) return outcome;
  const github = options.github ?? githubCodeCryptoApi;
  const now = options.now ?? new Date();
  let steps = options.maxScanSteps ?? MAX_SCAN_STEPS_PER_PASS;

  try {
    // Scans already started come first: they hold a repository's one slot.
    for (const { scan, repository } of await claimUnfinishedScans(now, steps)) {
      if (steps <= 0) break;
      steps--;
      await runStep(scan, repository, options, outcome);
    }

    const due = await claimDueRepositories(now, options.maxHeadChecks ?? MAX_HEAD_CHECKS_PER_PASS);
    for (const repository of due) {
      outcome.repositoriesChecked++;
      let branch: string;
      let headSha: string;
      try {
        branch = await github.getDefaultBranch(repository.installationId, repository.repo);
        headSha = await github.getBranchSha(repository.installationId, repository.repo, branch);
      } catch (err) {
        console.warn(`[code-crypto] could not read ${repository.repo}:`, err);
        await recordRepositoryCheck(repository.id, { error: errorMessage(err) }, now).catch(
          () => {},
        );
        continue;
      }
      await recordRepositoryCheck(repository.id, { defaultBranch: branch, headSha }, now);

      const reason = scanReason(repository, await latestScan(repository.id), headSha);
      if (!reason) continue;
      const scan = await startScan(
        repository,
        { commitSha: headSha, branch, scannerVersion: SCANNER_VERSION, trigger: reason },
        now,
      );
      if (!scan) continue; // another replica has this repository's scan
      outcome.scansStarted++;
      if (steps <= 0) {
        // Out of steps this pass: give the lease back so the next one runs it.
        await releaseScan(scan.id, now);
        continue;
      }
      steps--;
      await runStep(scan, repository, options, outcome);
    }
  } catch (err) {
    console.error("[code-crypto] pass failed:", err);
  }
  return outcome;
}
