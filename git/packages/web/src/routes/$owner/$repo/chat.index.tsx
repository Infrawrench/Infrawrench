import { createFileRoute } from "@tanstack/react-router";
import { ChatPage } from "../../../features/chat/ChatPage";

export const Route = createFileRoute("/$owner/$repo/chat/")({ component: ChatPage });
