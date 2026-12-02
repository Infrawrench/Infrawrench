import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/hosting/$projectId")({
  // `?environment=<id>` is the environment the project tab shows (absent:
  // production). Rendering happens in WorkspaceTabsViewport, so this is
  // URL-only.
  validateSearch: (search: Record<string, unknown>): { environment?: string } => {
    const environment =
      typeof search["environment"] === "string" ? search["environment"] : undefined;
    return environment ? { environment } : {};
  },
  component: () => null,
});
