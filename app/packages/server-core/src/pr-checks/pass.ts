/**
 * The github-watcher's pull request pass: for every enabled repository, list
 * its open pull requests, and check each head commit not checked before.
 *
 * Polling, like the rest of the watcher, rather than a webhook: the GitHub
 * App integration has no webhook endpoint and adding one would mean a second
 * secret and a public route for one feature. A commit is checked within a
 * tick or two of being pushed, which is well inside the time a reviewer
 * takes to open the pull request.
 *
 * **Exactly once per commit** comes from the claim: the run row is inserted
 * under a unique (repository, pull, head sha) index before any work, so two
 * replicas (or two overlapping ticks) cannot both post. A run that throws
 * part-way is marked failed and is not retried on its own; the next push
 * gets a fresh check.
 *
 * **Never runs code from the pull request.** The Terraform is read as text,
 * because a pull request from a fork would otherwise run its author's code
 * with the org's credentials.
 *
 * **The check is built from sections** (`sections/`): `cost` is the check as
 * it always was, `crypto` is the cryptography the pull request introduces
 * (static analysis; on unless the organisation turned it off). One check
 * run and one sticky comment carry whatever the enabled sections found.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import {
  PR_CHECK_COMMENT_MARKER,
  PR_CHECK_LIMITS,
  PR_CHECK_NAME,
  classifyPrCheckPath,
  pathInPrCheckDirectories,
  type PrCheckConclusion,
  type PrCheckPreview,
  type PrCheckReport,
  type PrCheckRepository,
} from "@infrawrench/client-core";

import { orgAppUrl } from "../app-url.js";
import { getCodeCryptoSettings } from "../code-crypto/settings.js";
import { loadTerraformCryptoAttributes } from "../code-crypto/terraform.js";
import { getCryptoSettings } from "../crypto/settings.js";
import { db } from "../db/client.js";
import { githubInstallations, prCheckRepositories, prCheckRuns } from "../db/schema.js";
import { isGithubAppConfigured } from "../github/app.js";
import {
  completeCheckRun,
  createCheckRun,
  createPullRequestComment,
  findPullRequestCommentByMarker,
  getFile,
  getMergeBaseSha,
  getPullRequest,
  listOpenPullRequests,
  listPullRequestFiles,
  updatePullRequestComment,
  type GithubOpenPullRequest,
  type GithubPullRequestFile,
} from "../github/issues-api.js";
import { analyzePrCheck, type PrCheckSourceFile } from "./analyze.js";
import type { RenderLinks } from "./render.js";
import { prunePrCheckRuns } from "./runs.js";
import { analyzeCryptoSection, selectCryptoFiles } from "./sections/crypto.js";
import {
  renderSectionsComment,
  renderSectionsOutput,
  sectionsConclusion,
  sectionsMarkdown,
  sectionsTitle,
  sectionsWorthComment,
} from "./sections/index.js";
import { toPrCheckRepository } from "./settings.js";

/** Pull requests analysed per tick across all orgs; the rest wait a tick. */
const MAX_CHECKS_PER_TICK = 10;
/** Open pull requests looked at per repository, most recently updated first. */
const MAX_OPEN_PULLS = 30;
/** YAML files fetched just to see whether they are Kubernetes manifests. */
const MAX_YAML_PROBES = 20;
const PRUNE_EVERY_MS = 60 * 60 * 1000;

let lastPrunedAt = 0;

export function prCheckLinks(organizationId: string): RenderLinks {
  return {
    iacUrl: orgAppUrl(organizationId, "settings/pr-checks"),
    resourceUrl: (c) =>
      c.resourceId && c.pluginId && c.resourceTypeId
        ? orgAppUrl(
            organizationId,
            `resources/${encodeURIComponent(c.pluginId)}/${encodeURIComponent(c.resourceTypeId)}/${encodeURIComponent(c.resourceId)}`,
          )
        : null,
  };
}

/**
 * What every section reads a pull request through: its file list, its merge
 * base, and a reader that fetches a file at a commit once however many
 * sections ask for it.
 */
export interface PullRequestContext {
  installationId: number;
  repo: string;
  pull: GithubOpenPullRequest;
  listed: { files: GithubPullRequestFile[]; truncated: boolean };
  /** The merge base: the "before" side of every file. */
  base: string;
  /** A file's text at a commit, or null when it is not there. */
  readFile(path: string, ref: string): Promise<string | null>;
}

export async function loadPullRequestContext(
  installationId: number,
  repo: string,
  pull: GithubOpenPullRequest,
): Promise<PullRequestContext> {
  const listed = await listPullRequestFiles(installationId, repo, pull.number);
  const base =
    (await getMergeBaseSha(installationId, repo, pull.baseSha, pull.headSha).catch(() => null)) ??
    pull.baseSha;
  const read = new Map<string, Promise<string | null>>();
  return {
    installationId,
    repo,
    pull,
    listed,
    base,
    readFile(path, ref) {
      const key = `${ref}\u001f${path}`;
      let pending = read.get(key);
      if (!pending) {
        pending = getFile(installationId, repo, path, ref).then((x) => x?.content ?? null);
        read.set(key, pending);
      }
      return pending;
    },
  };
}

/**
 * Both sides of every infrastructure file a pull request changes, read at
 * the merge base and the head through the installation.
 */
export async function loadPullRequestSources(
  installationId: number,
  repo: string,
  pull: GithubOpenPullRequest,
  directories: readonly string[],
  context?: PullRequestContext,
): Promise<{ files: PrCheckSourceFile[]; notes: string[] }> {
  const notes: string[] = [];
  const cx = context ?? (await loadPullRequestContext(installationId, repo, pull));
  const { listed, base } = cx;
  if (listed.truncated) notes.push("The pull request changes more files than the check reads.");

  const candidates = listed.files.filter((f) => {
    if (!pathInPrCheckDirectories(f.filename, directories)) return false;
    if (classifyPrCheckPath(f.filename)) return true;
    // YAML needs its content to classify; CI workflow files never qualify.
    return /\.ya?ml$/i.test(f.filename) && !f.filename.startsWith(".github/");
  });

  const files: PrCheckSourceFile[] = [];
  let yamlProbes = 0;
  for (const f of candidates) {
    if (files.length >= PR_CHECK_LIMITS.maxFiles) {
      notes.push(`Only the first ${PR_CHECK_LIMITS.maxFiles} infrastructure files were read.`);
      break;
    }
    const isYaml = !classifyPrCheckPath(f.filename);
    if (isYaml && ++yamlProbes > MAX_YAML_PROBES) continue;
    const previous = f.previousFilename ?? f.filename;
    const [after, before] = await Promise.all([
      f.status === "removed" ? null : cx.readFile(f.filename, pull.headSha),
      f.status === "added" ? null : cx.readFile(previous, base),
    ]);
    if (before === null && after === null) continue;
    const tooBig = [before, after].some(
      (t) => t !== null && t.length > PR_CHECK_LIMITS.maxFileBytes,
    );
    if (tooBig) {
      notes.push(`${f.filename} is too large to analyse.`);
      continue;
    }
    if (isYaml && !classifyPrCheckPath(f.filename, after ?? before)) continue;
    files.push({ path: f.filename, previousPath: f.previousFilename, before, after });
  }
  return { files, notes };
}

/**
 * Both sides of the changed files the cryptography section reads: the ones
 * the scanner has rules for, inside the repository's directories, up to the
 * section's cap. What is left out is counted, never dropped quietly.
 */
export async function loadPullRequestCryptoSources(
  context: PullRequestContext,
  directories: readonly string[],
): Promise<{ files: PrCheckSourceFile[]; unread: Record<string, number>; capsHit: string[] }> {
  const selected = selectCryptoFiles(
    context.listed.files.filter((f) => pathInPrCheckDirectories(f.filename, directories)),
  );
  const capsHit = [...selected.capsHit];
  if (context.listed.truncated) capsHit.push("changes");
  const unread = { ...selected.unread };
  const files: PrCheckSourceFile[] = [];
  for (const f of selected.files) {
    const [after, before] = await Promise.all([
      context.readFile(f.filename, context.pull.headSha),
      f.status === "added"
        ? null
        : context.readFile(f.previousFilename ?? f.filename, context.base),
    ]);
    if (after === null) {
      unread["unread"] = (unread["unread"] ?? 0) + 1;
      continue;
    }
    files.push({ path: f.filename, previousPath: f.previousFilename, before, after });
  }
  return { files, unread, capsHit };
}

/** What the sections are run over. */
interface SectionSources {
  /** Infrastructure files, for the cost section. */
  cost: PrCheckSourceFile[];
  /** Files for the cryptography section; null when the organisation turned it off. */
  crypto: {
    files: PrCheckSourceFile[];
    unread?: Record<string, number>;
    capsHit?: readonly string[];
  } | null;
  notes: string[];
}

/**
 * Run the sections and put what they found in one report. The cost section
 * always runs; the cryptography section runs when its files were supplied
 * (the caller leaves them out when the organisation turned it off), at the
 * organisation's severity.
 */
async function analyzeSections(
  organizationId: string,
  sources: SectionSources,
  options: { repo: string | null; directories: readonly string[] },
): Promise<PrCheckReport> {
  const report = await analyzePrCheck(organizationId, sources.cost, {
    repo: options.repo,
    directories: [...options.directories],
  });
  report.notes.push(...sources.notes);
  if (sources.crypto) {
    const [settings, terraformCryptoAttributes] = await Promise.all([
      getCryptoSettings(organizationId),
      loadTerraformCryptoAttributes(),
    ]);
    report.crypto = analyzeCryptoSection({
      files: sources.crypto.files,
      severity: settings.defaultNewClassicalSeverity,
      terraformCryptoAttributes,
      unread: sources.crypto.unread,
      capsHit: sources.crypto.capsHit,
    });
  }
  return report;
}

/** Whether the organisation has the cryptography section on: decides whether its files are fetched. */
async function cryptoSectionEnabled(organizationId: string): Promise<boolean> {
  return (await getCodeCryptoSettings(organizationId)).prCheckEnabled;
}

/** Everything the sections need of one pull request, read through the installation. */
async function loadSectionSources(
  organizationId: string,
  repository: PrCheckRepository,
  pull: GithubOpenPullRequest,
): Promise<SectionSources> {
  const context = await loadPullRequestContext(repository.installationId, repository.repo, pull);
  const cost = await loadPullRequestSources(
    repository.installationId,
    repository.repo,
    pull,
    repository.directories,
    context,
  );
  const crypto = (await cryptoSectionEnabled(organizationId))
    ? await loadPullRequestCryptoSources(context, repository.directories)
    : null;
  return { cost: cost.files, crypto, notes: cost.notes };
}

/** Analyse a pull request without posting anything: the CLI and settings preview. */
export async function previewPullRequestCheck(
  organizationId: string,
  repository: PrCheckRepository,
  pullNumber: number,
): Promise<PrCheckPreview | null> {
  const pull = await getPullRequest(repository.installationId, repository.repo, pullNumber);
  if (!pull) return null;
  const sources = await loadSectionSources(organizationId, repository, pull);
  const report = await analyzeSections(organizationId, sources, {
    repo: repository.repo,
    directories: repository.directories,
  });
  return toPreview(organizationId, report, repository);
}

/**
 * Analyse files a caller supplied (a local diff from the CLI or an editor).
 * The cryptography section reads the same files, so it sees what the caller
 * chose to send: infrastructure files, from every client today.
 */
export async function previewFilesCheck(
  organizationId: string,
  files: PrCheckSourceFile[],
  repository: PrCheckRepository | null,
  repo: string | null,
): Promise<PrCheckPreview> {
  const report = await analyzeSections(
    organizationId,
    {
      cost: files,
      crypto: (await cryptoSectionEnabled(organizationId)) ? { files } : null,
      notes: [],
    },
    { repo: repository?.repo ?? repo, directories: repository?.directories ?? [] },
  );
  return toPreview(organizationId, report, repository);
}

function toPreview(
  organizationId: string,
  report: PrCheckReport,
  repository: PrCheckRepository | null,
): PrCheckPreview {
  const links = prCheckLinks(organizationId);
  return {
    report,
    conclusion: sectionsConclusion(report, repository),
    title: sectionsTitle(report),
    markdown: sectionsMarkdown(report, links),
  };
}

interface Candidate {
  repository: PrCheckRepository;
  organizationId: string;
}

/** Enabled repositories whose installation is still connected to their org. */
async function loadCandidates(): Promise<Candidate[]> {
  const rows = await db
    .select({ repository: prCheckRepositories })
    .from(prCheckRepositories)
    .innerJoin(
      githubInstallations,
      and(
        eq(githubInstallations.organizationId, prCheckRepositories.organizationId),
        eq(githubInstallations.installationId, prCheckRepositories.installationId),
        isNull(githubInstallations.deletedAt),
      ),
    )
    .where(eq(prCheckRepositories.enabled, true));
  return rows.map((r) => ({
    repository: toPrCheckRepository(r.repository),
    organizationId: r.repository.organizationId,
  }));
}

/** One tick of the pass. Never throws: every repository is independent. */
export async function runPrCheckPass(): Promise<void> {
  if (!isGithubAppConfigured()) return;
  if (Date.now() - lastPrunedAt > PRUNE_EVERY_MS) {
    lastPrunedAt = Date.now();
    await prunePrCheckRuns().catch((e) => console.error("[pr-checks] prune failed:", e));
  }

  let budget = MAX_CHECKS_PER_TICK;
  for (const { repository, organizationId } of await loadCandidates()) {
    if (budget <= 0) return;
    let pulls: GithubOpenPullRequest[];
    try {
      pulls = await listOpenPullRequests(
        repository.installationId,
        repository.repo,
        MAX_OPEN_PULLS,
      );
    } catch (e) {
      console.warn(`[pr-checks] could not list pull requests in ${repository.repo}:`, e);
      continue;
    }
    for (const pull of pulls) {
      if (budget <= 0) return;
      const runId = randomUUID();
      const claimed = await db
        .insert(prCheckRuns)
        .values({
          id: runId,
          organizationId,
          repositoryId: repository.id,
          pullNumber: pull.number,
          pullTitle: pull.title.slice(0, 500),
          pullUrl: pull.htmlUrl || null,
          headSha: pull.headSha,
          baseSha: pull.baseSha,
          status: "running",
        })
        .onConflictDoNothing()
        .returning({ id: prCheckRuns.id });
      if (claimed.length === 0) continue; // checked already, or another replica has it
      budget--;
      await checkPullRequest(organizationId, repository, pull, runId);
    }
  }
}

async function previousComment(repositoryId: string, pullNumber: number): Promise<number | null> {
  const [row] = await db
    .select({ commentId: prCheckRuns.commentId })
    .from(prCheckRuns)
    .where(
      and(
        eq(prCheckRuns.repositoryId, repositoryId),
        eq(prCheckRuns.pullNumber, pullNumber),
        isNotNull(prCheckRuns.commentId),
      ),
    )
    .orderBy(desc(prCheckRuns.createdAt))
    .limit(1);
  return row?.commentId ?? null;
}

/** Keep one summary comment per pull request: edit it, or post it once. */
async function upsertComment(
  repository: PrCheckRepository,
  pullNumber: number,
  body: string,
): Promise<{ id: number; htmlUrl: string | null }> {
  const { installationId, repo } = repository;
  const known =
    (await previousComment(repository.id, pullNumber)) ??
    (
      await findPullRequestCommentByMarker(
        installationId,
        repo,
        pullNumber,
        PR_CHECK_COMMENT_MARKER,
      )
    )?.id ??
    null;
  if (known !== null) {
    const updated = await updatePullRequestComment(installationId, repo, known, body);
    if (updated) return updated;
  }
  return createPullRequestComment(installationId, repo, pullNumber, body);
}

async function checkPullRequest(
  organizationId: string,
  repository: PrCheckRepository,
  pull: GithubOpenPullRequest,
  runId: string,
): Promise<void> {
  const { installationId, repo } = repository;
  const links = prCheckLinks(organizationId);
  const detailsUrl = links.iacUrl;
  let checkRun: { id: number; htmlUrl: string | null } | null = null;
  try {
    checkRun = await createCheckRun(installationId, repo, {
      name: PR_CHECK_NAME,
      headSha: pull.headSha,
      externalId: runId,
      detailsUrl,
    });
    await db
      .update(prCheckRuns)
      .set({ checkRunId: checkRun.id, checkRunUrl: checkRun.htmlUrl })
      .where(eq(prCheckRuns.id, runId));

    const sources = await loadSectionSources(organizationId, repository, pull);
    const report = await analyzeSections(organizationId, sources, {
      repo,
      directories: repository.directories,
    });
    const conclusion: PrCheckConclusion = sectionsConclusion(report, repository);

    await completeCheckRun(installationId, repo, checkRun.id, {
      conclusion,
      output: renderSectionsOutput(report, links),
      detailsUrl,
    });

    // The comment is for pull requests a section has something to say
    // about; on every other pull request the check alone says "nothing to see".
    let comment: { id: number; htmlUrl: string | null } | null = null;
    if (repository.commentEnabled && sectionsWorthComment(report)) {
      comment = await upsertComment(
        repository,
        pull.number,
        renderSectionsComment(report, repository, links, pull.headSha),
      ).catch((e) => {
        console.warn(`[pr-checks] comment failed on ${repo}#${pull.number}:`, e);
        report.notes.push("The summary comment could not be posted.");
        return null;
      });
    }

    await db
      .update(prCheckRuns)
      .set({
        status: "completed",
        conclusion,
        report,
        commentId: comment?.id ?? null,
        commentUrl: comment?.htmlUrl ?? null,
        completedAt: new Date(),
      })
      .where(eq(prCheckRuns.id, runId));
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[pr-checks] check failed on ${repo}#${pull.number}:`, e);
    if (checkRun) {
      await completeCheckRun(installationId, repo, checkRun.id, {
        conclusion: "neutral",
        output: {
          title: "Infrawrench could not analyse this pull request",
          summary: `The check stopped before it finished: ${message.slice(0, 1_000)}`,
        },
        detailsUrl,
      }).catch(() => {});
    }
    await db
      .update(prCheckRuns)
      .set({ status: "failed", error: message.slice(0, 2_000), completedAt: new Date() })
      .where(eq(prCheckRuns.id, runId))
      .catch(() => {});
  }
}
