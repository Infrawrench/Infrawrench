/** How the browser came back from authorizing the GitHub App (`?github=`), as the callback writes it. */
export type GithubOutcome = "connected" | "failed" | "taken";

export const githubOutcomeOf = (value: unknown): GithubOutcome | undefined =>
  value === "connected" || value === "failed" || value === "taken" ? value : undefined;

export const GITHUB_OUTCOME_TEXT: Record<GithubOutcome, string> = {
  connected: "GitHub account connected",
  failed: "GitHub did not connect. Try again.",
  taken: "That GitHub account is connected to someone else here",
};
