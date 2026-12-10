import { createFileRoute } from "@tanstack/react-router";
import { HostingSettingsPage } from "../../../features/repo-settings/HostingSettingsPage";

export const Route = createFileRoute("/$owner/$repo/settings/hosting")({
  component: HostingSettingsPage,
});
