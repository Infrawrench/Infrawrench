import { createFileRoute } from "@tanstack/react-router";
import { HostingPage } from "../../../features/hosting/HostingPage";

export const Route = createFileRoute("/$owner/$repo/hosting")({ component: HostingPage });
