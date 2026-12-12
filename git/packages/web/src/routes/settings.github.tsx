import { createFileRoute } from "@tanstack/react-router";
import { GithubPage } from "../features/settings/GithubPage";
import { type GithubOutcome, githubOutcomeOf } from "../features/settings/github";

function GithubRoute() {
  const { github, namespace, source } = Route.useSearch();
  return <GithubPage outcome={github} namespace={namespace} source={source} />;
}

export const Route = createFileRoute("/settings/github")({
  component: GithubRoute,
  // `?github=`: how the browser came back from authorizing the forge's GitHub App.
  // `?namespace=&source=`: bulk two-way GitHub sync setup URL for migrated repositories.
  validateSearch: (
    search: Record<string, unknown>,
  ): { github?: GithubOutcome; namespace?: string; source?: string } => {
    const github = githubOutcomeOf(search.github);
    return {
      ...(github === undefined ? {} : { github }),
      ...(typeof search.namespace === "string" && search.namespace !== ""
        ? { namespace: search.namespace }
        : {}),
      ...(typeof search.source === "string" && search.source !== ""
        ? { source: search.source }
        : {}),
    };
  },
});
