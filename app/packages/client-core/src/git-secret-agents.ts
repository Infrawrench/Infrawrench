/**
 * What an agent working on a branch is told about secret files, worded once
 * for every place that tells it: the forge's MCP tools (`get_branch`,
 * `start_work`), the handoff a T3 Code thread is launched with, and the
 * agent skill. Paths and instructions only, never contents.
 */

/** A secret file as an agent is told of it. */
export interface AgentSecretFile {
  readonly path: string;
  readonly mode: "file" | "structured";
  /** Whether the person the agent works for can read it, so the agent's checkout can. */
  readonly readable: boolean;
}

export const GIT_SECRET_AGENT_RULES: readonly string[] = [
  "You may read and edit these files in your checkout.",
  'Never put a value from them into a trace entry (asks, steps, decisions, evidence, doubts), a finding, an instruction answer, a commit message, a branch title or description, or command output you record. Refer to a secret by its path and key name, for example "changed `database.password` in `config/prod.yaml`".',
  "Never print one in a command whose output you record as evidence.",
  "Never copy one into a file that is not secret.",
];

/** One sentence on setting up the checkout's filter. */
export const GIT_SECRET_AGENT_SETUP =
  "This repository has secret files: run `infrawrench git secret install` after checking it out, so they are readable in your checkout and are uploaded when you push.";

/** The handoff text about a branch's secret files: empty when it has none. */
export function gitSecretAgentHandoff(files: readonly AgentSecretFile[]): string {
  if (files.length === 0) return "";
  const listed = files
    .slice(0, 100)
    .map(
      (file) =>
        `- \`${file.path}\` (${file.mode === "file" ? "whole file" : "structured: keys visible, values secret"}${file.readable ? "" : ", not readable by you: it stays a pointer"})`,
    );
  if (files.length > 100) listed.push(`- and ${files.length - 100} more`);
  return [
    "## Secret files",
    "",
    GIT_SECRET_AGENT_SETUP,
    "",
    ...listed,
    "",
    ...GIT_SECRET_AGENT_RULES.map((rule) => `- ${rule}`),
  ].join("\n");
}
