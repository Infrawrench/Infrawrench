/**
 * Who may chat with a repository, who pays, on what model, and the limits.
 *
 * **Who pays.** A chat draws on an organisation's AI spend pool (server-core
 * `billing/ai-usage.ts`), the one review agents and the app's AI chat use,
 * and its usage is metered with theirs (`git/billing.ts`,
 * `GIT_CHAT_USAGE_PREFIX`). Which organisation depends on who is asking: a
 * person with `write` on the repository is one of the people its
 * organisation pays for, so the repository's own (`runsInOrganization`);
 * anyone else (a reader of a public repository) chats on the organisation
 * their own namespace is connected to, so a stranger can never spend a
 * repository owner's pool. With neither, there is no chat. A signed-out
 * visitor has nobody to bill and gets none.
 *
 * **The container** is for people with `write` only: it runs whatever the
 * model types, for minutes, on Cloudflare's machines, and the repository's
 * organisation is who answers for that.
 */
import { isAnthropicConfigured } from "@infrawrench/server-core/anthropic-client";
import {
  CHAT_AUTONOMOUS_AGENT_PAGES,
  CHAT_AUTONOMOUS_BUDGET_MICROS,
  DEFAULT_CHAT_MODEL,
} from "@infrawrench/git-contract";
import type { Principal } from "../auth/principal";
import { type RepoAccess, hasAccess } from "../auth/access";
import { type RepositoryWithOwner, runsInOrganization } from "../db/repositories";
import { personalWorkspaceOrganization } from "./store";
import type { Env } from "../env";

/** The model a turn talks to when it names none (the person picks one per message). */
export const CHAT_MODEL = DEFAULT_CHAT_MODEL;

export interface ChatLimits {
  /** A turn still holding the lease this long after it took it is taken to be dead. */
  readonly leaseMs: number;
  /** Model calls in one turn of the conversation. */
  readonly maxStepsPerTurn: number;
  readonly maxOutputTokensPerStep: number;
  /** One model call. */
  readonly stepTimeoutMs: number;
  /** What one turn may cost, in millionths of a dollar as billed. */
  readonly turnBudgetMicros: number;
  /** What is held from the pool while a turn runs. */
  readonly reserveMicros: number;
  /** What one chat may cost in all. */
  readonly chatBudgetMicros: number;
  /**
   * What a chat may have cost and still act with nobody asked (`full`,
   * `autonomy.ts`). At it, the chat goes back to asking before each change.
   */
  readonly autonomousBudgetMicros: number;
  /** Branch pages with an agent at work that a `full` chat may have open at once. */
  readonly autonomousAgentPages: number;
  /** Turns one person may start in a day, across every repository. */
  readonly turnsPerDay: number;
  /**
   * Turns the forge may start in a day in one person's chats, for what
   * happened to the pages they watch (`wake.ts`). Counted apart from the
   * person's own, so their agents never use up their messages. Past it a
   * chat waits an hour and tries again.
   */
  readonly wakesPerDay: number;
  /** How long a turn the forge started may run: it runs in a queue consumer, which is not given forever. */
  readonly wakeDeadlineMs: number;
  /** Characters of one tool result the model is shown. More is cut, and it is told. */
  readonly toolResultChars: number;
  /** Messages kept in a chat. Past it the chat is full and a new one is started. */
  readonly maxMessages: number;
  /** Chats one person keeps on one repository; the oldest goes past it. */
  readonly chatsPerRepository: number;
  readonly container: ContainerLimits;
}

export interface ContainerLimits {
  /** How long a container may live in all, from its start. Then it is stopped, whatever it is doing. */
  readonly lifetimeMs: number;
  /** Stopped this long after nothing asked it anything. */
  readonly idleMs: number;
  /** Containers one person may have running at once. */
  readonly perPersonRunning: number;
  /** Containers one person may start in a day. */
  readonly perPersonPerDay: number;
  /** One command's longest run, in seconds, and its default. */
  readonly commandMaxSeconds: number;
  readonly commandDefaultSeconds: number;
  /** Characters of a command's output kept (the end of it, where errors are). */
  readonly outputChars: number;
  /** The largest file the model may write into the container. */
  readonly writeFileBytes: number;
  /** The machine: Cloudflare's instance type. */
  readonly instance: string;
}

export const CHAT_LIMITS: ChatLimits = {
  leaseMs: 16 * 60_000,
  maxStepsPerTurn: 40,
  maxOutputTokensPerStep: 16_000,
  stepTimeoutMs: 3 * 60_000,
  turnBudgetMicros: 3_000_000,
  reserveMicros: 500_000,
  chatBudgetMicros: 25_000_000,
  autonomousBudgetMicros: CHAT_AUTONOMOUS_BUDGET_MICROS,
  autonomousAgentPages: CHAT_AUTONOMOUS_AGENT_PAGES,
  turnsPerDay: 200,
  wakesPerDay: 300,
  wakeDeadlineMs: 10 * 60_000,
  toolResultChars: 30_000,
  maxMessages: 400,
  chatsPerRepository: 50,
  container: {
    lifetimeMs: 30 * 60_000,
    idleMs: 10 * 60_000,
    perPersonRunning: 2,
    perPersonPerDay: 20,
    commandMaxSeconds: 300,
    commandDefaultSeconds: 120,
    outputChars: 20_000,
    writeFileBytes: 1024 * 1024,
    instance: "standard-1",
  },
};

/** What marks a usage row as a chat's: `git-chat:` and the repository's id (server-core `git/billing.ts`). */
export const chatUsageSource = (repositoryId: string): string => `git-chat:${repositoryId}`;

export const CHAT_NEEDS_SIGN_IN = "Sign in to chat with this repository";
export const CHAT_NOT_CONFIGURED = "Chat is not set up on this server";
export const CHAT_NEEDS_ORGANISATION =
  "Chat runs on an organisation's AI allowance. Connect your own namespace to an organisation in Settings > Profile to chat with repositories you cannot write to";
export const CHAT_REPO_NEEDS_ORGANISATION =
  "Chat runs on an organisation's AI allowance. Choose one for this repository's owner in Settings > Profile";
export const CONTAINER_NEEDS_WRITE = "A container needs write access to this repository";
export const CONTAINER_NOT_CONFIGURED = "Containers are not set up on this server";
export const AUTONOMY_NEEDS_WRITE = "Autonomous mode needs write access to this repository";
export const SPEND_CAP_REACHED =
  "The organisation has reached its monthly AI spend cap. An administrator can raise it under Settings > AI Chat in the Infrawrench app, or it resets when the month starts";

export type Payer =
  | { readonly ok: true; readonly organizationId: string }
  | { readonly ok: false; readonly reason: string };

export interface Availability {
  readonly chat: Payer;
  readonly container: { readonly ok: true } | { readonly ok: false; readonly reason: string };
}

/** The signed-in person behind a principal, when a person is who asks. */
export const personOf = (principal: Principal): string | null =>
  principal.kind === "user" ? principal.userId : null;

/**
 * Who pays for a chat on a repository made in `namespace` by someone who may
 * write there: what {@link chatAvailability} answers a writer, asked before
 * the repository exists (starting one with an agent).
 */
export const chatPayerIn = async (
  namespace: { readonly organizationId: string | null; readonly userId: string | null },
  deps: {
    readonly configured?: boolean;
    readonly ownWorkspace?: (userId: string) => Promise<string | null>;
  } = {},
): Promise<Payer> => {
  if (!(deps.configured ?? isAnthropicConfigured())) {
    return { ok: false, reason: CHAT_NOT_CONFIGURED };
  }
  const organizationId =
    namespace.organizationId ??
    (namespace.userId === null
      ? null
      : await (deps.ownWorkspace ?? personalWorkspaceOrganization)(namespace.userId));
  return organizationId === null
    ? { ok: false, reason: CHAT_REPO_NEEDS_ORGANISATION }
    : { ok: true, organizationId };
};

/**
 * What a person may do with a chat on this repository. `access` is
 * `repoAccess` for them now.
 */
export const chatAvailability = async (
  env: Env,
  principal: Principal,
  repo: RepositoryWithOwner,
  access: RepoAccess,
  deps: {
    readonly configured?: boolean;
    readonly ownWorkspace?: (userId: string) => Promise<string | null>;
  } = {},
): Promise<Availability> => {
  const configured = deps.configured ?? isAnthropicConfigured();
  const userId = personOf(principal);
  const noContainer = (reason: string) => ({ ok: false as const, reason });
  if (userId === null || !hasAccess(access, "read")) {
    return {
      chat: { ok: false, reason: CHAT_NEEDS_SIGN_IN },
      container: noContainer(CONTAINER_NEEDS_WRITE),
    };
  }
  if (!configured) {
    return {
      chat: { ok: false, reason: CHAT_NOT_CONFIGURED },
      container: noContainer(CHAT_NOT_CONFIGURED),
    };
  }
  const writes = hasAccess(access, "write");
  let chat: Payer;
  if (writes) {
    const organizationId = runsInOrganization(repo.owner);
    chat =
      organizationId === null
        ? { ok: false, reason: CHAT_REPO_NEEDS_ORGANISATION }
        : { ok: true, organizationId };
  } else {
    const organizationId = await (deps.ownWorkspace ?? personalWorkspaceOrganization)(userId);
    chat =
      organizationId === null
        ? { ok: false, reason: CHAT_NEEDS_ORGANISATION }
        : { ok: true, organizationId };
  }
  const container = !chat.ok
    ? noContainer(chat.reason)
    : !writes
      ? noContainer(CONTAINER_NEEDS_WRITE)
      : env.CHAT_SANDBOX
        ? ({ ok: true } as const)
        : noContainer(CONTAINER_NOT_CONFIGURED);
  return { chat, container };
};
