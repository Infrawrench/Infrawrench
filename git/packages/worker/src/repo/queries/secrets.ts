/**
 * The reader's secret file methods: the store (`../do/secrets.ts`) and the
 * files at a commit that name what it holds. Access is not decided here: the
 * API's secret routes call these after `secretAccess`, and nothing else
 * calls the ones that answer plaintext (`revealSecrets`, `getSecrets`,
 * `secretKey`).
 */
import type {
  CleanedSecretFile,
  SecretMode,
  SecretObject,
} from "@infrawrench/client-core/git-secret-files";
import { splitPath } from "@infrawrench/git-ops";
import type { RefInput } from "../reader";
import {
  type SecretLookup,
  type SecretState,
  type StoredSecrets,
  secretFormats,
} from "../do/secrets";
import { SecretMarks } from "./secret-marks";
import { type ReaderContext, type Session, cleanPath, openSession, resolve } from "./session";

/** Paths one call may ask about. */
export const SECRET_PATHS_PER_CALL = 100;

export interface SecretFileVersion {
  readonly path: string;
  readonly commitOid: string;
  /** The blob at the path, or null when the commit has no file there. */
  readonly blobOid: string | null;
  /** Null when the blob is not a pointer or a skeleton (or there is none). */
  readonly mode: SecretMode | null;
  readonly ids: readonly string[];
  /** Ids an administrator purged. */
  readonly purged: readonly string[];
  /** Ids this repository does not hold. */
  readonly missing: readonly string[];
}

export interface RevealedSecretFile extends SecretFileVersion {
  /** The file as a reader's checkout has it; null when it is not a secret file or nothing of it is held. */
  readonly content: Uint8Array | null;
}

async function blobAt(
  session: Session,
  commitOid: string,
  path: string,
): Promise<{ oid: string; data: Uint8Array } | null> {
  const tree = (await session.cache.node(commitOid)).tree;
  const entry = await session.cache.entryAt(tree, splitPath(path));
  if (entry === null || (entry.mode !== "100644" && entry.mode !== "100755")) return null;
  return { oid: entry.oid, data: await session.cache.blob(entry.oid) };
}

async function versionsOf(
  cx: ReaderContext,
  input: { readonly commit: RefInput; readonly paths: readonly string[] },
  reveal: boolean,
): Promise<RevealedSecretFile[]> {
  if (input.paths.length > SECRET_PATHS_PER_CALL) {
    throw new Error(`at most ${SECRET_PATHS_PER_CALL} paths a call`);
  }
  const { inspectSecretBlob, smudgeSecretFile } = await secretFormats();
  const session = await openSession(cx);
  const commitOid = (await resolve(session, input.commit)).commitOid;
  const store = cx.repo.secrets;
  const out: RevealedSecretFile[] = [];
  for (const raw of input.paths) {
    const path = cleanPath(raw);
    const blob = path === "" ? null : await blobAt(session, commitOid, path);
    const inspected = blob ? inspectSecretBlob(path, blob.data) : null;
    if (blob === null || inspected === null) {
      out.push({
        path,
        commitOid,
        blobOid: blob?.oid ?? null,
        mode: null,
        ids: [],
        purged: [],
        missing: [],
        content: null,
      });
      continue;
    }
    const ids = [...new Set(inspected.ids)];
    const lookups: SecretLookup[] = reveal
      ? await store.get(ids)
      : [...store.states(ids)].map(([id, state]) =>
          state === "stored"
            ? { id, state, kind: "value", content: new Uint8Array() }
            : { id, state },
        );
    const held = new Map<string, Uint8Array>();
    const purged: string[] = [];
    const missing: string[] = [];
    for (const lookup of lookups) {
      if (lookup.state === "stored") held.set(lookup.id, lookup.content);
      else if (lookup.state === "purged") purged.push(lookup.id);
      else missing.push(lookup.id);
    }
    let content: Uint8Array | null = null;
    if (reveal && (held.size > 0 || ids.length === 0)) {
      content = smudgeSecretFile(path, blob.data, (id) => held.get(id)).content;
      if (inspected.mode === "file" && held.size === 0) content = null;
    }
    out.push({
      path,
      commitOid,
      blobOid: blob.oid,
      mode: inspected.mode,
      ids,
      purged,
      missing,
      content,
    });
  }
  return out;
}

/** What the files at these paths of a commit are, and whether the store holds what they name. No plaintext. */
export const secretVersions = (
  cx: ReaderContext,
  input: { readonly commit: RefInput; readonly paths: readonly string[] },
): Promise<readonly SecretFileVersion[]> =>
  versionsOf(cx, input, false).then((files) => files.map(({ content: _content, ...rest }) => rest));

/** The plaintext of the secret files at these paths of a commit, as a reader's checkout has them. */
export const revealSecrets = (
  cx: ReaderContext,
  input: { readonly commit: RefInput; readonly paths: readonly string[] },
): Promise<readonly RevealedSecretFile[]> => versionsOf(cx, input, true);

/** The plaintext for committed blobs a checkout holds, by the ids they name. */
export async function smudgeSecrets(
  cx: ReaderContext,
  files: ReadonlyArray<{ readonly path: string; readonly blob: Uint8Array }>,
): Promise<readonly RevealedSecretFile[]> {
  if (files.length > SECRET_PATHS_PER_CALL)
    throw new Error(`at most ${SECRET_PATHS_PER_CALL} files a call`);
  const { inspectSecretBlob, smudgeSecretFile } = await secretFormats();
  const out: RevealedSecretFile[] = [];
  for (const file of files) {
    const path = cleanPath(file.path);
    const inspected = inspectSecretBlob(path, file.blob);
    if (inspected === null) {
      out.push({
        path,
        commitOid: "",
        blobOid: null,
        mode: null,
        ids: [],
        purged: [],
        missing: [],
        content: null,
      });
      continue;
    }
    const ids = [...new Set(inspected.ids)];
    const held = new Map<string, Uint8Array>();
    const purged: string[] = [];
    const missing: string[] = [];
    for (const lookup of await cx.repo.secrets.get(ids)) {
      if (lookup.state === "stored") held.set(lookup.id, lookup.content);
      else if (lookup.state === "purged") purged.push(lookup.id);
      else missing.push(lookup.id);
    }
    const nothing = held.size === 0 && ids.length > 0;
    out.push({
      path,
      commitOid: "",
      blobOid: null,
      mode: inspected.mode,
      ids,
      purged,
      missing,
      content: nothing ? null : smudgeSecretFile(path, file.blob, (id) => held.get(id)).content,
    });
  }
  return out;
}

/** Most directories and files `secretFiles` looks at. */
const SECRET_FILES_LIMITS = {
  maxDirectories: 20_000,
  maxFiles: 200_000,
  maxListed: 1_000,
} as const;

/** Trees `secretFiles` reads at once. */
const SECRET_FILES_WALK_AT_ONCE = 16;

export interface BranchSecretFile {
  readonly path: string;
  readonly mode: SecretMode;
  readonly purged: boolean;
}

export interface SecretFilesAnswer {
  readonly files: readonly BranchSecretFile[];
  readonly truncated: boolean;
}

/**
 * The secret files at a ref: what an agent working on the branch is told,
 * whose values traces and findings are masked with, and what CI and
 * Terraform runs may be lent. A tree with no `.gitattributes` that mentions
 * `iwsecret` has none and is answered after one walk of its directories; the
 * answer is kept by tree, in memory and in `reader_cache`, so a Durable
 * Object that has just woken (after every deploy) does not walk a tree again
 * that it listed before. A purge forgets every kept answer (`purgeSecrets`).
 *
 * Only marked paths are listed (`SecretMarks.ofMarked`). A pointer at a path
 * nothing marks is still a secret file wherever a single file is served
 * (trees, blobs, diffs), but finding one here would take a storage read per
 * file in the tree.
 */
export async function secretFiles(
  cx: ReaderContext,
  input: { readonly ref: RefInput },
): Promise<SecretFilesAnswer> {
  const session = await openSession(cx);
  const commitOid = (await resolve(session, input.ref)).commitOid;
  const root = (await session.cache.node(commitOid)).tree;
  return cx.state.remember(`secret-files:${root}`, async () => {
    const sql = cx.repo.database;
    const kept = cx.state.secretFiles(sql, root) as SecretFilesAnswer | undefined;
    if (kept !== undefined) return kept;
    const generation = cx.state.secretFilesGeneration;
    const answer = await walkSecretFiles(session, root);
    // Not written down when a purge came while it walked: it may be out of date.
    if (cx.state.secretFilesGeneration === generation) {
      cx.state.saveSecretFiles(sql, root, answer, cx.now());
    }
    return answer;
  });
}

/** The walk {@link secretFiles} keeps the answer of. */
async function walkSecretFiles(session: Session, root: string): Promise<SecretFilesAnswer> {
  const files: Array<{ path: string; oid: string; mode: string }> = [];
  const attributes: string[] = [];
  const pending: Array<{ oid: string; prefix: string }> = [{ oid: root, prefix: "" }];
  let directories = 0;
  let truncated = false;
  // A tree a push did not just warm is a read from the bucket, and this
  // walks every directory: one at a time, a monorepo's took minutes after
  // its Durable Object woke, and starting work waited on it. A few at once.
  while (pending.length > 0) {
    const room = Math.min(
      SECRET_FILES_LIMITS.maxDirectories - directories,
      SECRET_FILES_WALK_AT_ONCE,
    );
    if (room <= 0 || files.length >= SECRET_FILES_LIMITS.maxFiles) {
      truncated = true;
      break;
    }
    const batch = pending.splice(-room);
    directories += batch.length;
    const listed = await Promise.all(batch.map((dir) => session.cache.tree(dir.oid)));
    batch.forEach((dir, index) => {
      for (const entry of listed[index]!) {
        const path = dir.prefix + entry.name;
        if (entry.mode === "040000") pending.push({ oid: entry.oid, prefix: `${path}/` });
        else if (entry.mode === "100644" || entry.mode === "100755") {
          files.push({ path, oid: entry.oid, mode: entry.mode });
          if (entry.name === ".gitattributes") attributes.push(entry.oid);
        }
      }
    });
  }
  let marked = false;
  for (const oid of attributes) {
    if (new TextDecoder().decode(await session.cache.blob(oid)).includes("iwsecret")) {
      marked = true;
      break;
    }
  }
  if (!marked) return { files: [], truncated };
  const marks = new SecretMarks(session);
  const out: BranchSecretFile[] = [];
  for (const file of files.sort((a, b) => (a.path < b.path ? -1 : 1))) {
    if (out.length >= SECRET_FILES_LIMITS.maxListed) {
      truncated = true;
      break;
    }
    const secret = await marks.ofMarked(root, file.path, file);
    if (secret) out.push({ path: file.path, mode: secret.mode, purged: secret.purged });
  }
  return { files: out, truncated };
}

export async function secretKey(cx: ReaderContext): Promise<Uint8Array> {
  return cx.repo.secrets.rawKey();
}

export async function putSecrets(
  cx: ReaderContext,
  input: { readonly objects: readonly SecretObject[]; readonly createdBy: string | null },
): Promise<StoredSecrets> {
  return cx.repo.secrets.put(input.objects, input.createdBy);
}

export async function getSecrets(
  cx: ReaderContext,
  ids: readonly string[],
): Promise<readonly SecretLookup[]> {
  return cx.repo.secrets.get(ids);
}

export async function hasSecrets(
  cx: ReaderContext,
  ids: readonly string[],
): Promise<Readonly<Record<string, SecretState>>> {
  return Object.fromEntries(cx.repo.secrets.states(ids));
}

/**
 * Cleans a file for someone who may write it but perhaps not read it: the
 * blob to commit, with what it names stored. Values that are already
 * tokens are kept, so a skeleton they hold can be added to.
 */
export async function cleanSecret(
  cx: ReaderContext,
  input: {
    readonly path: string;
    readonly content: Uint8Array;
    readonly whole: boolean;
    readonly createdBy: string | null;
  },
): Promise<{
  readonly mode: SecretMode;
  readonly blob: Uint8Array;
  readonly stored: StoredSecrets;
}> {
  const store = cx.repo.secrets;
  const { cleanSecretFile } = await secretFormats();
  const cleaned: CleanedSecretFile = await cleanSecretFile(
    await store.key(),
    cleanPath(input.path),
    input.content,
    { whole: input.whole },
  );
  const stored = await store.put(cleaned.objects, input.createdBy);
  return { mode: cleaned.mode, blob: cleaned.blob, stored };
}

/** Purges everything the secret file at a path of a commit names. Answers the ids purged. */
export async function purgeSecrets(
  cx: ReaderContext,
  input: { readonly commit: RefInput; readonly path: string },
): Promise<{ readonly purged: readonly string[]; readonly mode: SecretMode | null }> {
  const [version] = await versionsOf(cx, { commit: input.commit, paths: [input.path] }, false);
  if (!version || version.mode === null) return { purged: [], mode: null };
  const purged = await cx.repo.secrets.purge(version.ids);
  // Listings say which files are purged: every kept one may now be wrong.
  cx.state.forgetSecretFiles(cx.repo.database);
  return { purged, mode: version.mode };
}
