/**
 * Infrawrench for Open Source, as the `/open-source` page and the home page
 * state it. The numbers are the app's: `OPEN_SOURCE_PROGRAM` in
 * `app/packages/client-core/src/open-source.ts` decides who qualifies, and a
 * change there changes this file in the same commit (the website does not
 * depend on client-core, so nothing checks it for you).
 */
export const OPEN_SOURCE = {
  minStars: 1_000,
  minContributors: 25,
  activeWithinDays: 365,
  graceDays: 30,
  recheckDays: 7,
} as const;

/** Where the program's docs page is. */
export const OPEN_SOURCE_DOCS = "/docs/team-and-billing/open-source";

export const openSourceBars = [
  {
    title: "A GitHub organization",
    body: "The project lives in a GitHub organization, and one of its owners installs the Infrawrench GitHub App there. That is how we know you run it.",
  },
  {
    title: "An OSI-approved license",
    body: "GitHub detects an Open Source Initiative approved license in the repository: MIT, Apache 2.0, the GPL family, BSD, MPL and the rest of the OSI's list.",
  },
  {
    title: `${OPEN_SOURCE.minStars.toLocaleString("en-US")}+ stars`,
    body: "Public, not a fork and not archived. About 61,000 repositories on GitHub clear this bar.",
  },
  {
    title: `${OPEN_SOURCE.minContributors}+ contributors`,
    body: "Stars alone let in lists and demos that went viral. Twenty-five people committing is what makes it a project a community runs.",
  },
  {
    title: "Still maintained",
    body: `Something has been pushed to it in the last ${OPEN_SOURCE.activeWithinDays} days.`,
  },
];

export const openSourceIncluded = [
  {
    title: "Every seat",
    body: "Invite the whole maintainer team. No per-seat charge, no account limit.",
  },
  {
    title: "Every paid feature",
    body: "Shared accounts, roles, the audit log, API keys, budgets, on-call, workflows and dashboards.",
  },
  {
    title: "CI with no meter",
    body: "Infrawrench CI runs your pipelines without the per-minute charge a paid plan has.",
  },
  {
    title: "AI chat and review agents",
    body: "Ask about your infrastructure and have pull requests reviewed, without the free plan's spend cap.",
  },
  {
    title: "git.infrawrench.com",
    body: "Claim your organization's namespace, keep private repositories alongside public ones, and wear an Open source badge on its page.",
  },
];

export const openSourceFaq = [
  {
    q: "We already pay. What happens to our subscription?",
    a: "Metered charges stop the moment you qualify. Your monthly seat subscription keeps running until you cancel it from Settings, Billing, Manage subscription.",
  },
  {
    q: "Can a personal GitHub account apply?",
    a: "No. The plan is for projects owned by a GitHub organization, because installing the app there is what proves you speak for it.",
  },
  {
    q: "GitHub shows our license as Other.",
    a: "GitHub could not match the license file to a known license, which happens with several license files or a modified text. Keep one standard LICENSE file at the root and GitHub will detect it.",
  },
  {
    q: "What if we stop qualifying?",
    a: `We check again every ${OPEN_SOURCE.recheckDays} days. If the project no longer qualifies, or the app is uninstalled, the plan carries on for ${OPEN_SOURCE.graceDays} days, and qualifying again in that time keeps it.`,
  },
  {
    q: "Can two Infrawrench organizations use the same project?",
    a: "No. A GitHub organization backs one Infrawrench organization's plan at a time.",
  },
];
