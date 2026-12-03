/**
 * A section of the pull request check.
 *
 * The check run, its limits and the sticky comment are one; what they say
 * is built from sections, each of which reads its own part of the report.
 * `cost` is the check as it always was (cost and blast radius); `crypto` is
 * the cryptography a pull request introduces. A new section is a module
 * here, a field on `PrCheckReport` for what it found, and an entry in
 * `PR_CHECK_SECTIONS` (`index.ts`).
 */
import type { PrCheckConclusion, PrCheckReport, PrCheckRepository } from "@infrawrench/client-core";

import type { GithubCheckRunAnnotation } from "../../github/issues-api.js";
import type { RenderLinks } from "../render.js";

export type PrCheckSectionId = "cost" | "crypto";

export interface PrCheckSection {
  id: PrCheckSectionId;
  /**
   * The section's part of the check's title. `empty` marks a part that only
   * says there is nothing to say; it is shown when every section's is.
   */
  title(report: PrCheckReport): { text: string; empty: boolean } | null;
  /** The section's Markdown, or null when it adds nothing to the summary. */
  markdown(report: PrCheckReport, links: RenderLinks): string | null;
  annotations(report: PrCheckReport): GithubCheckRunAnnotation[];
  conclusion(
    report: PrCheckReport,
    repository: Pick<PrCheckRepository, "costThreshold" | "thresholdConclusion">,
  ): PrCheckConclusion;
  /** A line the sticky comment opens with for this conclusion, or "". */
  conclusionLine(conclusion: PrCheckConclusion): string;
  /** Whether what the section found is worth the sticky comment. */
  worthComment(report: PrCheckReport): boolean;
}
