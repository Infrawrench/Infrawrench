/**
 * What an agent machine is told. Three texts:
 *
 * - {@link AGENT_MACHINE_SYSTEM}: how the agent behaves in every message,
 *   the same for every machine (the host keeps it on its agent definition).
 * - {@link firstMessage}: what a new machine starts with. A machine is made
 *   again whenever its branch has work after the last one was destroyed, so
 *   this always carries everything a fresh sandbox needs: where the branch
 *   is, how to clone and push it, and how to keep reviewers informed.
 * - {@link followUpMessage}: instructions that arrive while a machine is
 *   still there.
 *
 * Nothing here holds a credential. The sandbox reads the forge token from
 * `$INFRAWRENCH_GIT_TOKEN`, where the host's secret store put a placeholder
 * for it, and every command sends it in a request header toward the forge,
 * which is where the host substitutes the value.
 */
import {
  GIT_WORK_AGENT_NAME,
  GIT_WORK_TOKEN_ENV,
  gitWorkAnswerCommand,
  gitWorkReviewerSteps,
  type GitWorkAddress,
} from "@infrawrench/client-core";

import type { GitInstructionSource } from "../../db/schema.js";
import type { GitWork } from "../agent-work.js";

export const AGENT_MACHINE_SYSTEM = [
  "You are a coding agent working alone on one branch of a Git repository on the Infrawrench Git forge. Nobody is watching the session: what you push and what you record on the branch's page is all anyone sees.",
  "",
  "- Do the work you are asked for on that branch, and nothing else. Keep changes focused on the ask.",
  "- Run the project's own checks (build, tests, linters) before you push, when the sandbox can run them.",
  "- Commit in small steps with clear messages, and push early and often.",
  "- Record what you do and why as traces on the branch's page, as the first message describes.",
  "- When you cannot do something, or decide not to, say so in a trace instead of guessing.",
  "- Your sandbox is destroyed when you have had nothing to do for a few minutes, and a new one is made when there is more work. Anything that is not pushed is lost, so never leave work only in the sandbox.",
  `- The forge credential in \`$${GIT_WORK_TOKEN_ENV}\` is a placeholder that only works in a request header sent to the forge. Do not print it, write it to a file in the repository, or send it anywhere else.`,
].join("\n");

/** One instruction, as a message quotes it. */
export interface MachineInstruction {
  readonly id: string;
  readonly source: GitInstructionSource;
  readonly body: string;
}

const SOURCE_LABEL: Record<GitInstructionSource, string> = {
  review_comment: "a reviewer's comment",
  finding: "a review finding",
  text: "a reviewer",
  conflict: "merge conflicts",
  ci_failure: "failing checks",
};

/** POSIX single-quote `value` as one shell word. */
const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

const addressOf = (work: GitWork, machineId: string): GitWorkAddress => ({
  forgeOrigin: work.forgeOrigin,
  owner: work.owner,
  repo: work.repo,
  key: work.key,
  branch: work.branch,
  sessionId: machineId,
});

/** The instructions a message hands over, already marked delivered. Lines of markdown. */
function instructionLines(
  work: GitWork,
  machineId: string,
  instructions: readonly MachineInstruction[],
): string[] {
  const address = addressOf(work, machineId);
  const lines: string[] = [
    "These were sent to you and are already marked delivered. For each one: make the change it asks for, or decide it should not be made and record why in a trace; then mark it answered before you push.",
    "",
  ];
  for (const instruction of instructions) {
    lines.push(
      `### Instruction \`${instruction.id}\` (${SOURCE_LABEL[instruction.source] ?? "a reviewer"})`,
      "",
      instruction.body.trim() || "(no text)",
      "",
      "```sh",
      gitWorkAnswerCommand(address, instruction.id),
      "```",
      "",
    );
  }
  return lines;
}

export interface FirstMessageInput {
  readonly work: GitWork;
  /** The machine's id: what its trace entries are recorded under. */
  readonly machineId: string;
  /**
   * Whether this machine is the first to work on the ask. When it is not,
   * the branch already holds earlier work and the ask is only context.
   */
  readonly launch: boolean;
  readonly instructions: readonly MachineInstruction[];
}

/** What a new machine starts with. */
export function firstMessage(input: FirstMessageInput): string {
  const { work, machineId, launch, instructions } = input;
  const branchWord = /^[A-Za-z0-9._/-]+$/.test(work.branch) ? work.branch : shellQuote(work.branch);
  const ask = work.body.trim();
  const lines: string[] = [
    `You are working on the branch \`${work.branch}\` of ${work.owner}/${work.repo} on the Infrawrench Git forge. Its page: ${work.pageUrl}`,
    "",
    "## Set up",
    "",
    "The sandbox is new and holds nothing of the repository yet. Clone the branch first:",
    "",
    "```sh",
    `git config --global user.name ${shellQuote(GIT_WORK_AGENT_NAME)}`,
    "git config --global user.email 'agent@users.noreply.infrawrench.com'",
    `git config --global ${shellQuote(`http.${work.forgeOrigin}/.extraHeader`)} "Authorization: Bearer $${GIT_WORK_TOKEN_ENV}"`,
    `git clone --branch ${branchWord} ${shellQuote(work.cloneUrl)} /workspace/repo`,
    "cd /workspace/repo",
    "```",
    "",
    `\`$${GIT_WORK_TOKEN_ENV}\` is already set. It works only in a request header sent to ${new URL(work.forgeOrigin).host}, which is how the commands here use it.`,
    "",
    "## The ask",
    "",
    `### ${work.title.trim() || "(untitled)"}`,
    "",
    ask || "(The branch page has no description: the title is the ask.)",
    "",
  ];
  if (!launch) {
    lines.push(
      "An earlier session already worked on this ask and its work is on the branch. Read the branch's history before changing anything, and continue from it: do not start over.",
      "",
    );
  }
  lines.push(
    "## Where the work goes",
    "",
    `- Commit your work and push it to \`${work.branch}\` on origin: \`git push origin ${branchWord}\`. Every push becomes a version that reviewers read at ${work.pageUrl}.`,
    "- Your credential pushes this branch only. Pushing another branch or a tag, or deleting this branch, is refused.",
    "",
    "## Keeping reviewers informed",
    "",
    `Every call below authenticates with the token in \`$${GIT_WORK_TOKEN_ENV}\`.`,
    "",
    ...gitWorkReviewerSteps(addressOf(work, machineId)),
  );
  if (instructions.length > 0) {
    lines.push(
      "",
      launch ? "## Instructions waiting for you" : "## What to do now",
      "",
      ...instructionLines(work, machineId, instructions),
    );
  }
  return lines.join("\n").trimEnd();
}

/** The ask, sent again to a machine that is still there (the page was asked to try again). */
export function askAgainMessage(work: GitWork): string {
  const ask = work.body.trim();
  return [
    `You are asked to work on the branch \`${work.branch}\` again. The ask, as it stands now:`,
    "",
    `### ${work.title.trim() || "(untitled)"}`,
    "",
    ask || "(The branch page has no description: the title is the ask.)",
    "",
    "Fetch the branch first: it may have moved since you last looked.",
  ].join("\n");
}

/** Instructions for a machine that is still there. */
export function followUpMessage(
  work: GitWork,
  machineId: string,
  instructions: readonly MachineInstruction[],
): string {
  return [
    `New instructions for the branch \`${work.branch}\`. Fetch the branch first: it may have moved since you last looked.`,
    "",
    ...instructionLines(work, machineId, instructions),
  ]
    .join("\n")
    .trimEnd();
}
