import { createFileRoute } from "@tanstack/react-router";

// One Hosting project, a workspace tab of its own (see WorkspaceTabsViewport);
// this route only claims the URL. `?environment=` is the environment the tab
// shows (absent: production), read back by syncWorkspaceRouteFromPath.
export const Route = createFileRoute("/org/$orgId/hosting/$projectId")({
  validateSearch: (search: Record<string, unknown>): { environment?: string } =>
    typeof search["environment"] === "string" && search["environment"] !== ""
      ? { environment: search["environment"] }
      : {},
  component: () => null,
});
