/**
 * The pull request check, put together from its sections.
 *
 * One check run, one set of GitHub limits and one sticky comment, whatever
 * the number of sections: the title is the sections' parts joined, the
 * summary their Markdown one after another under GitHub's size limit, the
 * annotations theirs within GitHub's 50, and the conclusion the worst any
 * of them reached. A report with only the `cost` section's findings renders
 * exactly as it did before sections existed.
 */
import type { PrCheckConclusion, PrCheckReport, PrCheckRepository } from "@infrawrench/client-core";

import type { GithubCheckRunAnnotation, GithubCheckRunOutput } from "../../github/issues-api.js";
import { GITHUB_ANNOTATION_LIMIT, clamp, wrapComment, type RenderLinks } from "../render.js";
import { costSection } from "./cost.js";
import { cryptoSection } from "./crypto.js";
import type { PrCheckSection } from "./types.js";

export type { PrCheckSection, PrCheckSectionId } from "./types.js";
export { costSection } from "./cost.js";
export { cryptoSection } from "./crypto.js";

/** Every section, in the order the check shows them. A section with nothing in the report says nothing. */
export const PR_CHECK_SECTIONS: readonly PrCheckSection[] = [costSection, cryptoSection];

/** Annotations a later section is always left room for, when it has that many. */
const RESERVED_ANNOTATIONS = 20;

const CONCLUSION_RANK: Readonly<Record<PrCheckConclusion, number>> = {
  success: 0,
  neutral: 1,
  failure: 2,
};

type ConclusionSettings = Pick<PrCheckRepository, "costThreshold" | "thresholdConclusion">;

const NO_THRESHOLD: ConclusionSettings = { costThreshold: null, thresholdConclusion: "neutral" };

/** The check's conclusion: the worst any section reached. */
export function sectionsConclusion(
  report: PrCheckReport,
  repository: ConclusionSettings | null,
  sections: readonly PrCheckSection[] = PR_CHECK_SECTIONS,
): PrCheckConclusion {
  let worst: PrCheckConclusion = "success";
  for (const section of sections) {
    const conclusion = section.conclusion(report, repository ?? NO_THRESHOLD);
    if (CONCLUSION_RANK[conclusion] > CONCLUSION_RANK[worst]) worst = conclusion;
  }
  return worst;
}

/** The check's title: what each section found, or the first "nothing" when none found anything. */
export function sectionsTitle(
  report: PrCheckReport,
  sections: readonly PrCheckSection[] = PR_CHECK_SECTIONS,
): string {
  const parts = sections.flatMap((section) => {
    const part = section.title(report);
    return part ? [part] : [];
  });
  const found = parts.filter((p) => !p.empty);
  const shown = found.length > 0 ? found : parts.slice(0, 1);
  return shown
    .map((p) => p.text)
    .join(", ")
    .slice(0, 200);
}

/** The check's summary: each section's Markdown, in order. */
export function sectionsMarkdown(
  report: PrCheckReport,
  links: RenderLinks,
  sections: readonly PrCheckSection[] = PR_CHECK_SECTIONS,
): string {
  const parts = sections.flatMap((section) => {
    const markdown = section.markdown(report, links);
    return markdown ? [markdown] : [];
  });
  return clamp(parts.join("\n\n"));
}

/**
 * The check's annotations, within GitHub's limit for one request. Sections
 * come in order, and a later one keeps a share when an earlier one would
 * fill the limit on its own.
 */
export function sectionsAnnotations(
  report: PrCheckReport,
  sections: readonly PrCheckSection[] = PR_CHECK_SECTIONS,
): GithubCheckRunAnnotation[] {
  const lists = sections.map((section) => section.annotations(report));
  const out: GithubCheckRunAnnotation[] = [];
  lists.forEach((list, index) => {
    const later = lists
      .slice(index + 1)
      .reduce((sum, l) => sum + Math.min(l.length, RESERVED_ANNOTATIONS), 0);
    const room = Math.max(0, GITHUB_ANNOTATION_LIMIT - out.length - later);
    out.push(...list.slice(0, room));
  });
  return out.slice(0, GITHUB_ANNOTATION_LIMIT);
}

/** The check run's output object. */
export function renderSectionsOutput(
  report: PrCheckReport,
  links: RenderLinks,
  sections: readonly PrCheckSection[] = PR_CHECK_SECTIONS,
): GithubCheckRunOutput {
  return {
    title: sectionsTitle(report, sections),
    summary: sectionsMarkdown(report, links, sections),
    annotations: sectionsAnnotations(report, sections),
  };
}

/** Whether the sticky comment is worth posting: some section found something to say. */
export function sectionsWorthComment(
  report: PrCheckReport,
  sections: readonly PrCheckSection[] = PR_CHECK_SECTIONS,
): boolean {
  return sections.some((section) => section.worthComment(report));
}

/** The sticky comment's body: each section's conclusion line, then the summary. */
export function renderSectionsComment(
  report: PrCheckReport,
  repository: ConclusionSettings | null,
  links: RenderLinks,
  headSha: string,
  sections: readonly PrCheckSection[] = PR_CHECK_SECTIONS,
): string {
  const lines = sections
    .map((section) =>
      section.conclusionLine(section.conclusion(report, repository ?? NO_THRESHOLD)),
    )
    .join("");
  return wrapComment(`${lines}${sectionsMarkdown(report, links, sections)}`, headSha);
}
