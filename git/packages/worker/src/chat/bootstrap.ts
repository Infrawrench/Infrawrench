/**
 * A chat that builds a project from a description: what the new-repository
 * page's "Start with an agent" stores on the chat (`git_chats.bootstrap`),
 * the repository's description and the chat's first message made from it.
 * What the model is told about it is `prompts.ts` `bootstrapSystemPrompt`.
 *
 * The settings hold the brief, the stack, the deploy targets by id and the
 * T3 Code environment and model for the threads the chat starts. They hold
 * no secret: a deploy target is named with the *names* of the CI secrets it
 * reads, and a value is never asked for, here or by the chat.
 */
import {
  type DeployTarget,
  type RepositoryBootstrap,
  deployTarget,
} from "@infrawrench/git-contract";
import type { GitChatBootstrap } from "@infrawrench/server-core/db/schema";

// TODO: preselect the deploy targets from the providers connected to the
// person's Infrawrench workspace. The forge does not read them today, so the
// form starts with none chosen.

/** The request's fields as the chat keeps them. */
export const bootstrapSettings = (payload: RepositoryBootstrap): GitChatBootstrap => {
  const stack = payload.stack?.trim() ?? "";
  const hosting = payload.hosting?.enabled
    ? {
        enabled: true as const,
        runtime: payload.hosting.runtime ?? ("auto" as const),
        database: payload.hosting.database !== false,
        hyperdrive: payload.hosting.hyperdrive ?? payload.hosting.database !== false,
        previewProtection: payload.hosting.previewProtection ?? ("auto" as const),
      }
    : undefined;
  return {
    brief: payload.brief.trim(),
    stack: stack === "" ? null : stack,
    license: payload.license ?? null,
    // Each once, in the order the list has them.
    targets: [...new Set(payload.targets ?? [])],
    ...(hosting !== undefined ? { hosting } : {}),
    t3EnvironmentId: payload.t3EnvironmentId ?? null,
    t3Model: payload.t3EnvironmentId === undefined ? null : (payload.t3Model ?? null),
  };
};

/** The targets a chat was given, by the list's own entries. An id the list has dropped is left out. */
export const targetsOf = (bootstrap: Pick<GitChatBootstrap, "targets">): DeployTarget[] =>
  bootstrap.targets.flatMap((id) => deployTarget(id) ?? []);

const DESCRIPTION_MAX = 350;

/** A repository's description from the brief: its first line, cut to what a description may be. */
export const descriptionFromBrief = (brief: string): string => {
  const line =
    brief
      .trim()
      .split("\n")
      .find((each) => each.trim() !== "")
      ?.trim() ?? "";
  return line.length > DESCRIPTION_MAX ? `${line.slice(0, DESCRIPTION_MAX - 1)}…` : line;
};

/**
 * The chat's first message, as the person would have written it: the brief
 * and what they chose, in plain lines (a person's message is shown as text,
 * not as Markdown). The system prompt holds the same settings, so the
 * chat still has them when this message is far up the conversation.
 */
export const bootstrapFirstMessage = (repository: string, bootstrap: GitChatBootstrap): string => {
  const targets = targetsOf(bootstrap);
  const hosting = bootstrap.hosting;
  const hostingLine = hosting?.enabled
    ? `Host on Ombud (one-click deploy & branch previews): enabled (runtime=${hosting.runtime}, database=${hosting.database ? (hosting.hyperdrive ? "neon+hyperdrive" : "neon") : "none"}, previews=${hosting.previewProtection})`
    : null;
  return [
    `Build this project in ${repository}.`,
    "",
    bootstrap.brief,
    "",
    `Stack: ${bootstrap.stack ?? "your choice"}`,
    `Licence: ${bootstrap.license ?? "none"}`,
    `Deploy targets: ${targets.length === 0 ? "none" : targets.map((target) => target.name).join(", ")}`,
    ...(hostingLine !== null ? [hostingLine] : []),
    "",
    "Tell me the stack and the plan, then start on the scaffold.",
  ].join("\n");
};
