/**
 * Infrawrench for Open Source, the promise half of the billing domain's two
 * open source endpoints. The decisions are `server-core/src/open-source/`;
 * this shapes its rows for the wire and words its refusals.
 */
import { OPEN_SOURCE_PROGRAM } from "@infrawrench/client-core";
import { isGithubAppConfigured } from "@infrawrench/server-core/github/app";
import {
  connectedInstallations,
  isLiveProgram,
  openSourceProgram,
  type OpenSourceProgramRow,
  type VerifyOutcome,
} from "@infrawrench/server-core/open-source/program";

/** A program row as the API's `OpenSourcePlan`. */
export function planView(row: OpenSourceProgramRow) {
  return {
    status: row.status as "active" | "ending" | "ended",
    githubLogin: row.githubLogin,
    repository: {
      fullName: row.repositoryFullName,
      stars: row.stars,
      contributors: row.contributors,
      license: row.license,
    },
    verifiedAt: row.verifiedAt.toISOString(),
    checkedAt: row.checkedAt.toISOString(),
    endsAt: row.endsAt?.toISOString() ?? null,
    endReason: row.endReason,
  };
}

/** The live plan in brief, for the billing status: null once it has ended. */
export async function openSourceSummary(organizationId: string) {
  const row = await openSourceProgram(organizationId);
  if (!row || !isLiveProgram(row)) return null;
  return {
    status: row.status as "active" | "ending",
    githubLogin: row.githubLogin,
    endsAt: row.endsAt?.toISOString() ?? null,
  };
}

export async function openSourceStatus(organizationId: string) {
  const [row, installations] = await Promise.all([
    openSourceProgram(organizationId),
    connectedInstallations(organizationId),
  ]);
  return {
    criteria: {
      minStars: OPEN_SOURCE_PROGRAM.minStars,
      minContributors: OPEN_SOURCE_PROGRAM.minContributors,
      activeWithinDays: OPEN_SOURCE_PROGRAM.activeWithinDays,
      graceDays: OPEN_SOURCE_PROGRAM.graceDays,
    },
    program: row ? planView(row) : null,
    githubAppConfigured: isGithubAppConfigured(),
    // Rows from before the account type was recorded have none: offered, and
    // the check itself refuses a personal account.
    githubOrganizations: installations
      .filter((i) => i.accountType !== "User")
      .map((i) => ({ installationId: i.installationId, login: i.accountLogin })),
  };
}

export function verificationBody(
  outcome: Extract<VerifyOutcome, { kind: "granted" | "ineligible" }>,
  earlier: OpenSourceProgramRow | null,
) {
  return {
    granted: outcome.kind === "granted",
    githubLogin: outcome.login,
    program:
      outcome.kind === "granted" ? planView(outcome.program) : earlier ? planView(earlier) : null,
    repositories: outcome.repositories.map((r) => ({
      fullName: r.fullName,
      stars: r.stars,
      contributors: r.contributors,
      contributorListTooLarge: r.contributorListTooLarge === true,
      license: r.license,
      pushedAt: r.pushedAt,
      shortfalls: r.shortfalls,
    })),
  };
}

/** The sentence a refusal answers with. Pure. */
export function refusalOf(
  outcome: Extract<
    VerifyOutcome,
    { kind: "not_connected" | "uninstalled" | "not_organization" | "taken" }
  >,
): { status: 400 | 404 | 409; error: string } {
  switch (outcome.kind) {
    case "not_connected":
      return {
        status: 404,
        error: "That GitHub App installation is not connected to this organization.",
      };
    case "uninstalled":
      return {
        status: 400,
        error:
          "The GitHub App is no longer installed on that account. Install it on the GitHub organization again, then verify.",
      };
    case "not_organization":
      return {
        status: 400,
        error: `${outcome.login} is a personal GitHub account. The open source plan is for GitHub organizations: install the app on the organization that owns the project.`,
      };
    case "taken":
      return {
        status: 409,
        error: `${outcome.login} already backs another organization's open source plan. A GitHub organization can back one at a time.`,
      };
  }
}
