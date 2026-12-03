import { and, eq, isNull } from "drizzle-orm";
import { db } from "@infrawrench/server-core/db/client";
import { githubInstallations, workflows } from "@infrawrench/server-core/db/schema";
import { runOrgWorkflow } from "@infrawrench/server-core/workflows/runner";
import { getBranchHeadSha, isGithubAppConfigured } from "@infrawrench/server-core/github/app";
import { TickLoop } from "@infrawrench/server-core/tick-loop";
import { runPrCheckPass } from "@infrawrench/server-core/pr-checks/pass";
import { runDoraGithubPass } from "@infrawrench/server-core/dora/github-pass";
import { runCodeCryptoPass } from "@infrawrench/server-core/code-crypto/pass";

const TICK_MS = 30_000;

/** The git-trigger fields the watcher reads from a workflow's `trigger` jsonb. */
interface GitTrigger {
  kind?: string;
  repo?: string;
  branch?: string;
  installationId?: number;
}

interface WatchedRow {
  id: string;
  organizationId: string;
  trigger: unknown;
  gitLastSha: string | null;
}

interface Watch {
  row: WatchedRow;
  installationId: number;
  owner: string;
  repo: string;
  branch: string;
}

interface LoopOptions {
  tickMs?: number;
}

/**
 * Polls each enabled git-triggered workflow's repo for a new commit on the
 * configured branch (via the org's GitHub App installation) and runs the
 * workflow when the head SHA changes. First sight of a SHA is recorded without
 * running, so connecting a repo doesn't fire immediately.
 *
 * Pull request checks are the second pass: cost and blast radius posted as a
 * check run on each new head commit of an open pull request in a repository
 * the org enabled them on. The third pass feeds DORA metrics: commit times and
 * GitHub deployments (`dora/github-pass`).
 *
 * The cryptography pass (`code-crypto/pass`) keeps an inventory of the
 * public-key cryptography on the default branch of each repository an org
 * listed, rescanning when the branch's head moves. A scan of a large
 * repository downloads its archive and can take minutes, so this pass is the
 * one that does not hold the tick: it is started by a tick and left running,
 * and a tick that finds it still running starts nothing.
 */
export class GithubWatcher extends TickLoop {
  /** The cryptography pass in flight, when there is one. */
  private cryptoPass: Promise<void> | null = null;

  constructor(options: LoopOptions = {}) {
    super("github-watcher", options.tickMs ?? TICK_MS);
  }

  /**
   * Start the cryptography pass unless the last one is still going. Not
   * awaited by the tick: a git trigger or a pull request check must not wait
   * behind a repository being read. The pass claims its work with leases, so
   * one cut off by a shutdown is picked up again when they run out.
   */
  private startCryptoPass(): void {
    if (this.cryptoPass) return;
    this.cryptoPass = runCodeCryptoPass()
      .then(() => undefined)
      .catch((e) => console.error("[github-watcher] cryptography pass failed:", e))
      .finally(() => {
        this.cryptoPass = null;
      });
  }

  /** Resolves when the cryptography pass in flight, if any, has finished. For tests and shutdown. */
  async cryptoPassSettled(): Promise<void> {
    await this.cryptoPass;
  }

  protected async runTick(): Promise<void> {
    if (!isGithubAppConfigured()) return;

    await this.workflowPass();
    await runPrCheckPass().catch((e) => console.error("[github-watcher] pr-check pass failed:", e));
    // DORA: commit times for lead time, and deployments other tools made.
    await runDoraGithubPass();
    // Quantum readiness: the default-branch cryptography inventory.
    this.startCryptoPass();
  }

  private async workflowPass(): Promise<void> {
    const rows: WatchedRow[] = await db
      .select({
        id: workflows.id,
        organizationId: workflows.organizationId,
        trigger: workflows.trigger,
        gitLastSha: workflows.gitLastSha,
      })
      .from(workflows)
      .where(and(eq(workflows.enabled, true), isNull(workflows.deletedAt)));

    // A trigger's installation id is only honoured if the workflow's own org
    // has it connected. The write paths check this too; this catches rows
    // saved before they did, and installations disconnected since.
    const owned = new Set(
      (
        await db
          .select({
            organizationId: githubInstallations.organizationId,
            installationId: githubInstallations.installationId,
          })
          .from(githubInstallations)
          .where(isNull(githubInstallations.deletedAt))
      ).map((i) => `${i.organizationId}:${i.installationId}`),
    );

    const watches: Watch[] = rows.flatMap((row) => {
      const t = row.trigger as GitTrigger | null;
      if (!t || t.kind !== "git" || !t.repo || !t.installationId || !t.branch) return [];
      if (!owned.has(`${row.organizationId}:${t.installationId}`)) return [];
      const [owner, repo] = t.repo.split("/");
      if (!owner || !repo) return [];
      return [{ row, installationId: t.installationId, owner, repo, branch: t.branch }];
    });

    for (const w of watches) {
      await this.checkOne(w);
    }
  }

  private async checkOne(w: Watch): Promise<void> {
    try {
      const sha = await getBranchHeadSha(w.installationId, w.owner, w.repo, w.branch);
      if (!sha || sha === w.row.gitLastSha) return;

      // Record the new SHA up-front so a slow/failing run isn't re-triggered.
      // The compare-and-swap on the observed SHA makes this transition atomic
      // across watcher instances: only the one whose UPDATE matches gets to run
      // the workflow, so a commit fires exactly once even with N replicas (or
      // two instances overlapping during a rolling deploy).
      const observed = w.row.gitLastSha;
      const claimed = await db
        .update(workflows)
        .set({ gitLastSha: sha, updatedAt: new Date() })
        .where(
          and(
            eq(workflows.id, w.row.id),
            observed == null ? isNull(workflows.gitLastSha) : eq(workflows.gitLastSha, observed),
          ),
        )
        .returning({ id: workflows.id });
      if (claimed.length === 0) return; // another instance claimed this transition

      // Don't run on the very first observation (i.e. on connect), only on
      // subsequent commits.
      if (observed == null) return;

      await runOrgWorkflow({
        organizationId: w.row.organizationId,
        workflowId: w.row.id,
        triggerSource: "git",
      });
    } catch (e) {
      console.error(`[github-watcher] check failed for workflow ${w.row.id}:`, e);
    }
  }
}
