/**
 * A review point: one of the forge's own reviewers, whole. Its name, the
 * model it runs on and how hard it thinks, its part of the system prompt,
 * when it has something to read, and whatever it can do or be told beyond
 * what every reviewer can.
 *
 * One module per point in this directory, and one line in `./index.ts`. The
 * runner, the loop and the prompt read a point through that registry and
 * never name a kind themselves.
 */
import type { ReviewerKind } from "@infrawrench/git-contract";
import type { Schema } from "effect";
import type { PullRequestWithThread } from "../../db/pulls";
import type { RepositoryWithOwner } from "../../db/repositories";
import type { VersionRow } from "../../db/review";
import type { RepoReader } from "../../repo/reader";
import type { ReviewTool } from "../tools";

/** What a point is asked about: one version of a branch page. */
export interface PointContext {
  /** The repository the branch page is in. */
  readonly base: RepositoryWithOwner;
  readonly found: PullRequestWithThread;
  readonly version: VersionRow;
  /** The version before it, when there is one. */
  readonly previous: VersionRow | null;
  /** Where the version's commits are read: the head repository, which keeps every version's. */
  readonly reader: RepoReader;
}

export interface ReviewPoint {
  readonly kind: ReviewerKind;
  /** What a run's notes call it: "The <name> reviewer failed". */
  readonly name: string;
  readonly model: string;
  /** `output_config.effort`: thinking is adaptive on these models, and effort is the control. */
  readonly effort: "medium" | "high";
  /** Its part of the system prompt, after the shared account of the job. The same bytes for every run. */
  readonly focus: string;
  /**
   * Whether it has anything to read on this version. A point that does not is
   * not asked, and costs nothing. `fork`: the head is another repository's branch.
   */
  readonly applies: (cx: PointContext, fork: boolean) => Promise<boolean>;
  /** Tools of its own, on top of the shared set (`../tools.ts`). */
  readonly tools?: readonly ReviewTool[];
  /**
   * Shared tools it is not given, because a tool of its own stands in. The
   * `crypto` point leaves out `report_finding`: its findings go through
   * tools that check what they are given.
   */
  readonly withoutShared?: readonly string[];
  /**
   * Its per-repository options, decoded from
   * `git_review_settings.review_point_options[kind]` and laid over
   * {@link defaults} (`./index.ts` `reviewPointOptionsOf`). Every key
   * optional: `{}` is the defaults. A reviewer reads them as
   * `ReviewerContext.options`.
   */
  readonly options?: Schema.Codec<unknown, unknown>;
  /** The options of a repository that has chosen nothing. Needed by a point that has `options`. */
  readonly defaults?: Readonly<Record<string, unknown>>;
}
