// The `iwsecret` Git filter, diff textconv, merge driver and pre-push
// upload behind `infrawrench git secret` (client-core `git-secret-files.ts`
// has the formats, the forge's `/secrets/*` routes the other end).
//
// - **Smudge** asks the forge for the plaintext of what a checkout holds,
//   in batches (Git's `delay` capability lets a whole checkout be one or a
//   few requests). Anyone who cannot read, an offline machine and a purged
//   version keep the pointer or skeleton, with one line on stderr for the
//   whole command and never a failure.
// - **Clean** passes a pointer or skeleton through. A reader holding the
//   repository's key cleans locally and queues the objects for the pre-push
//   hook; anyone else asks the forge to clean (which needs the network at
//   `git add`) and keeps its answer, so cleaning the same bytes again is
//   offline and gives the same blob.
//
// Nothing here prints a value. Plaintext goes to Git (stdout, the working
// tree) and to the forge over HTTPS, and is kept on disk only as queued
// uploads under `.git/infrawrench/secrets/` (mode 0600).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ForgeClient, ForgeError, type SecretAccess, type SmudgedFile } from "./client";
import {
  FLUSH,
  PKT_FLUSH,
  type PktSource,
  pktContent,
  pktReader,
  pktText,
  readContent,
  readKeyValues,
} from "./pkt-line";
import { LocalSecrets, blobId, forgeCredential, forgeRepo, gitDir, runGit } from "./repo";

type Formats = typeof import("@infrawrench/client-core/git-secret-files");
const formats = (): Promise<Formats> => import("@infrawrench/client-core/git-secret-files");

/** Bytes of one file the filter takes: the formats' 1 MiB, with room for a skeleton. */
const MAX_FILE = 8 * 1024 * 1024;
/** Files one smudge request carries. */
const BATCH = 100;

export const SECRET_CONFLICT =
  "a secret file conflicts; someone who can read it has to resolve it locally";

/** Everything one command knows about the repository and the forge, worked out once. */
export class SecretSession {
  private client: Promise<ForgeClient | null> | null = null;
  private accessAnswer: Promise<SecretAccess | null> | null = null;
  private store: LocalSecrets | null = null;
  /** Why files were left as pointers, for the one stderr line. */
  readonly leftAsIs = new Map<string, number>();

  constructor(
    readonly cwd: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async local(): Promise<LocalSecrets | null> {
    if (this.store) return this.store;
    const dir = await gitDir(this.cwd);
    return (this.store = dir ? new LocalSecrets(dir) : null);
  }

  forge(): Promise<ForgeClient | null> {
    this.client ??= (async () => {
      const repo = await forgeRepo(this.cwd);
      if (!repo) return null;
      return new ForgeClient(repo, await forgeCredential(this.cwd, repo), this.fetchImpl);
    })();
    return this.client;
  }

  access(): Promise<SecretAccess | null> {
    this.accessAnswer ??= (async () => {
      const client = await this.forge();
      if (!client) return null;
      try {
        return await client.access();
      } catch {
        return null;
      }
    })();
    return this.accessAnswer;
  }

  /** The key, from the local store or (for a reader) fetched once and kept. */
  async key(): Promise<Awaited<ReturnType<Formats["importSecretKey"]>> | null> {
    const local = await this.local();
    const kept = local?.readKey() ?? null;
    const f = await formats();
    if (kept) return f.importSecretKey(kept);
    if ((await this.access()) !== "read") return null;
    try {
      const raw = await (await this.forge())!.key();
      local?.writeKey(raw);
      return f.importSecretKey(raw);
    } catch {
      return null;
    }
  }

  note(reason: string): void {
    this.leftAsIs.set(reason, (this.leftAsIs.get(reason) ?? 0) + 1);
  }

  /** The one line a command prints about files it left as pointers. */
  summary(): string | null {
    if (this.leftAsIs.size === 0) return null;
    let total = 0;
    for (const count of this.leftAsIs.values()) total += count;
    const reasons = [...this.leftAsIs.keys()].join("; ");
    return `infrawrench: left ${total} secret file${total === 1 ? "" : "s"} as ${total === 1 ? "a pointer" : "pointers"} (${reasons})`;
  }

  /** Whether `.gitattributes` says `iwsecret=whole` for a path. */
  async whole(path: string): Promise<boolean> {
    const run = await runGit(["check-attr", "iwsecret", "--", path], { cwd: this.cwd });
    return /: iwsecret: whole\s*$/m.test(run.stdout.toString("utf8"));
  }

  // Clean

  async clean(path: string, content: Uint8Array): Promise<Uint8Array> {
    const f = await formats();
    if (f.parseSecretPointer(content) !== null) return content;
    const whole = await this.whole(path);
    if (!whole && f.inspectSecretBlob(path, content) !== null) return content;
    const local = await this.local();
    const key = await this.key();
    if (key) {
      const cleaned = await f.cleanSecretFile(key, path, content, { whole });
      const blob = blobId(cleaned.blob);
      for (const object of cleaned.objects) {
        local?.queue({
          id: object.id,
          kind: object.kind,
          content: Buffer.from(object.content).toString("base64"),
          ...(object.pointer !== undefined ? { pointer: object.pointer } : {}),
          blobs: [blob],
        });
      }
      return cleaned.blob;
    }
    const kept = local?.cleaned(path, content);
    if (kept) return kept;
    const client = await this.forge();
    if (!client)
      throw new Error(`${path}: this checkout's remote is not a repository on git.infrawrench.com`);
    const blob = await client.clean(path, content, whole);
    local?.rememberCleaned(path, content, blob);
    return blob;
  }

  // Smudge

  /** The working-tree contents for each committed blob; whatever cannot be read stays as it is. */
  async smudge(files: ReadonlyArray<{ path: string; blob: Uint8Array }>): Promise<Uint8Array[]> {
    const f = await formats();
    const out = files.map((file) => file.blob);
    const asked: number[] = [];
    files.forEach((file, index) => {
      if (f.inspectSecretBlob(file.path, file.blob) !== null) asked.push(index);
    });
    if (asked.length === 0) return out;
    const client = await this.forge();
    if (!client) {
      for (const _ of asked) this.note("the remote is not on git.infrawrench.com");
      return out;
    }
    const access = await this.access();
    if (access !== "read") {
      const reason =
        access === null
          ? `could not reach ${client.repo.host}, or no credential for it (set INFRAWRENCH_GIT_TOKEN)`
          : "you cannot read them";
      for (const _ of asked) this.note(reason);
      return out;
    }
    for (let at = 0; at < asked.length; at += BATCH) {
      const piece = asked.slice(at, at + BATCH);
      let answers: SmudgedFile[];
      try {
        answers = await client.smudge(piece.map((index) => files[index]!));
      } catch (error) {
        const reason =
          error instanceof ForgeError && error.status === 403
            ? "you cannot read them"
            : `could not reach ${client.repo.host}`;
        for (const _ of piece) this.note(reason);
        continue;
      }
      piece.forEach((index, n) => {
        const answer = answers[n];
        if (answer?.content) out[index] = answer.content;
        if (!answer?.content || answer.missing || answer.purged) {
          this.note(answer?.purged ? "purged" : answer?.missing ? "not uploaded" : "not readable");
        }
      });
    }
    return out;
  }
}

/**
 * Git's long-running filter protocol on stdin and stdout (`gitattributes(5)`,
 * "Long Running Filter Process"): the handshake, then `clean` and `smudge`
 * commands until stdin closes, with `delay` for smudges so they go to the
 * forge together.
 */
export async function runFilterProcess(
  session: SecretSession,
  input: AsyncIterable<Uint8Array>,
  write: (bytes: Uint8Array) => void,
): Promise<void> {
  const source = pktReader(input);
  const send = (...packets: Uint8Array[]): void => {
    for (const packet of packets) write(packet);
  };

  // Handshake: git-filter-client and its versions, then the capabilities.
  const welcome = await readLines(source);
  if (welcome[0] !== "git-filter-client" || !welcome.includes("version=2")) {
    throw new Error("not a Git long-running filter client");
  }
  send(pktText("git-filter-server"), pktText("version=2"), PKT_FLUSH);
  const offered = new Set(await readLines(source));
  const ours = ["capability=clean", "capability=smudge", "capability=delay"].filter((c) =>
    offered.has(c),
  );
  send(...ours.map(pktText), PKT_FLUSH);

  const delayed = new Map<string, Uint8Array>();
  const ready = new Map<string, Uint8Array>();

  for (;;) {
    const header = await readKeyValues(source);
    if (header === undefined) break;
    const command = header.get("command");
    if (command === "list_available_blobs") {
      if (delayed.size > 0) {
        const paths = [...delayed.keys()];
        const results = await session.smudge(
          paths.map((path) => ({ path, blob: delayed.get(path)! })),
        );
        paths.forEach((path, index) => ready.set(path, results[index]!));
        delayed.clear();
      }
      send(
        ...[...ready.keys()].map((path) => pktText(`pathname=${path}`)),
        PKT_FLUSH,
        pktText("status=success"),
        PKT_FLUSH,
      );
      continue;
    }
    const path = header.get("pathname") ?? "";
    let content: Uint8Array;
    try {
      content = await readContent(source, MAX_FILE);
    } catch {
      send(pktText("status=error"), PKT_FLUSH);
      continue;
    }
    try {
      let result: Uint8Array;
      if (command === "clean") result = await session.clean(path, content);
      else if (command === "smudge") {
        const done = ready.get(path);
        if (done !== undefined) {
          ready.delete(path);
          result = done;
        } else if (header.get("can-delay") === "1" && ours.includes("capability=delay")) {
          delayed.set(path, content);
          send(pktText("status=delayed"), PKT_FLUSH);
          continue;
        } else result = (await session.smudge([{ path, blob: content }]))[0]!;
      } else {
        send(pktText("status=error"), PKT_FLUSH);
        continue;
      }
      send(pktText("status=success"), PKT_FLUSH, ...pktContent(result), PKT_FLUSH);
    } catch (error) {
      // Say why on stderr, by path; never a value.
      process.stderr.write(
        `infrawrench: ${path}: ${error instanceof Error ? error.message : "could not clean"}\n`,
      );
      send(pktText("status=error"), PKT_FLUSH);
    }
  }
  const summary = session.summary();
  if (summary) process.stderr.write(`${summary}\n`);
}

async function readLines(source: PktSource): Promise<string[]> {
  const out: string[] = [];
  for (;;) {
    const packet = await source.read();
    if (packet === undefined || packet === FLUSH) return out;
    out.push(new TextDecoder().decode(packet).replace(/\n$/, ""));
  }
}

/** `diff.iwsecret.textconv`: the file as a reader sees it, else as it is. */
export async function textconv(session: SecretSession, file: string): Promise<Uint8Array> {
  const f = await formats();
  const blob = new Uint8Array(readFileSync(file));
  // Git gives a temporary file's name: the format is told by the content.
  for (const path of ["secret", "secret.json", "secret.yaml"]) {
    if (f.inspectSecretBlob(path, blob) !== null) {
      return (await session.smudge([{ path, blob }]))[0]!;
    }
  }
  return blob;
}

/**
 * `merge.iwsecret.driver`, `%O %A %B %P`: the result goes to `%A`, exit 0
 * when clean. Skeletons merge as text when that keeps them skeletons; a
 * reader then merges the plaintexts and cleans the result again (a conflict
 * leaves the markers in plaintext for them to resolve); anyone else is told
 * a reader has to.
 */
export async function mergeDriver(
  session: SecretSession,
  base: string,
  ours: string,
  theirs: string,
  path: string,
): Promise<{ code: number; message: string | null }> {
  const f = await formats();
  const read = (file: string): Uint8Array => new Uint8Array(readFileSync(file));
  const blobs = [read(base), read(ours), read(theirs)] as const;
  const inspected = blobs.map((blob) => f.inspectSecretBlob(path, blob));
  const mergeFile = async (
    o: Uint8Array,
    a: Uint8Array,
    b: Uint8Array,
  ): Promise<{ conflicts: number; data: Uint8Array }> => {
    const dir = mkdtempSync(join(tmpdir(), "iwsecret-merge-"));
    try {
      const [fo, fa, fb] = ["base", "ours", "theirs"].map((name) => join(dir, name)) as [
        string,
        string,
        string,
      ];
      writeFileSync(fo, o, { mode: 0o600 });
      writeFileSync(fa, a, { mode: 0o600 });
      writeFileSync(fb, b, { mode: 0o600 });
      const run = await runGit(
        ["merge-file", "-p", "-L", "ours", "-L", "base", "-L", "theirs", fa, fo, fb],
        { cwd: session.cwd },
      );
      if (run.code < 0) throw new Error("git merge-file failed");
      return { conflicts: run.code, data: new Uint8Array(run.stdout) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  if (inspected.every((each) => each?.mode === "structured")) {
    const merged = await mergeFile(blobs[0], blobs[1], blobs[2]);
    if (merged.conflicts === 0 && f.inspectSecretBlob(path, merged.data)?.mode === "structured") {
      writeFileSync(ours, merged.data);
      return { code: 0, message: null };
    }
  }
  const plain = await session.smudge(blobs.map((blob) => ({ path, blob })));
  const unread = plain.some(
    (content, index) => inspected[index] !== null && f.inspectSecretBlob(path, content) !== null,
  );
  if (unread) return { code: 1, message: `${path}: ${SECRET_CONFLICT}` };
  const merged = await mergeFile(plain[0]!, plain[1]!, plain[2]!);
  if (merged.conflicts !== 0) {
    // A reader resolves it: the markers, in plaintext, in their working tree only.
    writeFileSync(ours, merged.data);
    return { code: 1, message: null };
  }
  writeFileSync(ours, await session.clean(path, merged.data));
  return { code: 0, message: null };
}

/**
 * The pre-push hook: uploads the queued objects the pushed commits name.
 * `lines` are the hook's stdin (`<local ref> <local oid> <remote ref> <remote oid>`).
 */
export async function prePush(
  session: SecretSession,
  remote: string,
  lines: readonly string[],
): Promise<{ code: number; message: string | null }> {
  const local = await session.local();
  const queued = local?.queued() ?? [];
  if (queued.length === 0) return { code: 0, message: null };
  const tips: string[] = [];
  const not: string[] = [];
  for (const line of lines) {
    const [, localOid, , remoteOid] = line.trim().split(/\s+/);
    if (!localOid || /^0+$/.test(localOid)) continue;
    tips.push(localOid);
    if (remoteOid && !/^0+$/.test(remoteOid)) not.push(`^${remoteOid}`);
  }
  if (tips.length === 0) return { code: 0, message: null };
  const run = await runGit(
    ["rev-list", "--objects", ...tips, ...not, "--not", `--remotes=${remote}`],
    { cwd: session.cwd },
  );
  if (run.code !== 0) return { code: 0, message: null };
  const pushed = new Set(
    run.stdout
      .toString("utf8")
      .split("\n")
      .map((row) => row.split(" ")[0]!)
      .filter(Boolean),
  );
  const due = queued.filter((object) => object.blobs.some((blob) => pushed.has(blob)));
  if (due.length === 0) return { code: 0, message: null };
  const client = await session.forge();
  if (!client)
    return {
      code: 1,
      message: "infrawrench: this remote is not a repository on git.infrawrench.com",
    };
  try {
    for (let at = 0; at < due.length; at += 1000) {
      const piece = due.slice(at, at + 1000);
      const result = await client.upload(piece.map(({ blobs: _blobs, ...object }) => object));
      for (const id of result.stored) local?.dequeue(id);
      if (result.refused.length > 0) {
        const purged = result.refused.some((refusal) => refusal.reason === "purged");
        return {
          code: 1,
          message: purged
            ? "infrawrench: a secret file's contents were purged from this repository and cannot be pushed again"
            : "infrawrench: the forge refused a secret file's contents; run `infrawrench git secret install` again to fetch the repository's key",
        };
      }
    }
  } catch (error) {
    return {
      code: 1,
      message: `infrawrench: could not upload secret files: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  }
  return { code: 0, message: null };
}
