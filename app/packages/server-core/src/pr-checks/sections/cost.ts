/**
 * The `cost` section: the check as it was before sections existed. Cost and
 * blast radius of every Terraform resource block a pull request changes.
 *
 * Nothing about it changed in becoming a section: the analysis is
 * `analyze.ts`, the rendering is `render.ts`, the conclusion and the title
 * are client-core's, and this module only names them as a section.
 */
import { prCheckConclusion, prCheckTitle } from "@infrawrench/client-core";

import { costConclusionLine, renderAnnotations, renderReportMarkdown } from "../render.js";
import type { PrCheckSection } from "./types.js";

export const costSection: PrCheckSection = {
  id: "cost",
  title: (report) => ({ text: prCheckTitle(report), empty: report.files.length === 0 }),
  markdown: (report, links) => renderReportMarkdown(report, links),
  annotations: (report) => renderAnnotations(report),
  conclusion: (report, repository) => prCheckConclusion(report, repository),
  conclusionLine: costConclusionLine,
  // The comment is for pull requests that touch infrastructure.
  worthComment: (report) => report.files.length > 0,
};
