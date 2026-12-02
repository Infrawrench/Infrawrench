/**
 * A person's chats with a repository (`/api/repos/:owner/:repo/chats`).
 * Every endpoint is the signed-in person's own: a chat is listed, read and
 * removed only by who started it, and only while they can read the
 * repository. A turn of the conversation is not here: it streams, and is
 * `POST` to {@link chatTurnPath}, served beside the API by the worker's
 * `chat/route.ts` under the same rules.
 */
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { RequiredAccess, RequiresUser, SuccessDescription } from "../http/annotations";
import { Authentication, RepositoryAccess } from "../http/auth";
import { NotFound, UnprocessableEntity } from "../http/errors";
import { Chat, ChatAvailability, ChatCreate, ChatSummary, ChatUpdate } from "../schemas/chats";
import { RepoParams } from "../schemas/common";

const ChatParams = { ...RepoParams, chatId: Schema.String } as const;

export class ChatsGroup extends HttpApiGroup.make("chats")
  .add(
    HttpApiEndpoint.get("list", "/chats", {
      params: RepoParams,
      success: Schema.Struct({
        chats: Schema.Array(ChatSummary),
        availability: ChatAvailability,
      }),
    })
      .annotate(RequiredAccess, "read")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Your chats with a repository")
      .annotate(
        OpenApi.Description,
        "The caller's own chats, the most recently used first (at most 50), and whether they may chat here and start a container.",
      )
      .annotate(SuccessDescription, "Chats and availability"),
    HttpApiEndpoint.post("create", "/chats", {
      params: RepoParams,
      payload: ChatCreate,
      success: ChatSummary,
      error: UnprocessableEntity,
    })
      .annotate(RequiredAccess, "read")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Start a chat")
      .annotate(
        OpenApi.Description,
        "422 `chat_unavailable` when chatting is not available to the caller here (see `list`'s `availability`), `ref_not_found` for a branch that does not exist.",
      )
      .annotate(SuccessDescription, "The new chat"),
    HttpApiEndpoint.get("get", "/chats/:chatId", {
      params: ChatParams,
      success: Chat,
      error: NotFound,
    })
      .annotate(RequiredAccess, "read")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "A chat and its conversation")
      .annotate(SuccessDescription, "The chat"),
    HttpApiEndpoint.patch("update", "/chats/:chatId", {
      params: ChatParams,
      payload: ChatUpdate,
      success: ChatSummary,
      error: NotFound,
    })
      .annotate(RequiredAccess, "read")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Rename a chat")
      .annotate(SuccessDescription, "The chat"),
    HttpApiEndpoint.delete("remove", "/chats/:chatId", {
      params: ChatParams,
      success: Schema.Struct({ removed: Schema.Boolean }),
      error: NotFound,
    })
      .annotate(RequiredAccess, "read")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Remove a chat")
      .annotate(
        OpenApi.Description,
        "Removes the chat and its conversation, and stops its container. What it did on the forge (a branch page it opened) stays.",
      )
      .annotate(SuccessDescription, "Removed"),
    HttpApiEndpoint.post("stopContainer", "/chats/:chatId/container/stop", {
      params: ChatParams,
      success: ChatSummary,
      error: NotFound,
    })
      .annotate(RequiredAccess, "read")
      .annotate(RequiresUser, true)
      .annotate(OpenApi.Summary, "Stop a chat's container")
      .annotate(
        OpenApi.Description,
        "Stops the container and throws away what was in it. The chat goes on; it can start another.",
      )
      .annotate(SuccessDescription, "The chat"),
  )
  .prefix("/api/repos/:owner/:repo")
  .middleware(RepositoryAccess)
  .middleware(Authentication)
  .annotate(OpenApi.Title, "Chats") {}
