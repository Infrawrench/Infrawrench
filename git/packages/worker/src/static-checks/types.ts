/**
 * A static check: something the forge reads off a version with no model.
 * Deterministic and free, so it runs whether or not review agents are on,
 * configured or within the organisation's spend, and on a fork's branch page
 * too (it reads only what the fork's author wrote).
 *
 * One module per check in this directory and one line in `./index.ts`, as a
 * review point is one module in `review/points/`. The two registries are
 * apart on purpose: a check has no model, no prompt and no tools, and its
 * findings are a source of their own (`static:<kind>`), never changed by a
 * reviewer.
 */
import type { CryptoAsset } from "@infrawrench/client-core";
import type { StaticCheckKind } from "@infrawrench/git-contract";
import type { FindingInput } from "@infrawrench/server-core/git-review/findings";
import type { Schema } from "effect";
import type { CryptoBlobScan, CryptoFileRef, RepoReader } from "../repo/reader";

/** One version of a branch page, as a check is given it. */
export interface StaticContext<Options = unknown> {
  /** The reader of the repository that holds the version's commits: the head's, a fork included. */
  readonly reader: RepoReader;
  /** The version's commit, and the merge base it was recorded with (null: no shared history). */
  readonly version: {
    readonly number: number;
    readonly tipOid: string;
    readonly baseOid: string | null;
  };
  /** The head is another repository's branch. A check runs all the same. */
  readonly fork: boolean;
  /** The check's options for the repository the page is in, decoded, with its defaults filled in. */
  readonly options: Options;
  /** Scans blobs through the per-repository cache (`crypto-cache.ts`). */
  readonly scanBlobs: (files: readonly CryptoFileRef[]) => Promise<BlobScans>;
}

/** Blob scans by {@link blobKey}. */
export type BlobScans = ReadonlyMap<string, CryptoBlobScan>;

/** What names a blob's scan: the blob and the path it was scanned as. */
export const blobKey = (file: CryptoFileRef): string => `${file.oid}\u0000${file.path}`;

export interface StaticResult {
  /** Everything the check finds on this version. Written under `static:<kind>`. */
  readonly findings: readonly FindingInput[];
  /**
   * Whether the run saw every file the version changed. Only then is a
   * finding it no longer reports marked fixed.
   */
  readonly complete: boolean;
  /** Paths it could not read (too large, binary, past a cap): their findings are left as they are. */
  readonly unreadPaths: readonly string[];
  /** What is kept on the run's row for this check: counts and what it could not read. Never a value. */
  readonly summary: Readonly<Record<string, unknown>>;
}

export interface StaticCheck<Options = unknown> {
  readonly kind: StaticCheckKind;
  /** What a run's notes call it: "The <name> check failed". */
  readonly name: string;
  /** Whether it has anything to read on this version. */
  readonly applies: (
    cx: Pick<StaticContext<Options>, "version" | "fork">,
  ) => boolean | Promise<boolean>;
  readonly run: (cx: StaticContext<Options>) => Promise<StaticResult>;
  /**
   * Its per-repository options, decoded from
   * `git_review_settings.static_check_options[kind]`. Every key optional:
   * `{}` is the defaults.
   */
  readonly options?: Schema.Codec<Options, unknown>;
  /** The options of a repository that has chosen nothing. */
  readonly defaults: Options;
}

/** What the `crypto` check keeps on a run's row: the seam the AI review point reads. */
export interface CryptoCheckSummary {
  readonly scannerVersion: string;
  readonly filesChanged: number;
  readonly filesScanned: number;
  /** The assets the version introduces, capped at {@link CRYPTO_CHECK_LIMITS}. */
  readonly introduced: readonly CryptoAsset[];
  readonly introducedTruncated: boolean;
  readonly skippedCounts: Readonly<Record<string, number>>;
  readonly capsHit: readonly string[];
}

export const CRYPTO_CHECK_LIMITS = {
  /** Changed files one run scans. Past it the run is not complete and fixes nothing. */
  maxFiles: 2_000,
  /** Findings one run writes, and assets it keeps on its row. */
  maxFindings: 200,
} as const;
