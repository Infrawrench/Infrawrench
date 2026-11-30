/**
 * What the reader's answers say about secret files: `secret` on a tree's
 * entries, a blob and a diff's files (contract `SecretFileInfo`). Nothing
 * here reads plaintext; a committed blob is a pointer or a skeleton.
 *
 * A file is a secret file when its path is marked (`filter=iwsecret` in the
 * commit's `.gitattributes`) and its blob is a pointer or a skeleton, or,
 * wherever it is, when its blob is a pointer: what protects a file is its
 * content. A pointer is exactly 89 bytes, so an unmarked file is read only
 * when its size says it can be one. `readable` is false here: who is asking
 * is the API's business, which fills it in (`api/secret-marks.ts`).
 *
 * A whole-file secret's diff has no hunks: a pointer's change says nothing
 * but that the file changed. A skeleton's diff is shown, keys and tokens.
 */
import type { DiffFileSummary, SecretFileInfo, TreeEntry } from "@infrawrench/git-contract";
import type { ObjectId } from "@infrawrench/git-core";
import { SecretPaths } from "../do/secret-paths";
import { secretFormats } from "../do/secrets";
import type { Session } from "./session";

const POINTER_BYTES = 89;
/** Marked files read to tell their mode, in one answer. */
const MAX_READS = 300;
const FILE_MODES = new Set(["100644", "100755"]);

export class SecretMarks {
  private readonly paths: SecretPaths;
  private reads = 0;

  constructor(private readonly session: Session) {
    this.paths = new SecretPaths(session.cache);
  }

  /** What a blob at a path of a commit (by its root tree) is, as a secret file. */
  async of(
    root: ObjectId | null,
    path: string,
    entry: { readonly oid: ObjectId; readonly mode: string } | null,
    size?: number | null,
  ): Promise<SecretFileInfo | null> {
    if (root === null || entry === null || !FILE_MODES.has(entry.mode)) return null;
    const marked = await this.paths.isMarked(root, path);
    const bytes = size ?? (await this.session.objects.size(entry.oid));
    if (!marked && bytes !== POINTER_BYTES) return null;
    if (++this.reads > MAX_READS) return null;
    const formats = await secretFormats();
    const inspected = formats.inspectSecretBlob(path, await this.session.cache.blob(entry.oid));
    if (inspected === null) return null;
    const states = this.session.cx.repo.secrets.states(inspected.ids);
    return {
      mode: inspected.mode,
      readable: false,
      purged: [...states.values()].some((state) => state === "purged"),
    };
  }

  /**
   * `of` for a marked path only. A walk of a whole tree asks this instead:
   * `of` reads an unmarked file's size to see whether it can be a pointer,
   * which is one storage read per file, about thirteen thousand for this
   * monorepo, and that kept every caller of `secretFiles` waiting for minutes.
   */
  async ofMarked(
    root: ObjectId,
    path: string,
    entry: { readonly oid: ObjectId; readonly mode: string },
  ): Promise<SecretFileInfo | null> {
    if (!(await this.paths.isMarked(root, path))) return null;
    return this.of(root, path, entry);
  }

  async entries(root: ObjectId, entries: readonly TreeEntry[]): Promise<TreeEntry[]> {
    const out: TreeEntry[] = [];
    for (const entry of entries) {
      const secret = await this.of(root, entry.path, entry, entry.size);
      out.push(secret ? { ...entry, secret } : entry);
    }
    return out;
  }

  /** A diff's files, with whole-file secrets' hunks taken out. */
  async files<T extends DiffFileSummary & { readonly hunks?: readonly unknown[] }>(
    oldRoot: ObjectId | null,
    newRoot: ObjectId,
    files: readonly T[],
  ): Promise<T[]> {
    const out: T[] = [];
    for (const file of files) {
      const after =
        file.newOid && file.newMode
          ? await this.of(newRoot, file.path, { oid: file.newOid, mode: file.newMode })
          : null;
      const before =
        after === null && file.oldOid && file.oldMode
          ? await this.of(oldRoot, file.oldPath ?? file.path, {
              oid: file.oldOid,
              mode: file.oldMode,
            })
          : null;
      // A whole file on either side hides the hunks: one side is a pointer.
      const beforeAlso =
        after !== null && file.oldOid && file.oldMode
          ? await this.of(oldRoot, file.oldPath ?? file.path, {
              oid: file.oldOid,
              mode: file.oldMode,
            })
          : null;
      const secret = after ?? before;
      if (secret === null) {
        out.push(file);
        continue;
      }
      const whole = secret.mode === "file" || beforeAlso?.mode === "file";
      out.push({
        ...file,
        secret,
        ...(whole && file.hunks !== undefined ? { hunks: [], additions: 0, deletions: 0 } : {}),
        ...(whole && file.hunks === undefined ? { additions: 0, deletions: 0 } : {}),
      });
    }
    return out;
  }
}

export const treeOfCommit = async (
  session: Session,
  commit: ObjectId | null,
): Promise<ObjectId | null> => (commit === null ? null : (await session.cache.node(commit)).tree);
