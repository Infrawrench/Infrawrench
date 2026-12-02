/**
 * Infrawrench for Open Source: which projects get a complimentary plan, and
 * the pure check that decides it.
 *
 * An organisation qualifies through a GitHub organisation it controls (the
 * GitHub App installed there, which only that organisation's owners can do)
 * that has at least one repository meeting every bar below. The server reads
 * the repositories from GitHub (`server-core/src/open-source/`) and asks
 * {@link evaluateOpenSourceRepository}; the app's Billing settings, the docs
 * and the website's `/open-source` page state the same numbers, so a change
 * here changes those too.
 *
 * How the numbers were chosen (December 2026, GitHub's search API over public,
 * non-fork, non-archived repositories): about 61,000 repositories have 1,000
 * stars or more, 12,000 have 5,000 and 5,500 have 10,000. At 1,000 stars the
 * established projects sampled had 30 to 800 contributors, while repositories
 * that had only gone viral (lists, one-person demos) had fewer than a dozen,
 * so the contributor floor is what makes the star count mean "a project a
 * community works on".
 */

export const OPEN_SOURCE_PROGRAM = {
  /** Stars on the qualifying repository. */
  minStars: 1_000,
  /** People who have committed to it (GitHub's contributor list, anonymous included). */
  minContributors: 25,
  /** It has been pushed to within this many days. */
  activeWithinDays: 365,
  /** How often a granted plan is checked again. */
  recheckDays: 7,
  /** How long a plan carries on after its project stops qualifying. */
  graceDays: 30,
  /** How many of the organisation's most-starred repositories are looked at. */
  candidateRepositories: 10,
} as const;

/**
 * Every licence the Open Source Initiative has approved, by SPDX identifier,
 * from the SPDX License List (version 4103e93, released 2026-11-25; the
 * entries with `isOsiApproved`). Deprecated identifiers such as `GPL-3.0` are
 * kept because GitHub still reports them.
 */
export const OSI_APPROVED_LICENSES: readonly string[] = [
  "0BSD",
  "AAL",
  "AFL-1.1",
  "AFL-1.2",
  "AFL-2.0",
  "AFL-2.1",
  "AFL-3.0",
  "AGPL-3.0",
  "AGPL-3.0-only",
  "AGPL-3.0-or-later",
  "ALGLIB-Documentation",
  "APL-1.0",
  "APSL-1.0",
  "APSL-1.1",
  "APSL-1.2",
  "APSL-2.0",
  "Apache-1.1",
  "Apache-2.0",
  "Artistic-1.0",
  "Artistic-1.0-Perl",
  "Artistic-1.0-cl8",
  "Artistic-2.0",
  "BSD-1-Clause",
  "BSD-2-Clause",
  "BSD-2-Clause-Patent",
  "BSD-3-Clause",
  "BSD-3-Clause-LBNL",
  "BSD-3-Clause-Open-MPI",
  "BSD-ask-to-endorse",
  "BSL-1.0",
  "BlueOak-1.0.0",
  "CAL-1.0",
  "CAL-1.0-Combined-Work-Exception",
  "CATOSL-1.1",
  "CDDL-1.0",
  "CDDL-1.1",
  "CECILL-2.1",
  "CERN-OHL-P-2.0",
  "CERN-OHL-S-2.0",
  "CERN-OHL-W-2.0",
  "CNRI-Python",
  "CNRI-Python-GPL-Compatible",
  "CPAL-1.0",
  "CPL-1.0",
  "CUA-OPL-1.0",
  "ECL-1.0",
  "ECL-2.0",
  "EFL-1.0",
  "EFL-2.0",
  "EPL-1.0",
  "EPL-2.0",
  "EUDatagrid",
  "EUPL-1.1",
  "EUPL-1.2",
  "Entessa",
  "Fair",
  "Frameworx-1.0",
  "GPL-2.0",
  "GPL-2.0+",
  "GPL-2.0-only",
  "GPL-2.0-or-later",
  "GPL-3.0",
  "GPL-3.0+",
  "GPL-3.0-only",
  "GPL-3.0-or-later",
  "GPL-3.0-with-GCC-exception",
  "HPND",
  "ICU",
  "IPA",
  "IPL-1.0",
  "ISC",
  "Intel",
  "Jam",
  "LGPL-2.0",
  "LGPL-2.0+",
  "LGPL-2.0-only",
  "LGPL-2.0-or-later",
  "LGPL-2.1",
  "LGPL-2.1+",
  "LGPL-2.1-only",
  "LGPL-2.1-or-later",
  "LGPL-3.0",
  "LGPL-3.0+",
  "LGPL-3.0-only",
  "LGPL-3.0-or-later",
  "LPL-1.0",
  "LPL-1.02",
  "LPPL-1.3c",
  "LiLiQ-P-1.1",
  "LiLiQ-R-1.1",
  "LiLiQ-Rplus-1.1",
  "MIT",
  "MIT-0",
  "MIT-Modern-Variant",
  "MPL-1.0",
  "MPL-1.1",
  "MPL-2.0",
  "MPL-2.0-no-copyleft-exception",
  "MS-PL",
  "MS-RL",
  "MirOS",
  "Motosoto",
  "MulanPSL-2.0",
  "Multics",
  "NASA-1.3",
  "NCSA",
  "NGPL",
  "NPOSL-3.0",
  "NTP",
  "Naumen",
  "Nokia",
  "OCLC-2.0",
  "OFL-1.1",
  "OFL-1.1-RFN",
  "OFL-1.1-no-RFN",
  "OGTSL",
  "OLDAP-2.8",
  "OLFL-1.3",
  "OSC-1.0",
  "OSET-PL-2.1",
  "OSL-1.0",
  "OSL-2.0",
  "OSL-2.1",
  "OSL-3.0",
  "PHP-3.0",
  "PHP-3.01",
  "PostgreSQL",
  "Python-2.0",
  "Python-2.0.1",
  "QPL-1.0",
  "RPL-1.1",
  "RPL-1.5",
  "RPSL-1.0",
  "RSCPL",
  "SISSL",
  "SPL-1.0",
  "SimPL-2.0",
  "Sleepycat",
  "UCL-1.0",
  "UPL-1.0",
  "Unicode-3.0",
  "Unicode-DFS-2016",
  "Unlicense",
  "VSL-1.0",
  "W3C",
  "W3C-20150513",
  "Watcom-1.0",
  "WordNet",
  "Xnet",
  "ZPL-2.0",
  "ZPL-2.1",
  "Zlib",
  "curl",
  "wxWindows",
];

const OSI_LOWER = new Set(OSI_APPROVED_LICENSES.map((id) => id.toLowerCase()));

/** Whether an SPDX identifier (as GitHub reports it) is OSI-approved. Case-insensitive. */
export function isOsiApprovedLicense(spdxId: string | null | undefined): boolean {
  return typeof spdxId === "string" && OSI_LOWER.has(spdxId.trim().toLowerCase());
}

/** What GitHub says about one repository, as the check reads it. */
export interface OpenSourceRepositoryFacts {
  /** `owner/name`. */
  fullName: string;
  private: boolean;
  fork: boolean;
  archived: boolean;
  stars: number;
  /**
   * Contributors, anonymous included. Null when it was not counted: the
   * repository already failed on stars, it went away mid-check, or its list
   * is too large to count ({@link contributorListTooLarge}).
   */
  contributors: number | null;
  /**
   * GitHub refused to list the contributors because the repository's history
   * is too large (it does that for the very largest projects). Counts as
   * clearing the contributor bar.
   */
  contributorListTooLarge?: boolean;
  /** The SPDX identifier GitHub detected, `NOASSERTION` for one it could not name, null for none. */
  license: string | null;
  /** ISO time of the last push, null when GitHub has none. */
  pushedAt: string | null;
}

/** One bar a repository did not meet. */
export type OpenSourceShortfall =
  "private" | "fork" | "archived" | "license" | "stars" | "contributors" | "inactive";

export const OPEN_SOURCE_SHORTFALLS: readonly OpenSourceShortfall[] = [
  "private",
  "fork",
  "archived",
  "license",
  "stars",
  "contributors",
  "inactive",
];

export interface OpenSourceRepositoryResult extends OpenSourceRepositoryFacts {
  /** Every bar missed, in {@link OPEN_SOURCE_SHORTFALLS} order. Empty when it qualifies. */
  shortfalls: OpenSourceShortfall[];
}

/** Which bars one repository misses. Pure. */
export function evaluateOpenSourceRepository(
  repo: OpenSourceRepositoryFacts,
  now: Date = new Date(),
): OpenSourceShortfall[] {
  const out: OpenSourceShortfall[] = [];
  if (repo.private) out.push("private");
  if (repo.fork) out.push("fork");
  if (repo.archived) out.push("archived");
  if (!isOsiApprovedLicense(repo.license)) out.push("license");
  if (!(repo.stars >= OPEN_SOURCE_PROGRAM.minStars)) out.push("stars");
  // Uncounted is not enough: the check only passes on a number it has seen,
  // or on GitHub saying there are too many to list.
  if (
    repo.contributorListTooLarge !== true &&
    (repo.contributors === null || !(repo.contributors >= OPEN_SOURCE_PROGRAM.minContributors))
  ) {
    out.push("contributors");
  }
  const pushed = repo.pushedAt === null ? Number.NaN : Date.parse(repo.pushedAt);
  const cutoff = now.getTime() - OPEN_SOURCE_PROGRAM.activeWithinDays * 24 * 60 * 60_000;
  if (!(pushed >= cutoff)) out.push("inactive");
  return out;
}

/**
 * Every repository with what it misses, the qualifying ones first and then
 * the closest (fewest shortfalls, then most stars). The first entry is the
 * one a grant names, when it qualifies. Pure.
 */
export function rankOpenSourceRepositories(
  repos: readonly OpenSourceRepositoryFacts[],
  now: Date = new Date(),
): OpenSourceRepositoryResult[] {
  return repos
    .map((repo) => ({ ...repo, shortfalls: evaluateOpenSourceRepository(repo, now) }))
    .sort((a, b) => a.shortfalls.length - b.shortfalls.length || b.stars - a.stars);
}

/** A shortfall as a sentence for a person, for the API's refusal and the settings page. */
export function openSourceShortfallText(shortfall: OpenSourceShortfall): string {
  switch (shortfall) {
    case "private":
      return "It is private.";
    case "fork":
      return "It is a fork.";
    case "archived":
      return "It is archived.";
    case "license":
      return "GitHub does not detect an OSI-approved licence in it.";
    case "stars":
      return `It has fewer than ${OPEN_SOURCE_PROGRAM.minStars.toLocaleString("en-US")} stars.`;
    case "contributors":
      return `It has fewer than ${OPEN_SOURCE_PROGRAM.minContributors} contributors.`;
    case "inactive":
      return `Nothing has been pushed to it in the last ${OPEN_SOURCE_PROGRAM.activeWithinDays} days.`;
  }
}

/** Where a program's state stands. */
export type OpenSourceProgramStatus = "active" | "ending" | "ended";
