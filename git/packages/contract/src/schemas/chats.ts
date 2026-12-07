/**
 * Chatting with a repository: a person's conversations with a model that
 * reads the code with their credential, may run commands in a short-lived
 * container, and can open and drive branch pages. The worker's `chat/`
 * holds the mechanism; `git/README.md` ("Chat") the product.
 *
 * What a chat shows is a list of {@link ChatItem}s made from the stored
 * conversation: the model's thinking and the tools' full answers stay on
 * the server, and a tool call is shown by its name, a short summary of
 * what it was asked and how it went.
 */
import { Schema } from "effect";
import { IsoDateTime } from "./common";

export const CHAT_STATUSES = ["idle", "running", "awaiting_approval"] as const;
export type ChatStatus = (typeof CHAT_STATUSES)[number];

/**
 * How a tool call went. `pending` is the one call the chat waits on the
 * person for, and the only one an approval or a decline may name; `queued`
 * has not run yet (it comes after the call that waits, in the same answer);
 * `declined` is a call they turned down.
 */
/**
 * Who decides on a call that changes the forge. `ask`: the person, each time
 * (what a chat starts in). `full`: nobody; it runs at once, on the chat's own
 * repository and within the chat's limits.
 */
export const CHAT_AUTONOMIES = ["ask", "full"] as const;
export type ChatAutonomy = (typeof CHAT_AUTONOMIES)[number];

/**
 * What bounds a chat in `full`, here so the page can say them where the
 * person turns the mode on: what the chat may have cost (in millionths of a
 * dollar) and how many branch pages it may have an agent at work on at once.
 * At either, the chat goes back to `ask`.
 */
export const CHAT_AUTONOMOUS_BUDGET_MICROS = 10_000_000;
export const CHAT_AUTONOMOUS_AGENT_PAGES = 4;

export const CHAT_TOOL_STATES = ["ok", "error", "pending", "queued", "declined"] as const;
export type ChatToolState = (typeof CHAT_TOOL_STATES)[number];

export const ChatItem = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user"), text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("assistant"), text: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("tool"),
    id: Schema.String,
    name: Schema.String,
    title: Schema.String,
    /** What the model asked for, as JSON, shortened. */
    input: Schema.String,
    state: Schema.Literals(CHAT_TOOL_STATES),
    /** The answer's first lines, or why it failed. Null until the call has run. */
    summary: Schema.NullOr(Schema.String),
    /** A tool that changes something on the forge, which the person approves first unless the chat is autonomous. */
    acts: Schema.Boolean,
    /** The call changed something and ran with nobody asked: the chat was autonomous. */
    auto: Schema.Boolean,
    /** Why a `pending` call waits for the person although the chat is autonomous. Null otherwise. */
    reason: Schema.NullOr(Schema.String),
  }),
]).annotate({ identifier: "ChatItem" });
export type ChatItem = typeof ChatItem.Type;

/** What the chat may do for the person asking, and why not when it may not. */
export const ChatAvailability = Schema.Struct({
  chat: Schema.Boolean,
  /** Why chatting is not available. Null when it is. */
  reason: Schema.NullOr(Schema.String),
  container: Schema.Boolean.annotate({
    description:
      "Whether a chat here can start a container to run commands in: a signed-in person with write access, while the deployment has containers.",
  }),
  containerReason: Schema.NullOr(Schema.String),
}).annotate({ identifier: "ChatAvailability" });
export type ChatAvailability = typeof ChatAvailability.Type;

export const ChatSummary = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  ref: Schema.String.annotate({ description: "The branch the chat reads by default." }),
  status: Schema.Literals(CHAT_STATUSES),
  container: Schema.Boolean.annotate({ description: "The chat has a container running." }),
  autonomy: Schema.Literals(CHAT_AUTONOMIES).annotate({
    description:
      "`ask`: every call that changes the forge waits for the person. `full`: it runs at once, on this repository and within the chat's limits.",
  }),
  autonomyNote: Schema.NullOr(Schema.String).annotate({
    description:
      "Why the chat went back to `ask` by itself (a limit was reached), until the person sets the mode again.",
  }),
  costMicros: Schema.Int.annotate({
    description: "What the chat has cost, in millionths of a dollar.",
  }),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
}).annotate({ identifier: "ChatSummary" });
export type ChatSummary = typeof ChatSummary.Type;

export const Chat = Schema.Struct({
  ...ChatSummary.fields,
  items: Schema.Array(ChatItem),
}).annotate({ identifier: "Chat" });
export type Chat = typeof Chat.Type;

export const ChatCreate = Schema.Struct({
  ref: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255)).annotate({
      description: "The branch to read by default. The default branch when omitted.",
    }),
  ),
  title: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))),
}).annotate({ identifier: "ChatCreate" });
export type ChatCreate = typeof ChatCreate.Type;

export const ChatUpdate = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
}).annotate({ identifier: "ChatUpdate" });
export type ChatUpdate = typeof ChatUpdate.Type;

export const ChatAutonomySet = Schema.Struct({
  autonomy: Schema.Literals(CHAT_AUTONOMIES),
}).annotate({ identifier: "ChatAutonomySet" });
export type ChatAutonomySet = typeof ChatAutonomySet.Type;

/** The most a message to the chat may be, in characters. */
export const CHAT_MESSAGE_MAX_CHARS = 20_000;

/** A model a chat can answer with: its API id, and what the picker shows. */
export interface ChatModelOption {
  readonly id: string;
  readonly label: string;
  readonly description: string;
}

/** The models a turn may ask for, the default first. */
export const CHAT_MODELS = [
  {
    id: "claude-opus-5-5",
    label: "Claude Opus 5.5",
    description: "The most careful reader of a codebase",
  },
  {
    id: "claude-sonnet-5-5",
    label: "Claude Sonnet 5.5",
    description: "Faster, for everyday questions",
  },
  {
    id: "claude-haiku-5-5",
    label: "Claude Haiku 5.5",
    description: "Fastest and cheapest, for quick lookups",
  },
] as const satisfies ReadonlyArray<ChatModelOption>;
export type ChatModelId = (typeof CHAT_MODELS)[number]["id"];
export const DEFAULT_CHAT_MODEL: ChatModelId = "claude-opus-5-5";

/** How hard the model thinks before it answers, least first. */
export const CHAT_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type ChatEffort = (typeof CHAT_EFFORTS)[number];
export const DEFAULT_CHAT_EFFORT: ChatEffort = "medium";

export const isChatModel = (value: unknown): value is ChatModelId =>
  CHAT_MODELS.some((model) => model.id === value);
export const isChatEffort = (value: unknown): value is ChatEffort =>
  (CHAT_EFFORTS as ReadonlyArray<unknown>).includes(value);

/** The model and effort a turn answers with; each defaults when left out. */
export interface ChatTurnOptions {
  readonly model?: ChatModelId;
  readonly effort?: ChatEffort;
}

/**
 * What `POST` to {@link chatTurnPath} takes: a message, or the person's
 * answer to the tool call the chat is waiting on, with the model to answer.
 */
export type ChatTurnRequest = ChatTurnOptions &
  (
    | { readonly message: string }
    | { readonly approve: string }
    | { readonly decline: string; readonly reason?: string }
  );

/**
 * One line of a turn's answer (`application/x-ndjson`), in the order things
 * happened. `text` comes in pieces as the model writes; a turn always ends
 * with `done` or `error`.
 */
export type ChatTurnEvent =
  | { readonly type: "text"; readonly delta: string }
  | {
      readonly type: "tool";
      readonly id: string;
      readonly name: string;
      readonly title: string;
      readonly input: string;
      readonly acts: boolean;
      /** The call changes something and runs with nobody asked: the chat is autonomous. */
      readonly auto?: boolean;
    }
  | {
      /** What a running call printed since the last piece (a command's output), for watching it. */
      readonly type: "tool_output";
      readonly id: string;
      readonly chunk: string;
    }
  | {
      readonly type: "tool_result";
      readonly id: string;
      readonly state: "ok" | "error" | "declined";
      readonly summary: string;
    }
  | {
      readonly type: "approval";
      readonly id: string;
      readonly name: string;
      readonly title: string;
      readonly input: string;
      /** Why it waits for the person although the chat is autonomous. */
      readonly reason?: string;
    }
  | {
      /** The chat's mode changed under the turn: a limit put it back to `ask`. */
      readonly type: "autonomy";
      readonly autonomy: ChatAutonomy;
      readonly reason: string | null;
    }
  | { readonly type: "container"; readonly running: boolean }
  | { readonly type: "done"; readonly status: ChatStatus; readonly costMicros: number }
  | { readonly type: "error"; readonly message: string };
