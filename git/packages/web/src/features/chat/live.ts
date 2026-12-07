/**
 * The turn a chat is answering, outside React: a turn outlives the page that
 * sent it (the first message is sent from `/chat` and read on `/chat/:id`),
 * so its state is kept here by chat id and read with `useLiveTurn`.
 *
 * While a turn streams, `items` is the whole conversation as it grows. Once
 * it ends the chat is read again, and `items` goes back to null so the stored
 * conversation shows.
 *
 * A turn this page did not send has no stream to read: one the forge starts
 * for what happened to a page the chat watches runs in a queue consumer, and
 * one sent from another window streams there. The page follows those by
 * reading the chat again, as often as {@link followEvery} says, and shows
 * the conversation as it is stored, a step at a time.
 */
import { useSyncExternalStore } from "react";
import type { Chat, ChatStatus, ChatTurnRequest, RepoRef } from "@infrawrench/git-contract";
import { invalidate, queries, queryClient } from "../../api/queries";
import { applyEvent, itemsForRequest, type ViewItem } from "./items";
import { ChatTurnError, readTurnStream, sendTurn } from "./turn";

export interface LiveTurn {
  readonly running: boolean;
  /** The conversation while a turn adds to it; null shows the stored one. */
  readonly items: ReadonlyArray<ViewItem> | null;
  /** What the last turn ended with, shown until the next is sent. */
  readonly error: string | null;
  /** Whether the chat's container runs, once a turn has said; null leaves it to the chat. */
  readonly container: boolean | null;
  readonly status: ChatStatus | null;
  readonly costMicros: number | null;
}

const IDLE: LiveTurn = {
  running: false,
  items: null,
  error: null,
  container: null,
  status: null,
  costMicros: null,
};

const turns = new Map<string, LiveTurn>();
const controllers = new Map<string, AbortController>();
const listeners = new Set<() => void>();

const read = (chatId: string): LiveTurn => turns.get(chatId) ?? IDLE;

function write(chatId: string, change: (turn: LiveTurn) => LiveTurn): void {
  turns.set(chatId, change(read(chatId)));
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The live state of a chat's turn. */
export function useLiveTurn(chatId: string | undefined): LiveTurn {
  return useSyncExternalStore(
    subscribe,
    () => (chatId === undefined ? IDLE : read(chatId)),
    () => IDLE,
  );
}

/** How often a chat whose turn runs elsewhere is read again. */
export const FOLLOW_RUNNING_MS = 2000;
/** How often a chat that is owed a turn of the forge's is read again: it starts within the burst's wait. */
export const FOLLOW_OWED_MS = 3000;
/** How often an idle chat that watches open pages is read again, to see a turn the forge starts. */
export const FOLLOW_WATCHING_MS = 15_000;

/**
 * How long until the chat is read again, or false when nothing can change
 * it but this page: while it streams a turn of its own (`sending`), and for
 * a chat that is idle and watches nothing.
 */
export function followEvery(
  chat: Pick<Chat, "status" | "wakeAt" | "watching"> | undefined,
  sending: boolean,
): number | false {
  if (chat === undefined || sending) return false;
  if (chat.status === "running") return FOLLOW_RUNNING_MS;
  if (chat.status === "awaiting_approval") return false;
  if (chat.wakeAt !== null) return FOLLOW_OWED_MS;
  return chat.watching > 0 ? FOLLOW_WATCHING_MS : false;
}

/** The request the page reads a chat with, so the turn refreshes the same query. */
export const chatRequest = (repo: RepoRef, chatId: string) => ({
  params: { owner: repo.owner, repo: repo.repo, chatId },
});

/** Reads the chat and the list again, then shows the stored conversation. */
async function settle(repo: RepoRef, chatId: string): Promise<void> {
  try {
    await queryClient.refetchQueries({
      queryKey: queries.chats.get(chatRequest(repo, chatId)).queryKey,
    });
  } finally {
    void invalidate("chats", "list");
    write(chatId, (turn) =>
      turn.running
        ? turn
        : { ...turn, items: null, container: null, status: null, costMicros: null },
    );
  }
}

/**
 * Sends a turn. Resolves true once the server has started answering, false
 * when it refused (the reason is the turn's `error`); the answer then streams
 * on its own.
 */
export async function startTurn(
  repo: RepoRef,
  chatId: string,
  request: ChatTurnRequest,
  stored: ReadonlyArray<ViewItem>,
): Promise<boolean> {
  if (read(chatId).running) return false;
  const controller = new AbortController();
  controllers.set(chatId, controller);
  write(chatId, () => ({ ...IDLE, running: true, items: itemsForRequest(stored, request) }));

  let body: ReadableStream<Uint8Array>;
  try {
    body = await sendTurn(repo, chatId, request, controller.signal);
  } catch (error) {
    controllers.delete(chatId);
    write(chatId, () => ({
      ...IDLE,
      error: controller.signal.aborted
        ? null
        : error instanceof ChatTurnError
          ? error.message
          : "The chat could not answer",
    }));
    return false;
  }

  void (async () => {
    let ended = false;
    try {
      await readTurnStream(body, (event) => {
        write(chatId, (turn) => {
          const items = applyEvent(turn.items ?? stored, event);
          switch (event.type) {
            case "autonomy":
              // A limit put the chat back to asking: the header shows it at once.
              queryClient.setQueryData<Chat>(
                queries.chats.get(chatRequest(repo, chatId)).queryKey,
                (current) =>
                  current === undefined
                    ? current
                    : { ...current, autonomy: event.autonomy, autonomyNote: event.reason },
              );
              return { ...turn, items };
            case "container":
              return { ...turn, items, container: event.running };
            case "done":
              ended = true;
              return {
                ...turn,
                items,
                running: false,
                status: event.status,
                costMicros: event.costMicros,
              };
            case "error":
              ended = true;
              return { ...turn, items, running: false, error: event.message };
            default:
              return { ...turn, items };
          }
        });
      });
      if (!ended && !controller.signal.aborted) {
        write(chatId, (turn) => ({
          ...turn,
          running: false,
          error: "The answer stopped before it finished",
        }));
      }
    } catch {
      write(chatId, (turn) => ({
        ...turn,
        running: false,
        error: controller.signal.aborted ? null : "The answer stopped before it finished",
      }));
    } finally {
      controllers.delete(chatId);
      if (read(chatId).running) write(chatId, (turn) => ({ ...turn, running: false }));
      await settle(repo, chatId);
    }
  })();
  return true;
}

/** Stops reading the turn being answered. */
export function stopTurn(chatId: string): void {
  controllers.get(chatId)?.abort();
}

/** Forgets a removed chat's turn. */
export function forgetTurn(chatId: string): void {
  controllers.get(chatId)?.abort();
  controllers.delete(chatId);
  turns.delete(chatId);
  for (const listener of listeners) listener();
}
