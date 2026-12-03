// The files of `infrawrench crypto scan`: a working tree on disk, handed to
// client-core's scanner (`scanFiles`), which is the one the forge runs.
//
// The scanner decides what is read: its path rules, its caps and its binary
// and generated checks all apply here unchanged. This file only walks. Three
// things it does so a large tree stays cheap:
//  - a dependency or build directory (`CRYPTO_EXCLUDED_DIRECTORIES`) is not
//    descended into, and is counted in `walk.directoriesSkipped`;
//  - a file's bytes are read when the scanner asks for them (`content` is a
//    getter), so a file the path rules or the file cap leave out is never
//    opened;
//  - a file over the size cap is reported as `too-large` from its `stat`,
//    without being read.
// Symbolic links are not followed (a link can point out of the tree, or back
// into it) and are counted.
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type {
  CryptoScanCap,
  CryptoScanFile,
  CryptoScanOptions,
  CryptoScanResult,
} from "@infrawrench/client-core" with { "resolution-mode": "import" };

type Core = typeof import("@infrawrench/client-core", { with: { "resolution-mode": "import" } });

/** Directory entries looked at before the walk stops. Far past the scanner's own file cap. */
export const CRYPTO_SCAN_MAX_ENTRIES = 500_000;

export interface CryptoTreeWalk {
  /** Dependency and build directories that were not descended into. */
  directoriesSkipped: number;
  /** Symbolic links, which are not followed. */
  symlinksSkipped: number;
  /** Files and directories that could not be read (permissions, a race with a delete). */
  unreadable: number;
  /** The walk stopped at `CRYPTO_SCAN_MAX_ENTRIES`: part of the tree was not looked at. */
  entryCapHit: boolean;
}

export interface CryptoTreeScan {
  result: CryptoScanResult;
  walk: CryptoTreeWalk;
}

const EMPTY = new Uint8Array(0);

/**
 * Scan the tree under `root` (or the one file `root` is). Paths in the result
 * are relative to `root`, with forward slashes. Throws what `stat` throws
 * when `root` does not exist.
 */
export function scanCryptoTree(
  core: Pick<
    Core,
    "scanFiles" | "shouldScanPath" | "CRYPTO_EXCLUDED_DIRECTORIES" | "CRYPTO_SCAN_DEFAULTS"
  >,
  root: string,
  options: CryptoScanOptions = {},
): CryptoTreeScan {
  const walk: CryptoTreeWalk = {
    directoriesSkipped: 0,
    symlinksSkipped: 0,
    unreadable: 0,
    entryCapHit: false,
  };
  const maxFileBytes = options.maxFileBytes ?? core.CRYPTO_SCAN_DEFAULTS.maxFileBytes;
  const tooLarge: string[] = [];

  /** One file, its bytes read on first use. An unreadable file reads as empty and is counted. */
  const lazyFile = (relative: string, absolute: string): CryptoScanFile => {
    let content: Uint8Array | undefined;
    return {
      path: relative,
      get content() {
        if (content === undefined) {
          try {
            content = readFileSync(absolute);
          } catch {
            walk.unreadable++;
            content = EMPTY;
          }
        }
        return content;
      },
    };
  };

  /** A file by its path: skipped by the scanner unread, too large, or handed over lazily. */
  function* file(relative: string, absolute: string): Generator<CryptoScanFile> {
    if (!core.shouldScanPath(relative)) {
      // Counted by the scanner under the reason its path rules give; never opened.
      yield { path: relative, content: EMPTY };
      return;
    }
    let size: number;
    try {
      size = lstatSync(absolute).size;
    } catch {
      walk.unreadable++;
      return;
    }
    if (size > maxFileBytes) {
      tooLarge.push(relative);
      return;
    }
    yield lazyFile(relative, absolute);
  }

  function* files(): Generator<CryptoScanFile> {
    // The root is followed if it is a link: it is the one path the user named.
    const top = statSync(root);
    if (!top.isDirectory()) {
      yield* file(path.basename(root), root);
      return;
    }
    let entries = 0;
    // Depth first, names sorted, so the order (and with it what the caps
    // leave out) is the same on every machine.
    const pending: string[] = [""];
    while (pending.length > 0) {
      const directory = pending.pop()!;
      let listing;
      try {
        listing = readdirSync(path.join(root, directory), { withFileTypes: true });
      } catch {
        walk.unreadable++;
        continue;
      }
      listing.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      const subdirectories: string[] = [];
      for (const entry of listing) {
        if (++entries > CRYPTO_SCAN_MAX_ENTRIES) {
          walk.entryCapHit = true;
          return;
        }
        const relative = directory === "" ? entry.name : `${directory}/${entry.name}`;
        if (entry.isSymbolicLink()) {
          walk.symlinksSkipped++;
        } else if (entry.isDirectory()) {
          if (core.CRYPTO_EXCLUDED_DIRECTORIES.has(entry.name)) walk.directoriesSkipped++;
          else subdirectories.push(relative);
        } else if (entry.isFile()) {
          yield* file(relative, path.join(root, relative));
        }
      }
      for (let i = subdirectories.length - 1; i >= 0; i--) pending.push(subdirectories[i]!);
    }
  }

  const result = core.scanFiles(files(), options);

  if (tooLarge.length > 0) {
    // What the scanner would have said had it been handed the bytes.
    const listed = options.maxSkippedListed ?? core.CRYPTO_SCAN_DEFAULTS.maxSkippedListed;
    const caps = new Set<CryptoScanCap>([...result.capsHit, "file-size"]);
    result.skippedCounts["too-large"] = (result.skippedCounts["too-large"] ?? 0) + tooLarge.length;
    for (const relative of tooLarge) {
      if (result.skipped.length >= listed) {
        caps.add("skipped-list");
        break;
      }
      result.skipped.push({ path: relative, reason: "too-large" });
    }
    result.skipped.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    result.capsHit = [...caps].sort();
  }
  return { result, walk };
}
