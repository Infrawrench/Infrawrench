import { defineMockHandlers, notFound, unprocessable } from "../define";
import { accessTo, findRepository, gitOf, requireUser } from "../db";
import {
  addChat,
  availabilityFor,
  chatsOf,
  findChat,
  newChatId,
  removeChat,
  toChat,
  toChatSummary,
} from "../chats-data";

/** The caller's chat, or the 404 the API answers for anyone else's. */
const chatOf = (params: { owner: string; repo: string; chatId: string }) => {
  const user = requireUser();
  const repo = findRepository(params.owner, params.repo);
  const chat = findChat(user.id, repo, params.chatId);
  if (chat === null) throw notFound("No such chat");
  return chat;
};

export default defineMockHandlers({
  chats: {
    list: ({ params }) => {
      const user = requireUser();
      const repo = findRepository(params.owner, params.repo);
      return {
        chats: chatsOf(user.id, repo).slice(0, 50).map(toChatSummary),
        availability: availabilityFor(repo),
      };
    },
    create: ({ params, payload }) => {
      const user = requireUser();
      const repo = findRepository(params.owner, params.repo);
      const ref = payload.ref ?? repo.defaultBranch;
      const branches = repo.fixture === null ? {} : gitOf(repo).branches;
      if (payload.ref !== undefined && branches[ref] === undefined) {
        throw unprocessable(`There is no branch called ${ref}`, "ref_not_found");
      }
      const now = new Date().toISOString();
      const chat = addChat({
        id: newChatId(),
        userId: user.id,
        repositoryId: repo.id,
        title: payload.title ?? "New chat",
        ref,
        status: "idle",
        container: false,
        autonomy: "ask",
        autonomyNote: null,
        costMicros: 0,
        createdAt: now,
        updatedAt: now,
        items: [],
      });
      return toChatSummary(chat);
    },
    get: ({ params }) => toChat(chatOf(params)),
    update: ({ params, payload }) => {
      const chat = chatOf(params);
      chat.title = payload.title;
      chat.updatedAt = new Date().toISOString();
      return toChatSummary(chat);
    },
    setAutonomy: ({ params, payload }) => {
      const chat = chatOf(params);
      if (payload.autonomy === "full") {
        const repo = findRepository(params.owner, params.repo);
        if (!["write", "admin"].includes(accessTo(repo))) {
          throw unprocessable(
            "Autonomous mode needs write access to this repository",
            "autonomy_needs_write",
          );
        }
      }
      chat.autonomy = payload.autonomy;
      chat.autonomyNote = null;
      return toChatSummary(chat);
    },
    remove: ({ params }) => {
      removeChat(chatOf(params));
      return { removed: true };
    },
    stopContainer: ({ params }) => {
      const chat = chatOf(params);
      chat.container = false;
      return toChatSummary(chat);
    },
  },
});
