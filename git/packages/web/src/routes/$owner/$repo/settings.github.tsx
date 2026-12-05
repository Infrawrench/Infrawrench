import { createFileRoute } from "@tanstack/react-router";
import { GithubPage } from "../../../features/repo-settings/GithubPage";
import { type GithubOutcome, githubOutcomeOf } from "../../../features/settings/github";

function GithubRoute() {
  const { github } = Route.useSearch();
  return github === undefined ? <GithubPage /> : <GithubPage outcome={github} />;
}

export const Route = createFileRoute("/$owner/$repo/settings/github")({
  component: GithubRoute,
  // `?github=`: how the browser came back from authorizing the forge's GitHub App.
  validateSearch: (search: Record<string, unknown>): { github?: GithubOutcome } => {
    const github = githubOutcomeOf(search.github);
    return github === undefined ? {} : { github };
  },
});
