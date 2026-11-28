import { Outlet, createFileRoute } from "@tanstack/react-router";
import { RepoLayout } from "../../../layout/RepoLayout";
import { warmRepository } from "../../../features/code/warm";

function RepositoryRoute() {
  const { owner, repo } = Route.useParams();
  return (
    <RepoLayout owner={owner} name={repo}>
      <Outlet />
    </RepoLayout>
  );
}

export const Route = createFileRoute("/$owner/$repo")({
  component: RepositoryRoute,
  // Not awaited: the layout shows its skeleton until the repository lands.
  loader: ({ params }) => warmRepository({ owner: params.owner, repo: params.repo }),
});
