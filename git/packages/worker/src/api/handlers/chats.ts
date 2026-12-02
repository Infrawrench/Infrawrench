/**
 * A person's chats with a repository (`chats` group). Every endpoint reads
 * the chat by its id, the caller and the repository together (`chat/store.ts`),
 * so a chat is found by nobody but who started it. A turn of the
 * conversation streams and is not here: `chat/route.ts`.
 */
import { HttpApiBuilder } from "effect/http-api";
import { GitApi, notFound, unprocessable } from "@infrawrench/git-contract";
import { CHAT_LIMITS, chatAvailability } from "../../chat/policy";
import { sandboxFor } from "../../chat/sandbox";
import {
  type ChatKey,
  type ChatRow,
  createChat,
  deleteChat,
  getChat,
  listChats,
  loadMessages,
  renameChat,
} from "../../chat/store";
import { chatSummary, chatView } from "../../chat/views";
import { type RepoCx, repoOp } from "../context";

/** A signed-in person: `RequiresUser` has let nobody else through. */
const keyOf = (cx: RepoCx, chatId: string): ChatKey => ({
  id: chatId,
  userId: cx.userId!,
  repositoryId: cx.repo.repository.id,
});

const live = (cx: RepoCx, row: ChatRow): boolean =>
  sandboxFor({ env: cx.env, limits: CHAT_LIMITS.container }).live(row);

export const ChatsHandlers = HttpApiBuilder.group(GitApi, "chats", (handlers) =>
  handlers
    .handle(
      "list",
      repoOp(async (cx) => {
        const [rows, availability] = await Promise.all([
          listChats(cx.userId!, cx.repo.repository.id, CHAT_LIMITS.chatsPerRepository),
          chatAvailability(cx.env, cx.principal, cx.repo, cx.access),
        ]);
        return {
          chats: rows.map((row) => chatSummary(row, live(cx, row))),
          availability: {
            chat: availability.chat.ok,
            reason: availability.chat.ok ? null : availability.chat.reason,
            container: availability.container.ok,
            containerReason: availability.container.ok ? null : availability.container.reason,
          },
        };
      }),
    )
    .handle(
      "create",
      repoOp(async (cx, { payload }) => {
        const availability = await chatAvailability(cx.env, cx.principal, cx.repo, cx.access);
        if (!availability.chat.ok)
          throw unprocessable(availability.chat.reason, "chat_unavailable");
        // A branch that does not exist is refused now, not on the first message.
        const resolved = await cx.git.resolveRef(payload.ref);
        const row = await createChat(
          {
            repositoryId: cx.repo.repository.id,
            userId: cx.userId!,
            title: payload.title ?? "New chat",
            ref: payload.ref ?? resolved.name,
          },
          CHAT_LIMITS.chatsPerRepository,
        );
        return chatSummary(row, false);
      }),
    )
    .handle(
      "get",
      repoOp(async (cx, { params }) => {
        const row = await getChat(keyOf(cx, params.chatId));
        if (!row) throw notFound("No such chat");
        return chatView(row, live(cx, row), await loadMessages(row.id));
      }),
    )
    .handle(
      "update",
      repoOp(async (cx, { params, payload }) => {
        const row = await renameChat(keyOf(cx, params.chatId), payload.title.trim());
        if (!row) throw notFound("No such chat");
        return chatSummary(row, live(cx, row));
      }),
    )
    .handle(
      "remove",
      repoOp(async (cx, { params }) => {
        const key = keyOf(cx, params.chatId);
        const row = await getChat(key);
        if (!row) throw notFound("No such chat");
        if (row.sandboxCommit !== null && cx.env.CHAT_SANDBOX) {
          await sandboxFor({ env: cx.env, limits: CHAT_LIMITS.container })
            .stop(row)
            .catch(() => undefined);
        }
        return { removed: await deleteChat(key) };
      }),
    )
    .handle(
      "stopContainer",
      repoOp(async (cx, { params }) => {
        const key = keyOf(cx, params.chatId);
        const row = await getChat(key);
        if (!row) throw notFound("No such chat");
        if (row.sandboxCommit !== null && cx.env.CHAT_SANDBOX) {
          await sandboxFor({ env: cx.env, limits: CHAT_LIMITS.container }).stop(row);
        }
        const after = (await getChat(key)) ?? row;
        return chatSummary(after, false);
      }),
    ),
);
