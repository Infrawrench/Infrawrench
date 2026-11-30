/**
 * A repository's secret files: the routes that move their contents and the
 * list of who may read them. `secretAccess` (`auth/secret-access.ts`) decides
 * every call, on top of the repository level the contract's gate checked.
 *
 * Plaintext leaves only through `key`, `resolve` and `diff`, and each of
 * those records what it revealed (the path and the commit, never a value)
 * in `git_secret_events` and, for an organisation's repository, in the
 * app's audit log. Nothing here logs a value or an error that holds one.
 */
import { HttpApiBuilder } from "effect/http-api";
import {
  GitApi,
  type SecretReader,
  conflict,
  forbidden,
  notFound,
  unprocessable,
} from "@infrawrench/git-contract";
import { diffContents } from "@infrawrench/git-ops";
import { recordAudit } from "../../db/audit";
import { listCollaborators } from "../../db/collaborators";
import { toRepoForAccess } from "../../db/repositories";
import {
  type SecretEventAction,
  addSecretReader,
  listSecretReaders,
  recordSecretEvents,
  removeSecretReader,
} from "../../db/secret-readers";
import { userByUsername } from "../../db/users";
import { addSecretCiLend, listSecretCiLends, removeSecretCiLend } from "../../db/secret-ci-lends";
import {
  MAX_SECRET_CI_LENDS,
  secretCiLendPatternProblem,
} from "@infrawrench/server-core/git/secret-ci-lends";
import { hasAccess } from "../../auth/access";
import { type SecretAccess, repoAccess, secretAccess } from "../../auth/repo-access";
import type { Principal } from "../../auth/principal";
import { type RepoCx, repoOp, repoReadOp } from "../context";
import { hunkShapeOf } from "../views/secrets";
import { iso, peopleById } from "../views/repositories";

const ok = { ok: true as const };

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
const bytesOf = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "base64"));

/** What the caller may do with this repository's secret files. */
export const secretAccessOf = (cx: RepoCx): Promise<SecretAccess> =>
  secretAccess(cx.principal, toRepoForAccess(cx.repo));

const READ_REFUSAL = "Only the repository's secret readers can read its secret files";
const WRITE_REFUSAL = "Adding a secret file needs write access to the repository";

async function requireRead(cx: RepoCx): Promise<void> {
  if ((await secretAccessOf(cx)) !== "read") throw forbidden(READ_REFUSAL);
}

async function requireWrite(cx: RepoCx): Promise<void> {
  if ((await secretAccessOf(cx)) === "none") throw forbidden(WRITE_REFUSAL);
}

const viaOf = (principal: Principal): string =>
  principal.kind === "user" ? principal.via : principal.kind;

/** Who an event names: the person, or the API key's owner. */
const actorOf = (principal: Principal): string | null =>
  principal.kind === "user" || principal.kind === "api-key" ? principal.userId : null;

/**
 * Records reveals and purges. The organisation's audit log gets one row per
 * request (`git.secret.<action>`), the forge's own table one per path.
 */
function record(
  cx: RepoCx,
  action: SecretEventAction,
  items: ReadonlyArray<{ readonly path: string | null; readonly commitOid: string | null }>,
): void {
  const userId = actorOf(cx.principal);
  const via = viaOf(cx.principal);
  const repositoryId = cx.repo.repository.id;
  cx.background(
    recordSecretEvents(
      items.map((item) => ({
        repositoryId,
        userId,
        action,
        path: item.path,
        commitOid: item.commitOid,
        via,
      })),
    ),
  );
  const organizationId = cx.repo.owner.organizationId;
  if (organizationId !== null && userId !== null) {
    cx.background(
      recordAudit({
        organizationId,
        userId,
        action: `git.secret.${action}`,
        entityType: "git_repository",
        entityId: repositoryId,
        metadata: {
          repository: `${cx.repo.owner.slug}/${cx.repo.repository.name}`,
          files: items.slice(0, 100).map((item) => ({ path: item.path, commit: item.commitOid })),
          via,
        },
      }),
    );
  }
}

/** The namespace's owner and the collaborators with `admin`: who always reads, besides an organisation's `git:admin`. */
async function administrators(cx: RepoCx) {
  const collaborators = await listCollaborators(cx.repo.repository.id);
  const ids = [
    ...(cx.repo.owner.userId ? [cx.repo.owner.userId] : []),
    ...collaborators.filter((row) => row.role === "admin").map((row) => row.userId),
  ];
  const person = await peopleById(ids);
  return [...new Set(ids)].map(person).filter((ref) => ref !== null);
}

/** The secret files at a ref, as an agent working there is told of them: no plaintext. */
export async function agentSecretFiles(cx: RepoCx, ref: string) {
  const { files } = await cx.git.secretFiles({ ref }).catch(() => ({ files: [] }));
  if (files.length === 0) return [];
  const reads = (await secretAccessOf(cx)) === "read";
  return files.map((file) => ({
    path: file.path,
    mode: file.mode,
    readable: reads && !file.purged,
  }));
}

/** How long an answer that lists secret files beside something else waits for them. */
export const SECRET_FILES_WAIT_MS = 2500;

/**
 * The fields an answer gets from {@link agentSecretFiles}, waited on for at
 * most {@link SECRET_FILES_WAIT_MS}. A listing walks every directory of the
 * commit; on a repository's first read after its Durable Object woke that
 * took minutes, and a page that waited for it showed nothing of what else
 * it had (the agent, among the rest). Past the wait the answer says the
 * listing is still under way; the walk carries on in the object, which
 * keeps its answer, so asking again soon finds it.
 */
export async function secretFilesFields(
  listing: Promise<Awaited<ReturnType<typeof agentSecretFiles>>>,
  waitMs = SECRET_FILES_WAIT_MS,
): Promise<{
  secretFiles?: Awaited<ReturnType<typeof agentSecretFiles>>;
  secretFilesPending?: true;
}> {
  // Whatever comes of it once nobody waits is the object's to keep.
  listing.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), waitMs);
  });
  try {
    const files = await Promise.race([listing, late]);
    if (files === null) return { secretFilesPending: true };
    return files.length > 0 ? { secretFiles: files } : {};
  } finally {
    clearTimeout(timer);
  }
}

export const SecretsHandlers = HttpApiBuilder.group(GitApi, "secrets", (handlers) =>
  handlers
    .handle(
      "access",
      repoOp(async (cx) => ({ access: await secretAccessOf(cx) })),
    )
    .handle(
      "key",
      repoOp(async (cx) => {
        await requireRead(cx);
        const key = await cx.git.secretKey();
        record(cx, "key", [{ path: null, commitOid: null }]);
        return { key: base64(key) };
      }),
    )
    .handle(
      "clean",
      repoOp(async (cx, { payload }) => {
        await requireWrite(cx);
        const cleaned = await cx.git.cleanSecret({
          path: payload.path,
          content: bytesOf(payload.content),
          whole: payload.whole === true,
          createdBy: actorOf(cx.principal),
        });
        if (cleaned.stored.refused.length > 0) {
          throw unprocessable(
            cleaned.stored.refused.some((refusal) => refusal.reason === "purged")
              ? "That content was purged from this repository and cannot be stored again"
              : "The file could not be stored",
          );
        }
        return { mode: cleaned.mode, blob: base64(cleaned.blob) };
      }),
    )
    .handle(
      "upload",
      repoOp(async (cx, { payload }) => {
        await requireWrite(cx);
        const result = await cx.git.putSecrets({
          objects: payload.objects.map((object) => ({
            id: object.id,
            kind: object.kind,
            content: bytesOf(object.content),
            ...(object.pointer !== undefined ? { pointer: object.pointer } : {}),
          })),
          createdBy: actorOf(cx.principal),
        });
        return { stored: [...result.stored], refused: [...result.refused] };
      }),
    )
    .handle(
      "resolve",
      repoReadOp(async (cx, { payload }) => {
        await requireRead(cx);
        const files = await cx.git.revealSecrets({ commit: payload.commit, paths: payload.paths });
        const commitOid =
          files[0]?.commitOid ?? (await cx.git.resolveRef(payload.commit)).commitOid;
        const revealed = files.filter((file) => file.content !== null);
        if (revealed.length > 0) {
          record(
            cx,
            "resolve",
            revealed.map((file) => ({ path: file.path, commitOid: file.commitOid })),
          );
        }
        return {
          commitOid,
          files: files.map((file) => ({
            path: file.path,
            mode: file.mode,
            content: file.content === null ? null : base64(file.content),
            purged: file.purged.length > 0,
            missing: file.missing.length > 0,
          })),
        };
      }),
    )
    .handle(
      "smudge",
      repoReadOp(async (cx, { payload }) => {
        await requireRead(cx);
        const files = await cx.git.smudgeSecrets(
          payload.files.map((file) => ({ path: file.path, blob: bytesOf(file.blob) })),
        );
        const revealed = files.filter((file) => file.content !== null);
        if (revealed.length > 0) {
          record(
            cx,
            "resolve",
            revealed.map((file) => ({ path: file.path, commitOid: null })),
          );
        }
        return {
          files: files.map((file) => ({
            path: file.path,
            mode: file.mode,
            content: file.content === null ? null : base64(file.content),
            purged: file.purged.length > 0,
            missing: file.missing.length > 0,
          })),
        };
      }),
    )
    .handle(
      "diff",
      repoOp(async (cx, { query }) => {
        await requireRead(cx);
        const [before] = await cx.git.revealSecrets({ commit: query.base, paths: [query.path] });
        const [after] = await cx.git.revealSecrets({ commit: query.head, paths: [query.path] });
        if (!before || !after || (before.mode === null && after.mode === null)) {
          throw notFound("There is no secret file at that path");
        }
        const hunks = diffContents(
          before.content ?? new Uint8Array(),
          after.content ?? new Uint8Array(),
        );
        record(cx, "diff", [
          { path: after.path, commitOid: before.commitOid },
          { path: after.path, commitOid: after.commitOid },
        ]);
        return {
          path: after.path,
          baseOid: before.commitOid,
          headOid: after.commitOid,
          hunks: hunks === null ? [] : hunks.map(hunkShapeOf),
          truncated: hunks === null,
        };
      }),
    )
    .handle(
      "readers",
      repoOp(async (cx) => {
        const rows = await listSecretReaders(cx.repo.repository.id);
        const person = await peopleById(rows.flatMap((row) => [row.userId, row.addedByUserId]));
        const readers: SecretReader[] = [];
        for (const row of rows) {
          const user = person(row.userId);
          if (user)
            readers.push({ user, addedBy: person(row.addedByUserId), addedAt: iso(row.addedAt) });
        }
        return { readers, administrators: await administrators(cx) };
      }),
    )
    .handle(
      "addReader",
      repoOp(async (cx, { params }) => {
        const person = await userByUsername(params.username);
        if (!person) throw notFound(`There is nobody named ${params.username}`);
        const level = await repoAccess(
          { kind: "user", userId: person.id, via: "ssh-key", scopes: null, credentialId: null },
          toRepoForAccess(cx.repo),
        );
        if (!hasAccess(level, "read")) {
          throw unprocessable(`${params.username} cannot read this repository`);
        }
        if (!(await addSecretReader(cx.repo.repository.id, person.id, cx.userId))) {
          throw conflict("This repository has as many secret readers as it may have");
        }
        return ok;
      }),
    )
    .handle(
      "removeReader",
      repoOp(async (cx, { params }) => {
        const person = await userByUsername(params.username);
        if (!person || !(await removeSecretReader(cx.repo.repository.id, person.id))) {
          throw notFound("No such secret reader");
        }
        return ok;
      }),
    )
    .handle(
      "ciLends",
      repoOp(async (cx) => {
        const rows = await listSecretCiLends(cx.repo.repository.id);
        const person = await peopleById(rows.map((row) => row.addedByUserId));
        return {
          lends: rows.map((row) => ({
            id: row.id,
            pattern: row.pattern,
            addedBy: person(row.addedByUserId),
            addedAt: iso(row.addedAt),
          })),
          limit: MAX_SECRET_CI_LENDS,
        };
      }),
    )
    .handle(
      "addCiLend",
      repoOp(async (cx, { payload }) => {
        const pattern = payload.pattern.trim();
        const problem = secretCiLendPatternProblem(pattern);
        if (problem) throw unprocessable(problem);
        const result = await addSecretCiLend(cx.repo.repository.id, pattern, cx.userId);
        if ("refused" in result) {
          throw conflict(
            result.refused === "exists"
              ? `Secret files are already lent to CI on ${pattern}`
              : "This repository lends secret files to CI on as many branch patterns as it may",
          );
        }
        const person = await peopleById([result.added.addedByUserId]);
        return {
          id: result.added.id,
          pattern: result.added.pattern,
          addedBy: person(result.added.addedByUserId),
          addedAt: iso(result.added.addedAt),
        };
      }),
    )
    .handle(
      "removeCiLend",
      repoOp(async (cx, { params }) => {
        if (!(await removeSecretCiLend(cx.repo.repository.id, params.id))) {
          throw notFound("No such branch pattern");
        }
        return ok;
      }),
    )
    .handle(
      "purge",
      repoOp(async (cx, { payload }) => {
        const result = await cx.git.purgeSecrets({ commit: payload.commit, path: payload.path });
        if (result.mode === null) throw notFound("There is no secret file at that path");
        const commitOid = (await cx.git.resolveRef(payload.commit)).commitOid;
        record(cx, "purge", [{ path: payload.path, commitOid }]);
        return { purged: result.purged.length };
      }),
    ),
);
