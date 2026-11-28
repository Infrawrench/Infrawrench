import { createFileRoute } from "@tanstack/react-router";
import { TreePage } from "../../../features/code/TreePage";
import { warmRepositoryHome } from "../../../features/code/warm";

function RepositoryHome() {
  return <TreePage refName={null} path="" />;
}

export const Route = createFileRoute("/$owner/$repo/")({
  component: RepositoryHome,
  // Not awaited: the page shows its skeleton and fills in as each answer lands.
  loader: ({ params }) => warmRepositoryHome({ owner: params.owner, repo: params.repo }),
});
