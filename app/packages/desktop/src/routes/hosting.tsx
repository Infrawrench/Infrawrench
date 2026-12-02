import { createFileRoute } from "@tanstack/react-router";

// Hosting renders in WorkspaceTabsViewport (the tab stays mounted), so this
// route is URL-only.
export const Route = createFileRoute("/hosting")({ component: () => null });
