/**
 * A chat's container, from the front Worker's side: who may start one, the
 * limits, and filling it with the code.
 *
 * The container's own Durable Object (`./sandbox-do.ts`) only runs what it
 * is told. Everything that decides is here, called by the chat's tools with
 * the turn's context: the person has `write` (`policy.ts`), is under their
 * running and daily counts, and the chat under its own; the commit comes
 * from resolving a branch through the API as the person; and the code goes
 * in as the archive of that commit, streamed from the repository's Durable
 * Object straight into `tar` in the container, so nothing that could
 * authenticate is ever inside.
 */
import type { DurableObjectNamespace } from "@cloudflare/workers-types/index";
import { repoClient } from "../repo/do/client";
import type { Env } from "../env";
import type { ContainerLimits } from "./policy";
import type { ChatSandboxDO, CommandResult, OutputListener } from "./sandbox-do";
import { type ChatRow, clearContainer, containerCounts, markContainer } from "./store";

/** Containers one chat may start in its life. */
export const CONTAINERS_PER_CHAT = 5;

type Stub = Pick<ChatSandboxDO, "prepare" | "run" | "writeFile" | "stop" | "status">;

export interface SandboxDeps {
  readonly env: Env;
  readonly limits: ContainerLimits;
  readonly now?: () => number;
  /** The container's object. Tests pass a fake. */
  readonly stub?: (chatId: string) => Stub;
  /** The commit's archive as a gzipped tar. Tests pass a fake. */
  readonly archive?: (
    repositoryId: string,
    commit: string,
  ) => Promise<ReadableStream<Uint8Array> | null>;
}

const stubOf = (namespace: DurableObjectNamespace, chatId: string): Stub =>
  namespace.get(namespace.idFromName(chatId)) as unknown as Stub;

const archiveOf =
  (env: Env) =>
  async (repositoryId: string, commit: string): Promise<ReadableStream<Uint8Array> | null> => {
    const response = await repoClient(env, repositoryId).archive(commit, "repo");
    if (!response.ok || !response.body) return null;
    return response.body as ReadableStream<Uint8Array>;
  };

export class SandboxRefusal extends Error {
  override readonly name = "SandboxRefusal";
}

export const sandboxFor = (deps: SandboxDeps) => {
  const now = deps.now ?? Date.now;
  const stub = (chatId: string): Stub => {
    if (deps.stub) return deps.stub(chatId);
    if (!deps.env.CHAT_SANDBOX)
      throw new SandboxRefusal("Containers are not set up on this server");
    return stubOf(deps.env.CHAT_SANDBOX, chatId);
  };
  const { limits } = deps;

  /** Whether the chat's container is still within its life, by the row. */
  const live = (chat: ChatRow): boolean =>
    chat.sandboxCommit !== null &&
    chat.sandboxStartedAt !== null &&
    now() - chat.sandboxStartedAt.getTime() < limits.lifetimeMs;

  return {
    live,

    /** Starts a container for `chat` filled with `commit`, replacing one it has. */
    async start(chat: ChatRow, commit: string): Promise<{ readonly endsAt: Date }> {
      if (chat.sandboxStarts >= CONTAINERS_PER_CHAT) {
        throw new SandboxRefusal(
          `This chat has started ${CONTAINERS_PER_CHAT} containers, its limit. Start a new chat to get another.`,
        );
      }
      const at = now();
      const counts = await containerCounts(
        chat.userId,
        new Date(at - limits.lifetimeMs),
        new Date(at - 24 * 60 * 60_000),
      );
      const others = counts.running - (live(chat) ? 1 : 0);
      if (others >= limits.perPersonRunning) {
        throw new SandboxRefusal(
          `You have ${others} containers running in other chats, the most at once. Stop one (the chat's container menu) or wait for it to end.`,
        );
      }
      if (counts.today >= limits.perPersonPerDay) {
        throw new SandboxRefusal(
          `You have started ${counts.today} containers in the last day, the limit. Try again later.`,
        );
      }
      const archive = await (deps.archive ?? archiveOf(deps.env))(chat.repositoryId, commit);
      if (!archive) throw new SandboxRefusal("The commit could not be read.");
      const deadline = at + limits.lifetimeMs;
      // Marked first, so a container that starts and then fails to fill still counts.
      await markContainer(chat.id, commit, new Date(at));
      const prepared = await stub(chat.id).prepare(archive as never, {
        deadline,
        idleMs: limits.idleMs,
        instance: limits.instance,
      });
      if (!prepared.ok) {
        await stub(chat.id)
          .stop()
          .catch(() => undefined);
        await clearContainer(chat.id);
        throw new SandboxRefusal(`The container did not start: ${prepared.message}`);
      }
      return { endsAt: new Date(deadline) };
    },

    /** Runs `command`, handing its output to `onOutput` as it is printed. */
    async run(
      chat: ChatRow,
      command: string,
      seconds: number,
      onOutput?: OutputListener,
    ): Promise<CommandResult> {
      if (!live(chat)) {
        throw new SandboxRefusal("This chat has no container running. Call start_container first.");
      }
      const left = Math.floor(
        (chat.sandboxStartedAt!.getTime() + limits.lifetimeMs - now()) / 1000,
      );
      const bounded = Math.max(1, Math.min(seconds, limits.commandMaxSeconds, left));
      const result = await stub(chat.id).run(command, bounded, limits.outputChars, onOutput);
      if (result.exitCode === -1 && result.bytes === 0 && result.output === "") {
        // The object's container is gone (stopped for idleness, or its deadline).
        await clearContainer(chat.id);
        throw new SandboxRefusal(
          "The container has stopped (it stops after a while with nothing to do). Call start_container to get a fresh one.",
        );
      }
      return result;
    },

    async writeFile(chat: ChatRow, path: string, content: string): Promise<void> {
      if (!live(chat)) {
        throw new SandboxRefusal("This chat has no container running. Call start_container first.");
      }
      const written = await stub(chat.id).writeFile(path, content);
      if (!written.ok) throw new SandboxRefusal(`Writing the file failed: ${written.message}`);
    },

    async stop(chat: Pick<ChatRow, "id">): Promise<void> {
      try {
        await stub(chat.id).stop();
      } finally {
        await clearContainer(chat.id);
      }
    },
  };
};

export type Sandbox = ReturnType<typeof sandboxFor>;

/**
 * A path the model gave for a file in the container, made relative to the
 * workspace. Refuses one that climbs out of it.
 */
export const workspacePath = (path: string): string | null => {
  const trimmed = path
    .trim()
    .replace(/^\/workspace\/?/, "")
    .replace(/^\.\//, "");
  if (trimmed === "" || trimmed.startsWith("/")) return null;
  const parts = trimmed.split("/");
  if (parts.some((part) => part === ".." || part === "")) return null;
  return trimmed;
};
