import { createFileRoute } from "@tanstack/react-router";
import { ChatPage } from "../../../features/chat/ChatPage";

function ChatPageRoute() {
  const { chatId } = Route.useParams();
  return <ChatPage chatId={chatId} />;
}

export const Route = createFileRoute("/$owner/$repo/chat/$chatId")({ component: ChatPageRoute });
