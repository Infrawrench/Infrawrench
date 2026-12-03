/**
 * What the default-branch scan asks of GitHub, as an interface, so the pass
 * and its tests run against a fake that never opens a socket.
 *
 * Everything here is read with `contents: read`, the permission pull request
 * checks already hold: the default branch, its head, the recursive tree, and
 * the files, either one blob at a time or as the commit's archive.
 */
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";

import {
  getBlobBytes,
  getBranchSha,
  getDefaultBranch,
  listTreeBlobs,
  openTarball,
  type GithubTreeBlob,
} from "../github/issues-api.js";
import { readTarFiles, stripArchiveRoot } from "./tar.js";

export interface CodeCryptoArchiveFile {
  /** Repository-relative. */
  path: string;
  bytes: Uint8Array;
  /** The Git blob id of `bytes`, computed here, not read from the archive. */
  blobSha: string;
}

export interface CodeCryptoGithub {
  getDefaultBranch(installationId: number, repo: string): Promise<string>;
  getBranchSha(installationId: number, repo: string, branch: string): Promise<string>;
  listTree(
    installationId: number,
    repo: string,
    commitSha: string,
  ): Promise<{ entries: GithubTreeBlob[]; truncated: boolean }>;
  /** One blob's bytes, or null when GitHub no longer has it. */
  getBlob(installationId: number, repo: string, blobSha: string): Promise<Uint8Array | null>;
  /**
   * The files of a commit that `want` accepts, read from one archive
   * download. A file `want` refuses is never buffered.
   */
  readArchive(
    installationId: number,
    repo: string,
    commitSha: string,
    want: (path: string, size: number) => boolean,
    signal: AbortSignal,
  ): AsyncIterable<CodeCryptoArchiveFile>;
}

/** The id Git gives these bytes as a blob: SHA-1 over `blob <length>\0` and the content. */
export function gitBlobSha(bytes: Uint8Array): string {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

async function* readArchive(
  installationId: number,
  repo: string,
  commitSha: string,
  want: (path: string, size: number) => boolean,
  signal: AbortSignal,
): AsyncGenerator<CodeCryptoArchiveFile> {
  const body = await openTarball(installationId, repo, commitSha, signal);
  const compressed = Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]);
  const gunzip = createGunzip();
  compressed.on("error", (err) => gunzip.destroy(err));
  compressed.pipe(gunzip);
  try {
    const files = readTarFiles(gunzip as AsyncIterable<Uint8Array>, (path, size) => {
      const relative = stripArchiveRoot(path);
      return relative !== "" && want(relative, size);
    });
    for await (const file of files) {
      yield {
        path: stripArchiveRoot(file.path),
        bytes: file.bytes,
        blobSha: gitBlobSha(file.bytes),
      };
    }
  } finally {
    compressed.destroy();
    gunzip.destroy();
  }
}

/** The real thing, as the organisation's GitHub App installation. */
export const githubCodeCryptoApi: CodeCryptoGithub = {
  getDefaultBranch,
  getBranchSha,
  listTree: listTreeBlobs,
  getBlob: getBlobBytes,
  readArchive,
};
