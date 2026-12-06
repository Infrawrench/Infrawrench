/**
 * Traces: what an agent recorded while it worked (`git_trace_entries`).
 *
 * - **Who writes.** A person with `write` on the repository (a session, or a
 *   personal token with `repo:write`; the token's scope is `runHandler`'s
 *   check, the level is checked here because the endpoint's gate is `read`,
 *   which is all a CI job's token has). An API key with `write`. A CI job's
 *   token for this repository, on the branch its run is of and no other: a
 *   job is one run of one commit, and what it records is about that work. A
 *   job of a fork's proposed branch records nothing (it is not trusted with
 *   the base repository's record), and neither does a token minted for no
 *   run. Everything else is a 403.
 * - **Masked before stored.** Every string an entry carries goes through
 *   `maskSecrets` (`review/trace.ts` `prepareTraceEntries`) on its way into
 *   the row, never on the way out: nothing unmasked is ever at rest, and the
 *   answer to `record` is the masked rows, so an agent sees what was kept.
 * - **Previews show only this repository's files.** A `preview` entry's
 *   media are images and videos already uploaded to this repository
 *   (`uploads/route.ts`), checked to be there, and HTML documents sent in the
 *   entry itself. A document is masked like every other string (the secret
 *   files' values, then the shapes that say what they are; not the guesses
 *   by name, which would rewrite a page's own styles and scripts) and only
 *   then kept (`previews/store.ts`), once everything else about the call has
 *   passed. An address anywhere else is refused: a preview never loads from
 *   another site.
 * - **Bounded.** `review/trace.ts` has the limits and why. The API's own
 *   admission counts the call against its caller as a write.
 * - **Claimed by the next push.** `record` only inserts rows with no
 *   version; `events/versions.ts` gives them to the version the branch's
 *   next push makes.
 *
 * Reading is the repository's readers'. A branch's trace is its versions'
 * entries and what waits on it for the next push.
 */
import { HttpApiBuilder } from "effect/http-api";
import { CI_AGENT_KIND } from "@infrawrench/client-core";
import {
  GitApi,
  PREVIEW_LIMITS,
  type TraceEntry,
  type TraceEntryCreate,
  accessAtLeast,
  forbidden,
  notFound,
  previewFileOfPath,
  previewPathOf,
  unprocessable,
} from "@infrawrench/git-contract";
import type { GitTraceMedia } from "@infrawrench/server-core/db/schema";
import { getCiRun } from "../../db/automation";
import { decodeCursor, pageSize } from "../../db/cursor";
import {
  type TraceEntryRow,
  type TraceScope,
  insertTraceEntries,
  listTraceEntries,
  pendingTraceCounts,
  versionNumbersById,
  versionsOfBranch,
} from "../../db/traces";
import { siteOrigin } from "../../env";
import { type PreviewBucket, previewKey, storeHtmlPreview } from "../../previews/store";
import { maskSecretShapes } from "../../review/masking";
import {
  TRACE_LIMITS,
  type TraceEntryInput,
  byteLength,
  prepareAgent,
  prepareTraceEntries,
  traceRefusalMessage,
} from "../../review/trace";
import { uploaderOf } from "../../uploads/route";
import { uploadKey } from "../../uploads/store";
import { maskPayload, valuesToMaskWith } from "../../review/secret-values";
import { ownBranchOnly } from "../agent-token";
import { type RepoCx, repoOp } from "../context";
import { iso, peopleById } from "../views/repositories";

/** Characters no ref name has: controls, space, and what Git gives a meaning to. */
const NOT_IN_A_REF = new Set(["~", "^", ":", "?", "*", "[", "\\"]);

/** A branch as a trace names it: short, and a name a ref could have. */
export const traceBranch = (value: string): string => {
  const branch = value.startsWith("refs/heads/") ? value.slice("refs/heads/".length) : value;
  const strange = [...branch].some(
    (character) =>
      character.charCodeAt(0) <= 0x20 ||
      character.charCodeAt(0) === 0x7f ||
      NOT_IN_A_REF.has(character),
  );
  if (
    branch === "" ||
    strange ||
    branch.startsWith("/") ||
    branch.endsWith("/") ||
    branch.startsWith("refs/") ||
    branch.includes("..") ||
    branch.includes("//") ||
    branch.endsWith(".lock")
  ) {
    throw unprocessable("That is not a branch name");
  }
  return branch;
};

const NEEDS_WRITE = "Recording a trace needs write access to the repository";

/**
 * Whether the caller may record on `branch`, and as whom: the person, or
 * null for a job. Throws the 403 otherwise.
 */
const authorOf = async (cx: RepoCx, branch: string): Promise<string | null> => {
  const principal = cx.principal;
  if (principal.kind === "job") {
    // `repoAccess` already holds a job's token to its own repository; this says so again.
    if (principal.repositoryId !== cx.repo.repository.id || principal.workspaceId) {
      throw forbidden("This job's token is for another repository");
    }
    // An agent's token for one branch's markers: that branch, as nobody (the
    // entry names its agent). Its repository is already this one.
    if (principal.agentRef != null) {
      ownBranchOnly(cx, branch);
      return null;
    }
    // An agent session's token for pushing one branch (`ref`, minted by the app):
    // it records on that branch, as instructions already let it answer there.
    if (principal.ref != null) {
      if (principal.ref !== `refs/heads/${branch}`) {
        throw forbidden("This token records on the branch it pushes, and no other");
      }
      return null;
    }
    if (principal.runId === null) throw forbidden("Only a CI run's own token records a trace");
    const run = await getCiRun(
      cx.repo.repository.id,
      cx.repo.owner.organizationId,
      principal.runId,
    );
    if (!run || run.fromFork) {
      throw forbidden("This job's run does not record traces on this repository");
    }
    if (run.headRef !== branch) {
      throw forbidden("This job records on the branch its run is of, and no other");
    }
    return null;
  }
  if (principal.kind !== "user" && principal.kind !== "api-key") throw forbidden(NEEDS_WRITE);
  if (!accessAtLeast(cx.access, "write")) throw forbidden(NEEDS_WRITE);
  return cx.userId;
};

/** An HTML document waiting to be kept: which piece of which entry it is. */
interface DocumentToKeep {
  readonly entry: number;
  readonly piece: number;
  readonly html: string;
}

/**
 * What the entries' `media` name, resolved: each `url` to a file this
 * repository has, each `html` to a document to keep once the call has
 * passed (its `url` is filled in then). Throws the 422 for anything else.
 * `entries` have been masked with the secret files' values already.
 */
const resolveMedia = async (
  cx: RepoCx,
  entries: readonly TraceEntryCreate[],
): Promise<{ readonly inputs: TraceEntryInput[]; readonly documents: DocumentToKeep[] }> => {
  const repositoryId = cx.repo.repository.id;
  const origins = [siteOrigin(cx.env), new URL(cx.request.url).origin];
  const documents: DocumentToKeep[] = [];
  const files: Array<{ readonly where: string; readonly key: string }> = [];
  let pieces = 0;
  let documentBytes = 0;
  const inputs = entries.map((entry, index): TraceEntryInput => {
    const media = (entry.media ?? []).map((piece, at): GitTraceMedia => {
      const where = `Entry ${index + 1}, media ${at + 1}`;
      const shown = { alt: piece.alt, caption: piece.caption ?? null };
      pieces += 1;
      if ((piece.url === undefined) === (piece.html === undefined)) {
        throw unprocessable(
          `${where}: give exactly one of \`url\` (an uploaded image or video) and \`html\` (a document)`,
        );
      }
      if (piece.html !== undefined) {
        const html = maskSecretShapes(piece.html);
        const size = byteLength(html);
        if (size > PREVIEW_LIMITS.htmlBytes) {
          throw unprocessable(
            `${where}: the document is ${size} bytes and at most ${PREVIEW_LIMITS.htmlBytes} are kept`,
            "too_large",
          );
        }
        documentBytes += size;
        documents.push({ entry: index, piece: at, html });
        return { kind: "html", url: "", ...shown };
      }
      const path = previewPathOf(piece.url ?? "", origins);
      const file = path === null ? null : previewFileOfPath(path);
      if (path === null || file === null) {
        throw unprocessable(
          `${where}: \`url\` is not a file on this forge. Upload the image or the video to this repository first and give the \`url\` the upload answers`,
        );
      }
      if (file.repositoryId !== repositoryId) {
        throw unprocessable(
          `${where}: that file belongs to another repository. Upload it to this one`,
        );
      }
      files.push({
        where,
        key:
          file.kind === "html"
            ? previewKey(repositoryId, file.name)
            : uploadKey(repositoryId, file.name),
      });
      return { kind: file.kind, url: path, ...shown };
    });
    return {
      kind: entry.kind,
      body: entry.body,
      anchors: entry.anchors,
      needsCode: entry.needsCode,
      evidence: entry.evidence,
      media,
    };
  });
  if (pieces > PREVIEW_LIMITS.mediaPerCall) {
    throw unprocessable(
      `One call shows at most ${PREVIEW_LIMITS.mediaPerCall} images, videos and documents: send the rest in another`,
    );
  }
  if (documentBytes > PREVIEW_LIMITS.htmlBytesPerCall) {
    throw unprocessable(
      `One call carries at most ${PREVIEW_LIMITS.htmlBytesPerCall} bytes of HTML: send the rest in another`,
      "too_large",
    );
  }
  // A file that is not there would be a broken slide: say so now, while the agent can still upload it.
  const found = await Promise.all(files.map((file) => cx.env.OBJECTS.head(file.key)));
  const missing = files.find((_, at) => found[at] === null);
  if (missing !== undefined) {
    throw unprocessable(`${missing.where}: there is no such file in this repository`);
  }
  return { inputs, documents };
};

const traceViews = async (rows: readonly TraceEntryRow[]): Promise<TraceEntry[]> => {
  const [person, numbers] = await Promise.all([
    peopleById(rows.map((row) => row.authorUserId)),
    versionNumbersById([
      ...new Set(rows.map((row) => row.versionId).filter((id): id is string => id !== null)),
    ]),
  ]);
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    body: row.body,
    anchors: row.anchors.map((anchor) => ({
      path: anchor.path,
      startLine: anchor.startLine ?? null,
      endLine: anchor.endLine ?? null,
    })),
    needsCode: row.needsCode,
    evidence: row.evidence
      ? {
          command: row.evidence.command ?? null,
          exitCode: row.evidence.exitCode ?? null,
          output: row.evidence.output ?? null,
          ciRunId: row.evidence.ciRunId ?? null,
          url: row.evidence.url ?? null,
        }
      : null,
    media: row.media.map((piece) => ({
      kind: piece.kind,
      url: piece.url,
      alt: piece.alt,
      caption: piece.caption ?? null,
    })),
    author: person(row.authorUserId),
    agent: row.agent
      ? { kind: row.agent.kind, name: row.agent.name, sessionRef: row.agent.sessionRef ?? null }
      : null,
    branch: row.branch,
    version: row.versionId === null ? null : (numbers.get(row.versionId) ?? null),
    createdAt: iso(row.createdAt),
  }));
};

/** Which entries a `list` reads: a branch's of this repository. */
const scopeOf = async (
  cx: RepoCx,
  query: { readonly branch: string; readonly version?: string | undefined },
): Promise<TraceScope> => {
  const branch = traceBranch(query.branch);
  ownBranchOnly(cx, branch);
  const versions = await versionsOfBranch(cx.repo.repository.id, branch);
  const pending: TraceScope["pending"] = { repositoryId: cx.repo.repository.id, branch };
  if (query.version === undefined) {
    return { versionIds: versions.map((version) => version.id), pending };
  }
  if (query.version === "pending") return { versionIds: [], pending };
  const wanted = versions.find((version) => version.number === Number(query.version));
  if (!wanted) throw notFound("No such version");
  return { versionIds: [wanted.id], pending: null };
};

export const TracesHandlers = HttpApiBuilder.group(GitApi, "traces", (handlers) =>
  handlers
    .handle(
      "record",
      repoOp(async (cx, { payload }) => {
        const branch = traceBranch(payload.branch);
        const authorUserId = await authorOf(cx, branch);
        if (branch === cx.repo.repository.defaultBranch) {
          throw unprocessable(
            "The default branch has no versions: record on the branch the work is on",
          );
        }
        // What Infrawrench CI writes a job's note commands as (server-core
        // `ci/git-notes.ts`): the page says "from CI" by it, so nobody else is it.
        if (payload.agent?.kind.trim().toLowerCase() === CI_AGENT_KIND) {
          throw unprocessable(
            `An agent of kind \`${CI_AGENT_KIND}\` is Infrawrench CI's own: name the agent another kind`,
          );
        }
        // A value from a secret file at the branch's head never reaches a row, even if the agent slips.
        const secretValues = await valuesToMaskWith(cx.git, `refs/heads/${branch}`);
        const { inputs, documents } = await resolveMedia(
          cx,
          maskPayload(payload.entries, secretValues).value,
        );
        const prepared = prepareTraceEntries(inputs);
        if (!Array.isArray(prepared)) {
          throw unprocessable(
            traceRefusalMessage(prepared),
            prepared.reason === "body_too_large" ? "too_large" : undefined,
          );
        }
        const waiting = await pendingTraceCounts(cx.repo.repository.id, branch);
        if (waiting.branch + prepared.length > TRACE_LIMITS.pendingPerBranch) {
          throw unprocessable(
            `This branch has ${waiting.branch} entries waiting for a push and takes ${TRACE_LIMITS.pendingPerBranch}: push, then record again`,
          );
        }
        if (waiting.repository + prepared.length > TRACE_LIMITS.pendingPerRepository) {
          throw unprocessable("This repository has too many trace entries waiting for a push");
        }
        // Kept last, once nothing can refuse the call, so a refusal leaves no document behind.
        const storedBy = uploaderOf(cx.principal);
        await Promise.all(
          documents.map(async (document) => {
            const media = prepared[document.entry]!.media;
            media[document.piece] = {
              ...media[document.piece]!,
              url: await storeHtmlPreview(
                cx.env.OBJECTS as unknown as PreviewBucket,
                cx.repo.repository.id,
                document.html,
                storedBy,
              ),
            };
          }),
        );
        const rows = await insertTraceEntries({
          repositoryId: cx.repo.repository.id,
          branch,
          authorUserId,
          agent: prepareAgent(payload.agent),
          entries: prepared,
        });
        return { entries: await traceViews(rows) };
      }),
    )
    .handle(
      "list",
      repoOp(async (cx, { query }) => {
        const scope = await scopeOf(cx, query);
        const page = await listTraceEntries(scope, {
          cursor: decodeCursor(query.cursor),
          limit: pageSize(query.limit),
          kind: query.kind,
        });
        return { items: await traceViews(page.items), nextCursor: page.nextCursor };
      }),
    ),
);
