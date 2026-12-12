import { createFileRoute } from "@tanstack/react-router";
import { ClaimPage } from "../features/onboarding/ClaimPage";

function ClaimRoute() {
  const { code, source, github } = Route.useSearch();
  return <ClaimPage initialCode={code} initialSource={source ?? github} />;
}

export const Route = createFileRoute("/claim")({
  component: ClaimRoute,
  validateSearch: (
    search: Record<string, unknown>,
  ): { code?: string; source?: string; github?: string } => ({
    ...(typeof search.code === "string" ? { code: search.code } : {}),
    ...(typeof search.source === "string" ? { source: search.source } : {}),
    ...(typeof search.github === "string" ? { github: search.github } : {}),
  }),
});
