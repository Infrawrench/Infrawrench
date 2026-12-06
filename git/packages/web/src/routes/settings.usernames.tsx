import { createFileRoute } from "@tanstack/react-router";
import { UsernamesPage } from "../features/settings/UsernamesPage";

export const Route = createFileRoute("/settings/usernames")({ component: UsernamesPage });
