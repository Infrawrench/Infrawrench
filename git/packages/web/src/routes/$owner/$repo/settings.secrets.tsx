import { createFileRoute } from "@tanstack/react-router";
import { SecretFilesPage } from "../../../features/repo-settings/SecretFilesPage";

export const Route = createFileRoute("/$owner/$repo/settings/secrets")({
  component: SecretFilesPage,
});
