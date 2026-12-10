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
 *
 * A chat that opens a branch page, or hands one to an agent, watches it:
 * what then happens to the page (a {@link ChatEvent}) reaches the chat as a
 * report from the forge, and starts a turn of it when nobody is there.
 */
import { Schema } from "effect";
import {
  BOOTSTRAP_BRIEF_MAX_CHARS,
  BOOTSTRAP_STACK_MAX_CHARS,
  DEPLOY_TARGET_IDS,
  REPOSITORY_LICENSE_IDS,
} from "../bootstrap";
import { IsoDateTime, Visibility } from "./common";
import { NewRepoHostingConfig } from "./hosting";
import { Repository } from "./repository";
import { T3ModelChoice } from "./review";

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

/** What can happen to a branch page a chat watches. */
export const CHAT_EVENT_KINDS = [
  "version_pushed",
  "checks_finished",
  "review_done",
  "deploy_steps_added",
  "ready_for_review",
  "merged",
  "closed",
] as const;
export type ChatEventKind = (typeof CHAT_EVENT_KINDS)[number];

/**
 * Something that happened to a branch page a chat watches, as the forge
 * reported it to the chat. Beyond the page's name it holds numbers and flags
 * only, and the chat's model is told it in words code made
 * ({@link chatEventSummary}): the title is for the person reading the chat.
 */
export const ChatEvent = Schema.Struct({
  kind: Schema.Literals(CHAT_EVENT_KINDS),
  at: IsoDateTime,
  page: Schema.Struct({
    repository: Schema.String.annotate({ description: "`owner/name`." }),
    key: Schema.String.annotate({
      description: "The page's key: what the branch endpoints take as `branch`.",
    }),
    number: Schema.Int,
    title: Schema.String,
  }),
  version: Schema.optionalKey(
    Schema.Int.annotate({ description: "`version_pushed`: the version's number." }),
  ),
  passed: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "`checks_finished`: every check on the head passed." }),
  ),
  failed: Schema.optionalKey(
    Schema.Int.annotate({ description: "`checks_finished`: the checks that failed." }),
  ),
  errored: Schema.optionalKey(
    Schema.Int.annotate({
      description: "`checks_finished`: the checks that did not finish (cancelled, not run).",
    }),
  ),
  mustFix: Schema.optionalKey(
    Schema.Int.annotate({ description: "`review_done`: the page's open must-fix findings." }),
  ),
  shouldFix: Schema.optionalKey(Schema.Int),
  notes: Schema.optionalKey(Schema.Int),
  deployStepsTotal: Schema.optionalKey(
    Schema.Int.annotate({
      description: "`deploy_steps_added`: total before-merging steps on the page.",
    }),
  ),
  deployStepsDone: Schema.optionalKey(
    Schema.Int.annotate({
      description: "`deploy_steps_added`: before-merging steps already ticked off.",
    }),
  ),
}).annotate({ identifier: "ChatEvent" });
export type ChatEvent = typeof ChatEvent.Type;

const counted = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

/**
 * What an event says happened, in words: `version 3 was pushed`, `its checks
 * failed (2 failed)`. Made from the event's kind and numbers alone, so it is
 * the same sentence for the person and for the model.
 */
export const chatEventSummary = (event: ChatEvent): string => {
  switch (event.kind) {
    case "version_pushed":
      return event.version === undefined
        ? "a new version was pushed"
        : `version ${event.version} was pushed`;
    case "checks_finished": {
      if (event.passed === true) return "its checks passed";
      const parts = [
        ...((event.failed ?? 0) > 0 ? [`${event.failed} failed`] : []),
        ...((event.errored ?? 0) > 0 ? [`${event.errored} did not finish`] : []),
      ];
      return parts.length === 0 ? "its checks failed" : `its checks failed (${parts.join(", ")})`;
    }
    case "review_done":
      return `a review of it finished: ${[
        `${event.mustFix ?? 0} must-fix`,
        `${event.shouldFix ?? 0} should-fix`,
        counted(event.notes ?? 0, "note"),
      ].join(", ")} open`;
    case "deploy_steps_added": {
      const total = event.deployStepsTotal ?? 0;
      const done = event.deployStepsDone ?? 0;
      const remaining = Math.max(0, total - done);
      return remaining > 0
        ? `${counted(remaining, "before-merging step")} remaining (${done} of ${total} done)`
        : "its before-merging steps were updated";
    }
    case "ready_for_review":
      return "it was marked ready for review";
    case "merged":
      return "it was merged";
    case "closed":
      return "it was closed without merging";
  }
};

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
  Schema.Struct({
    kind: Schema.Literal("events").annotate({
      description:
        "What the forge reported to the chat about the pages it watches: not the person speaking.",
    }),
    events: Schema.Array(ChatEvent),
    woke: Schema.Boolean.annotate({
      description:
        "True when the forge started the turn itself for these events; false when they went with a turn the person sent.",
    }),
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
  wakeAt: Schema.NullOr(IsoDateTime).annotate({
    description:
      "When the chat's next turn starts by itself, for what happened to a page it watches. Null when none is owed.",
  }),
}).annotate({ identifier: "ChatSummary" });
export type ChatSummary = typeof ChatSummary.Type;

export const Chat = Schema.Struct({
  ...ChatSummary.fields,
  items: Schema.Array(ChatItem),
  watching: Schema.Int.annotate({
    description:
      "The open branch pages the chat watches: the ones it opened or handed to an agent. What happens to one starts a turn of the chat by itself.",
  }),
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

/**
 * Starts a repository with an agent: the repository's fields, then what the
 * chat that builds it is given. `brief` is the one thing it cannot do
 * without.
 */
export const RepositoryBootstrap = Schema.Struct({
  owner: Schema.String.annotate({
    description:
      "The namespace to create it in: the caller's own, or an organisation's they hold `git:write` in.",
  }),
  name: Schema.String,
  description: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(350)).annotate({
      description: "The repository's description. The brief's first line when omitted.",
    }),
  ),
  visibility: Visibility,
  brief: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(BOOTSTRAP_BRIEF_MAX_CHARS),
  ).annotate({
    description: "What to build, in the person's words. It is the README's first text too.",
  }),
  stack: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(BOOTSTRAP_STACK_MAX_CHARS)).annotate({
      description:
        "A language or stack (`Go`, `Rust + Axum`). When given it is what the project is built with; omitted, the chat picks.",
    }),
  ),
  license: Schema.optionalKey(
    Schema.Literals(REPOSITORY_LICENSE_IDS).annotate({ description: "An SPDX id." }),
  ),
  targets: Schema.optionalKey(
    Schema.Array(Schema.Literals(DEPLOY_TARGET_IDS))
      .check(Schema.isMaxLength(DEPLOY_TARGET_IDS.length))
      .annotate({ description: "Where it is to be deployed (`DEPLOY_TARGETS`)." }),
  ),
  autonomy: Schema.optionalKey(
    Schema.Literals(CHAT_AUTONOMIES).annotate({
      description:
        "`full` (the default here): the chat opens pages, instructs agents and merges without asking. `ask`: each of those waits for the person.",
    }),
  ),
  t3EnvironmentId: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)).annotate({
      description: "One of the caller's connected T3 Code environments: its threads run there.",
    }),
  ),
  t3Model: Schema.optionalKey(
    T3ModelChoice.annotate({ description: "With `t3EnvironmentId`: the model its threads run." }),
  ),
  hosting: Schema.optionalKey(NewRepoHostingConfig),
}).annotate({ identifier: "RepositoryBootstrap" });
export type RepositoryBootstrap = typeof RepositoryBootstrap.Type;

export const RepositoryBootstrapped = Schema.Struct({
  repository: Repository,
  chat: ChatSummary,
  message: Schema.String.annotate({
    description:
      "The chat's first message, made from the request: send it as the chat's first turn (`chatTurnPath`).",
  }),
}).annotate({ identifier: "RepositoryBootstrapped" });
export type RepositoryBootstrapped = typeof RepositoryBootstrapped.Type;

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
  | {
      /** What the forge had queued for the chat, told to the model with this turn. */
      readonly type: "events";
      readonly events: ReadonlyArray<ChatEvent>;
    }
  | { readonly type: "container"; readonly running: boolean }
  | { readonly type: "done"; readonly status: ChatStatus; readonly costMicros: number }
  | { readonly type: "error"; readonly message: string };
