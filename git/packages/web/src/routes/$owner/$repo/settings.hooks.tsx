import { createFileRoute } from "@tanstack/react-router";
import { HooksPage } from "../../../features/repo-settings/HooksPage";

export const Route = createFileRoute("/$owner/$repo/settings/hooks")({ component: HooksPage });
