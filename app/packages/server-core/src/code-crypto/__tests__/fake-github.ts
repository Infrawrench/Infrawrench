/**
 * A GitHub that is a map of files in memory, for the cryptography pass's
 * tests. Nothing here opens a socket; every call is counted so a test can
 * say what a scan cost.
 */
import { gitBlobSha, type CodeCryptoArchiveFile, type CodeCryptoGithub } from "../github";
import type { CodeCryptoBlobCache } from "../scan";

export interface FakeRepo {
  defaultBranch: string;
  /** Path to content at the branch's head. */
  files: Map<string, string | Uint8Array>;
  /** Changes with the content, like a commit id. */
  headSha: string;
  /** Sizes the tree states, where a test wants one that is not the content's. */
  statedSizes?: Map<string, number>;
  truncated?: boolean;
}

const encoder = new TextEncoder();
const bytesOf = (content: string | Uint8Array): Uint8Array =>
  typeof content === "string" ? encoder.encode(content) : content;

export class FakeGithub implements CodeCryptoGithub {
  readonly repos = new Map<string, FakeRepo>();
  calls = { defaultBranch: 0, branchSha: 0, tree: 0, blob: 0, archive: 0 };
  /** Paths the archive leaves out, as `export-ignore` does. */
  archiveOmits = new Set<string>();
  /** Paths whose archive bytes differ from the blob, as `export-subst` does. */
  archiveRewrites = new Map<string, string>();
  /** Throw this from every call, to stand in for a refusal. */
  failWith: Error | null = null;

  setRepo(name: string, files: Record<string, string | Uint8Array>, headSha: string): FakeRepo {
    const repo: FakeRepo = {
      defaultBranch: "main",
      files: new Map(Object.entries(files)),
      headSha,
    };
    this.repos.set(name, repo);
    return repo;
  }

  private repo(name: string): FakeRepo {
    if (this.failWith) throw this.failWith;
    const repo = this.repos.get(name);
    if (!repo) throw new Error(`no such repository: ${name}`);
    return repo;
  }

  async getDefaultBranch(_installationId: number, repo: string): Promise<string> {
    this.calls.defaultBranch++;
    return this.repo(repo).defaultBranch;
  }

  async getBranchSha(_installationId: number, repo: string): Promise<string> {
    this.calls.branchSha++;
    return this.repo(repo).headSha;
  }

  async listTree(_installationId: number, repo: string) {
    this.calls.tree++;
    const r = this.repo(repo);
    return {
      entries: [...r.files.entries()].map(([path, content]) => ({
        path,
        sha: gitBlobSha(bytesOf(content)),
        size: r.statedSizes?.get(path) ?? bytesOf(content).length,
      })),
      truncated: r.truncated ?? false,
    };
  }

  async getBlob(_installationId: number, repo: string, blobSha: string) {
    this.calls.blob++;
    for (const content of this.repo(repo).files.values()) {
      const bytes = bytesOf(content);
      if (gitBlobSha(bytes) === blobSha) return bytes;
    }
    return null;
  }

  async *readArchive(
    _installationId: number,
    repo: string,
    _commitSha: string,
    want: (path: string, size: number) => boolean,
    signal: AbortSignal,
  ): AsyncGenerator<CodeCryptoArchiveFile> {
    this.calls.archive++;
    for (const [path, content] of this.repo(repo).files) {
      if (signal.aborted) throw new Error("aborted");
      if (this.archiveOmits.has(path)) continue;
      const bytes = bytesOf(this.archiveRewrites.get(path) ?? content);
      if (!want(path, bytes.length)) continue;
      yield { path, bytes, blobSha: gitBlobSha(bytes) };
    }
  }
}

/** A blob cache in memory, counting what was written. */
export function memoryCache() {
  type Row = {
    blobSha: string;
    path: string;
    assets: unknown[];
    skipped: string | null;
    bytes: number;
  };
  const rows = new Map<string, Row>();
  const key = (blobSha: string, path: string) => `${blobSha}\u001f${path}`;
  const state = {
    rows,
    saved: 0,
    removed: 0,
    cache: {
      async load() {
        return [...rows.values()];
      },
      async save(results: readonly Row[]) {
        for (const r of results) {
          state.saved++;
          rows.set(key(r.blobSha, r.path), r);
        }
      },
      async remove(keys: readonly { blobSha: string; path: string }[]) {
        for (const k of keys) {
          state.removed++;
          rows.delete(key(k.blobSha, k.path));
        }
      },
    } as unknown as CodeCryptoBlobCache,
  };
  return state;
}
