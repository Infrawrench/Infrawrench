/**
 * One turn of a chat over the wire. A turn is not in the JSON client: it is
 * `POST` to the contract's `chatTurnPath`, and a 200 answer streams NDJSON,
 * one `ChatTurnEvent` a line, until `done` or `error`. A refusal before the
 * stream starts is ordinary JSON, `{ error, code? }`, with its status.
 */
import {
  chatTurnPath,
  type ChatTurnEvent,
  type ChatTurnRequest,
  type RepoRef,
} from "@infrawrench/git-contract";

/** The most a message may be, in characters: the contract's `CHAT_MESSAGE_MAX_CHARS` (a test holds the two together). */
export const MESSAGE_MAX_CHARS = 20_000;

/** Sends a turn and answers the response, whose body is the stream. */
export type ChatTurnTransport = (
  repo: RepoRef,
  chatId: string,
  request: ChatTurnRequest,
  signal: AbortSignal,
) => Promise<Response>;

const overTheWire: ChatTurnTransport = (repo, chatId, request, signal) =>
  fetch(chatTurnPath(repo, chatId), {
    method: "POST",
    credentials: "same-origin",
    headers: { accept: "application/x-ndjson", "content-type": "application/json" },
    body: JSON.stringify(request),
    signal,
  });

let transport: ChatTurnTransport = overTheWire;

/** The dev mock's hook, and nothing else's: answers turns in the browser. */
export function setChatTurnTransport(next: ChatTurnTransport): void {
  transport = next;
}

/** A turn refused before it started: the server's sentence, its status and code. */
export class ChatTurnError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "ChatTurnError";
    this.status = status;
    this.code = code;
  }
}

async function refusalOf(response: Response): Promise<ChatTurnError> {
  let body: { error?: unknown; code?: unknown } = {};
  try {
    body = (await response.json()) as typeof body;
  } catch {
    // Not JSON: the status says it.
  }
  const message =
    typeof body.error === "string" && body.error !== ""
      ? body.error
      : `The chat could not answer (${response.status})`;
  return new ChatTurnError(
    response.status,
    message,
    typeof body.code === "string" ? body.code : undefined,
  );
}

/**
 * Splits text that arrives in pieces into whole lines. `push` answers the
 * lines a piece completed; `end` the last one, when the text did not end
 * with a newline.
 */
export function lineSplitter(): { push: (piece: string) => string[]; end: () => string[] } {
  let pending = "";
  return {
    push(piece) {
      pending += piece;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      return lines;
    },
    end() {
      const rest = pending;
      pending = "";
      return rest.trim() === "" ? [] : [rest];
    },
  };
}

const EVENT_TYPES: ReadonlySet<string> = new Set([
  "text",
  "tool",
  "tool_output",
  "tool_result",
  "approval",
  "autonomy",
  "container",
  "done",
  "error",
]);

/** One line of the stream as an event, or null for a blank line or one this page does not know. */
export function parseTurnEvent(line: string): ChatTurnEvent | null {
  const text = line.trim();
  if (text === "") return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const type = (value as { type?: unknown }).type;
  return typeof type === "string" && EVENT_TYPES.has(type) ? (value as ChatTurnEvent) : null;
}

/** Reads a turn's NDJSON body to its end, calling `onEvent` for each event as it arrives. */
export async function readTurnStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: ChatTurnEvent) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const lines = lineSplitter();
  const emit = (each: ReadonlyArray<string>) => {
    for (const line of each) {
      const event = parseTurnEvent(line);
      if (event !== null) onEvent(event);
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    emit(lines.push(decoder.decode(value, { stream: true })));
  }
  emit(lines.push(decoder.decode()));
  emit(lines.end());
}

/**
 * Sends a turn. Resolves once the server has answered: with the stream to
 * read, or throws a {@link ChatTurnError} when it refused before starting.
 */
export async function sendTurn(
  repo: RepoRef,
  chatId: string,
  request: ChatTurnRequest,
  signal: AbortSignal,
): Promise<ReadableStream<Uint8Array>> {
  let response: Response;
  try {
    response = await transport(repo, chatId, request, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ChatTurnError(0, "The server could not be reached");
  }
  if (!response.ok) throw await refusalOf(response);
  if (response.body === null) throw new ChatTurnError(response.status, "The answer was empty");
  return response.body;
}
