/**
 * A repository's cryptography inventory (`static-checks/crypto-inventory.ts`)
 * and a namespace's list of them.
 *
 * - **Reading takes `read`**, decided by the middleware from `repoAccess`
 *   before any of this runs, so a private repository's inventory is as
 *   missing as the repository to anyone who cannot read it. The inventory
 *   says nothing its files do not.
 * - **The namespace list goes through `visibleTo`** (`searchRepositories`):
 *   only repositories the caller can read are in it, with no count of the
 *   rest.
 * - **Dismissing, restoring and Scan now take `write`**, and a person or an
 *   API key: a CI job's token never reaches this group.
 * - **The CBOM is the JSON API's**: a response like any other, which the
 *   page saves as a file, so there is no URL outside the API to keep in step.
 * - **What a model said is beside an asset, never in its place.** An asset's
 *   `assessment` is joined to it by key when a page is read
 *   (`review/crypto-assessment-store.ts`); the counts, the list's filters
 *   and the CBOM are the static scanner's alone. Assess with AI takes
 *   `write`, review agents on for the repository and an organisation to
 *   bill, as asking for a review run does.
 */
import { HttpApiBuilder } from "effect/http-api";
import {
  NIST_IR_8547_TIMELINE,
  buildCryptoCbom,
  cryptoRuleTitle,
  serializeCryptoCbom,
} from "@infrawrench/client-core";
import {
  type CryptoAssessmentRun,
  type CryptoAssessmentState,
  type CryptoAssessmentView,
  type CryptoAssetView,
  type CryptoCounts,
  type CryptoInventory,
  type CryptoScan,
  GitApi,
  accessAtLeast,
  notFound,
  ok,
  unprocessable,
} from "@infrawrench/git-contract";
import { pageSize } from "../../db/cursor";
import { getNamespaceBySlug } from "../../db/namespaces";
import { searchRepositories } from "../../db/repository-lists";
import { getReviewSettings } from "../../db/review";
import { RepoReaderError } from "../../repo/reader";
import { REVIEW_AGENTS_OFF, enqueueCryptoAssessmentQuietly } from "../../review/crypto-assessment";
import {
  type CryptoAssessmentRow,
  type CryptoAssessmentRunRow,
  assessedCountOfScan,
  assessmentsOfScan,
  latestCryptoAssessmentRun,
  queueCryptoAssessmentRun,
} from "../../review/crypto-assessment-store";
import { reviewAvailability } from "../../review/policy";
import {
  type CryptoCountsValue,
  type CryptoScanRow,
  type ListedCryptoAsset,
  allCryptoAssets,
  assetOfRow,
  countsOfScans,
  dismissCryptoAsset,
  listCryptoAssets,
  queueCryptoScan,
  restoreCryptoAsset,
  scanHasAsset,
  scansOf,
} from "../../static-checks/crypto-store";
import { enabledStaticChecks } from "../../static-checks/index";
import { enqueueStaticQuietly } from "../../static-checks/queue";
import { type RepoCx, op, repoOp } from "../context";
import { iso, isoOrNull, peopleById, toRepositoryRef } from "../views/repositories";

const scanView = (row: CryptoScanRow): CryptoScan => ({
  id: row.id,
  commitOid: row.commitOid,
  scannerVersion: row.scannerVersion,
  status: row.status,
  trigger: row.trigger,
  filesScanned: row.filesScanned,
  assetsCount: row.assetsCount,
  capsHit: [...row.capsHit],
  skippedCounts: { ...row.skippedCounts },
  error: row.error,
  createdAt: iso(row.createdAt),
  finishedAt: isoOrNull(row.finishedAt),
});

const countsView = (counts: CryptoCountsValue | undefined): CryptoCounts => ({
  total: counts?.total ?? 0,
  byStatus: {
    vulnerable: 0,
    hybrid: 0,
    pq: 0,
    "not-affected": 0,
    unknown: 0,
    ...counts?.byStatus,
  },
  byPriority: { "1": 0, "2": 0, "3": 0, "4": 0, ...counts?.byPriority },
});

const TIMELINE: CryptoInventory["timeline"] = {
  source: {
    name: NIST_IR_8547_TIMELINE.source.name,
    title: NIST_IR_8547_TIMELINE.source.title,
    published: NIST_IR_8547_TIMELINE.source.published,
    url: NIST_IR_8547_TIMELINE.source.url,
  },
  milestones: NIST_IR_8547_TIMELINE.milestones.map((milestone) => ({ ...milestone })),
};

const text = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

const assessmentRunView = (row: CryptoAssessmentRunRow): CryptoAssessmentRun => ({
  id: row.id,
  status: row.status,
  trigger: row.trigger,
  groupsCount: row.groupsCount,
  assessedCount: row.assessedCount,
  groupsLeft: row.groupsLeft,
  model: row.model,
  costMicros: row.costMicros,
  error: row.error,
  createdAt: iso(row.createdAt),
  finishedAt: isoOrNull(row.finishedAt),
});

/** What a model said, labelled as a model's. */
const assessmentView = (row: CryptoAssessmentRow): CryptoAssessmentView => ({
  source: "ai",
  verdict: row.verdict,
  summary: row.summary,
  migrationStep: row.migrationStep,
  group: row.assetGroup,
  model: row.model,
  at: iso(row.createdAt),
});

/** Whether Assess with AI can run for a repository, and why not. Null: it can. */
const assessmentRefusal = async (
  cx: RepoCx,
): Promise<{
  readonly reason: string;
  readonly code: "ai_unavailable" | "review_agents_off";
} | null> => {
  const availability = reviewAvailability(cx.repo);
  if (!availability.available) return { reason: availability.reason, code: "ai_unavailable" };
  if (!(await getReviewSettings(cx.repo.repository.id)).reviewAgentsEnabled) {
    return { reason: REVIEW_AGENTS_OFF, code: "review_agents_off" };
  }
  return null;
};

const assetViews = async (
  scanId: string,
  rows: readonly ListedCryptoAsset[],
): Promise<CryptoAssetView[]> => {
  const [person, assessments] = await Promise.all([
    peopleById(rows.map((row) => row.dismissal?.dismissedByUserId)),
    assessmentsOfScan(
      scanId,
      rows.map((row) => row.asset.assetKey),
    ),
  ]);
  return rows.map(({ asset, dismissal }) => ({
    key: asset.assetKey,
    path: asset.path,
    line: asset.line,
    column: asset.column,
    algorithm: asset.algorithm,
    keySize: asset.keySize,
    curve: asset.curve,
    usage: asset.usage,
    status: asset.status,
    priority: asset.priority,
    confidence: asset.confidence,
    ruleId: asset.ruleId,
    title: cryptoRuleTitle(asset.ruleId) ?? asset.ruleId,
    match: text(asset.detail["match"]),
    note: text(asset.detail["note"]),
    leakedPrivateKey: asset.detail["leakedPrivateKey"] === true,
    source: "static" as const,
    dismissal: dismissal
      ? {
          reason: dismissal.reason,
          by: person(dismissal.dismissedByUserId),
          at: iso(dismissal.dismissedAt),
        }
      : null,
    assessment: ((found) => (found ? assessmentView(found) : null))(
      assessments.get(asset.assetKey),
    ),
  }));
};

/** A person or an API key with `write`. The middleware has checked the level; this keeps tokens of other kinds out. */
const mayChange = (cx: RepoCx): boolean =>
  (cx.principal.kind === "user" || cx.principal.kind === "api-key") &&
  accessAtLeast(cx.access, "write");

const scansFor = async (repositoryId: string) =>
  (await scansOf([repositoryId])).get(repositoryId) ?? { done: null, latest: null };

const offsetOf = (cursor: string | undefined): number => {
  const offset = cursor === undefined ? 0 : Number.parseInt(cursor, 10);
  return Number.isSafeInteger(offset) && offset > 0 ? offset : 0;
};

export const CryptoHandlers = HttpApiBuilder.group(GitApi, "crypto", (handlers) =>
  handlers
    .handle(
      "get",
      repoOp(async (cx): Promise<CryptoInventory> => {
        const { done, latest } = await scansFor(cx.repo.repository.id);
        const counts = done ? (await countsOfScans([done.id])).get(done.id) : undefined;
        const [refusal, assessedCount, latestRun] = await Promise.all([
          assessmentRefusal(cx),
          done ? assessedCountOfScan(done.id) : 0,
          latestCryptoAssessmentRun(cx.repo.repository.id),
        ]);
        const assessment: CryptoAssessmentState = {
          available: refusal === null,
          unavailableReason: refusal?.reason ?? null,
          assessedCount,
          latestRun: latestRun ? assessmentRunView(latestRun) : null,
        };
        return {
          defaultBranch: cx.repo.repository.defaultBranch,
          scan: done ? scanView(done) : null,
          latestScan: latest && latest.id !== done?.id ? scanView(latest) : null,
          counts: countsView(counts),
          dismissedCount: counts?.dismissed ?? 0,
          timeline: TIMELINE,
          assessment,
          viewerCanWrite: mayChange(cx),
        };
      }),
    )
    .handle(
      "listAssets",
      repoOp(async (cx, { query }) => {
        const { done } = await scansFor(cx.repo.repository.id);
        if (!done) return { items: [], nextCursor: null };
        const limit = pageSize(query.limit);
        const offset = offsetOf(query.cursor);
        const rows = await listCryptoAssets({
          scanId: done.id,
          view: query.view ?? "open",
          status: query.status,
          path: query.path,
          hideTests: query.tests === "hide",
          offset,
          limit: limit + 1,
        });
        return {
          items: await assetViews(done.id, rows.slice(0, limit)),
          nextCursor: rows.length > limit ? String(offset + limit) : null,
        };
      }),
    )
    .handle(
      "cbom",
      repoOp(async (cx): Promise<unknown> => {
        const { done } = await scansFor(cx.repo.repository.id);
        if (!done) throw unprocessable("This repository has not been scanned yet", "no_scan");
        const assets = (await allCryptoAssets(done.id))
          .filter(({ dismissal }) => dismissal === null)
          .map(({ asset }) => assetOfRow(asset));
        const bom = buildCryptoCbom(assets, {
          subject: {
            name: `${cx.repo.owner.slug}/${cx.repo.repository.name}`,
            version: done.commitOid,
          },
          ...(done.finishedAt ? { timestamp: iso(done.finishedAt) } : {}),
        });
        // Through the writer, so the document's key order is the one it promises.
        return JSON.parse(serializeCryptoCbom(bom)) as unknown;
      }),
    )
    .handle(
      "scan",
      repoOp(async (cx): Promise<CryptoScan> => {
        if (!mayChange(cx)) throw unprocessable("A scan is asked for by a person or an API key");
        const { repository } = cx.repo;
        const settings = await getReviewSettings(repository.id);
        if (!enabledStaticChecks(settings.staticChecks).includes("crypto")) {
          throw unprocessable(
            "The cryptography check is off for this repository: an administrator turns it on in its review settings",
            "static_check_off",
          );
        }
        let commitOid: string;
        try {
          commitOid = (await cx.git.resolveRef(`refs/heads/${repository.defaultBranch}`)).commitOid;
        } catch (error) {
          if (
            error instanceof RepoReaderError &&
            (error.code === "repository_empty" || error.code === "ref_not_found")
          ) {
            throw unprocessable(
              "Nothing has been pushed to the default branch",
              "repository_empty",
            );
          }
          throw error;
        }
        const queued = await queueCryptoScan({
          repositoryId: repository.id,
          commitOid,
          trigger: "manual",
          requestedByUserId: cx.userId,
        });
        // A manual request always answers a row: the one already waiting, or a new one.
        const row = queued!.row;
        if (queued!.queued)
          await enqueueStaticQuietly(cx.env, { type: "crypto-scan", scanId: row.id });
        return scanView(row);
      }),
    )
    .handle(
      "assess",
      repoOp(async (cx): Promise<CryptoAssessmentRun> => {
        if (!mayChange(cx)) {
          throw unprocessable("An assessment is asked for by a person or an API key");
        }
        const { done } = await scansFor(cx.repo.repository.id);
        if (!done) throw unprocessable("This repository has not been scanned yet", "no_scan");
        const refusal = await assessmentRefusal(cx);
        if (refusal) throw unprocessable(refusal.reason, refusal.code);
        // The run already waiting or working is answered instead of a second.
        const { row, queued } = await queueCryptoAssessmentRun({
          repositoryId: cx.repo.repository.id,
          trigger: "manual",
          requestedByUserId: cx.userId,
        });
        if (queued) await enqueueCryptoAssessmentQuietly(cx.env, row.id);
        return assessmentRunView(row);
      }),
    )
    .handle(
      "dismiss",
      repoOp(async (cx, { payload }) => {
        if (!mayChange(cx)) throw unprocessable("An asset is dismissed by a person or an API key");
        const { done } = await scansFor(cx.repo.repository.id);
        if (!done || !(await scanHasAsset(done.id, payload.assetKey))) {
          throw notFound("The inventory has no such asset");
        }
        await dismissCryptoAsset({
          repositoryId: cx.repo.repository.id,
          assetKey: payload.assetKey,
          reason: (payload.reason ?? "").trim(),
          userId: cx.userId,
        });
        return ok;
      }),
    )
    .handle(
      "restore",
      repoOp(async (cx, { params }) => {
        if (!mayChange(cx)) throw unprocessable("An asset is restored by a person or an API key");
        await restoreCryptoAsset(cx.repo.repository.id, params.assetKey);
        return ok;
      }),
    ),
);

export const CryptoListsHandlers = HttpApiBuilder.group(GitApi, "cryptoLists", (handlers) =>
  handlers.handle(
    "listForNamespace",
    op(async (cx, { params, query }) => {
      const namespace = await getNamespaceBySlug(params.namespace);
      if (!namespace) throw notFound("No such user or organisation");
      // `visibleTo` is in the query: a repository the caller cannot read is not in the page at all.
      const found = await searchRepositories({
        viewer: await cx.viewer(),
        namespaceId: namespace.id,
        cursor: query.cursor,
        limit: query.limit,
      });
      const scans = await scansOf(found.items.map(({ repository }) => repository.id));
      const done = found.items.flatMap(({ repository }) => {
        const scan = scans.get(repository.id)?.done;
        return scan ? [scan.id] : [];
      });
      const counts = await countsOfScans(done);
      return {
        items: found.items.map((repo) => {
          const scan = scans.get(repo.repository.id)?.done ?? null;
          const own = scan ? counts.get(scan.id) : undefined;
          return {
            repository: toRepositoryRef(repo),
            scan: scan ? scanView(scan) : null,
            counts: countsView(own),
            dismissedCount: own?.dismissed ?? 0,
          };
        }),
        nextCursor: found.nextCursor,
      };
    }),
  ),
);
