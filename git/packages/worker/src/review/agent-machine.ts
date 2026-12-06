/**
 * Agent machines: a branch's agent that the app runs by itself, in a
 * sandbox it makes in the organisation's connected account
 * (`agents.startMachine`, `agents.stopMachine`, `agents.startWork` with
 * `machine`).
 *
 * The forge starts nothing and calls nobody. It writes two things, on rows
 * the app's `git-agent-machines` pass reads, and the pass does the rest
 * (server-core's `git/agent-machines/`):
 *
 * - **The page's agent link**, kind `infrawrench`, with `machine` and a
 *   fresh `machineAsk` in its refs and no `sessionId`. That is what makes
 *   the page one a machine works on. A new `machineAsk` is how a page is
 *   asked again: the pass starts a machine for it even though the last one
 *   failed or was stopped.
 * - **`stop_requested_at`** on the page's machine, when a person stops it.
 *
 * Everything else about a machine is read ({@link machineOf}): the app's
 * rows are the state, and the page shows them.
 *
 * Who may ask: a signed-in person with `write` (the endpoints' gates). A
 * machine spends the organisation's money, so neither an API key nor a CI
 * job's token starts one, and the machine's own credential (a job token
 * bound to its branch) reaches no endpoint of the `agents` group at all
 * (`api/middleware.ts` `JOB_GROUPS`). {@link personOnly} says so again.
 *
 * Instructions need nothing here: `deliverInstructions` has no sender for
 * `infrawrench`, so a machine's stay `queued`, and the pass takes them from
 * there, marks them delivered and sends them to the sandbox.
 */
import { isGitJobTokenRef } from "@infrawrench/client-core";
import { type AgentMachine, forbidden, unprocessable } from "@infrawrench/git-contract";
import {
  type AgentMachineView,
  agentMachineForPage,
  agentMachinesOffered,
  requestAgentMachineStop,
} from "@infrawrench/server-core/git/agent-machines/state";
import {
  GIT_AGENT_MACHINE_ASK_REF,
  GIT_AGENT_MACHINE_REF,
  INFRAWRENCH_AGENT_DISPLAY_NAME,
} from "@infrawrench/server-core/git/agent-work";
import type { Cx, RepoCx } from "../api/context";
import { newId } from "../db/client";
import type { PullRequestWithThread } from "../db/pulls";
import { type AgentLinkRow, getAgentLink, setAgentLink } from "../db/review";

/**
 * The refs that make a link a machine's. Only this module writes them:
 * what a client sends of them is dropped (`agent-connect.ts`), or naming an
 * agent would be a way to start a machine without the gates above.
 */
export const MACHINE_REFS: readonly string[] = [GIT_AGENT_MACHINE_REF, GIT_AGENT_MACHINE_ASK_REF];

/** Whether the link names an agent the app runs on an agent machine. */
export const isMachineLink = (
  link: Pick<AgentLinkRow, "kind" | "externalRefs"> | null | undefined,
): boolean =>
  link != null && link.kind === "infrawrench" && link.externalRefs[GIT_AGENT_MACHINE_REF] === "1";

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());

/** A machine as the API answers it. */
export const machineView = (view: AgentMachineView): AgentMachine => ({
  id: view.id,
  activity: view.activity,
  host: view.host,
  session: view.session,
  outcome: view.outcome,
  reason: view.reason,
  startedAt: view.startedAt.toISOString(),
  destroyAt: iso(view.destroyAt),
  finishedAt: iso(view.finishedAt),
  costMinor: view.costMinor,
  currency: view.currency,
  stopRequested: view.stopRequested,
});

/** The page's machine, for a link that is a machine's. Null for any other, and before the first is made. */
export const machineOf = async (link: AgentLinkRow): Promise<AgentMachine | null> => {
  if (!isMachineLink(link)) return null;
  const view = await agentMachineForPage(link.pullRequestId);
  return view === null ? null : machineView(view);
};

const personOnly = (cx: RepoCx): string => {
  if (cx.principal.kind !== "user" || cx.userId === null) {
    throw forbidden("A signed-in person starts and stops an agent machine");
  }
  return cx.userId;
};

/**
 * Whether the viewer may run this repository's work on an agent machine:
 * a signed-in person who can push, in a repository of an organisation that
 * turned machines on. For the buttons; the endpoints ask again.
 */
export const mayUseAgentMachines = async (
  cx: Pick<Cx, "principal" | "userId">,
  organizationId: string | null,
  canPush: boolean,
): Promise<boolean> => {
  if (!canPush || organizationId === null) return false;
  if (cx.principal.kind !== "user" || cx.userId === null) return false;
  return agentMachinesOffered(organizationId);
};

/**
 * The organisation whose machines this repository's branches run on, or the
 * 422 that says there are none. Asked before a branch is made
 * (`agents.startWork`), and again when the machine is named.
 */
export const machineOrganization = async (cx: RepoCx): Promise<string> => {
  personOnly(cx);
  const organizationId = cx.repo.owner.organizationId;
  if (organizationId === null) {
    throw unprocessable(
      "Agent machines run in an organisation. This repository is a person's: choose another agent",
      "agent_machines_unavailable",
    );
  }
  if (!(await agentMachinesOffered(organizationId))) {
    throw unprocessable(
      "This organisation has not turned agent machines on",
      "agent_machines_unavailable",
    );
  }
  return organizationId;
};

/** Refuses a page no machine can work on: closed, a fork's, or with no branch to push. */
const workablePage = (cx: RepoCx, found: PullRequestWithThread): void => {
  const { pull } = found;
  if (found.thread.state !== "open") {
    throw unprocessable("This branch page is not open: there is no work to do");
  }
  // A fork's branch is the fork's: a machine's credential is for this repository.
  if (pull.headRepositoryId !== cx.repo.repository.id) {
    throw unprocessable("This branch is a fork's: ask on the fork");
  }
  if (!pull.headRefExists) {
    throw unprocessable("This branch page's branch is gone: there is nothing to work on");
  }
  // The machine pushes with a job token bound to the branch, which names fewer branches than Git does.
  if (
    pull.headRef === cx.repo.repository.defaultBranch ||
    !isGitJobTokenRef(`refs/heads/${pull.headRef}`)
  ) {
    throw unprocessable("An agent machine cannot work on a branch with this name");
  }
};

/**
 * Name an agent machine as the page's agent and ask it to work, or ask it
 * again. Replaces whatever agent the page named. The pass makes the machine.
 */
export const startAgentMachine = async (
  cx: RepoCx,
  found: PullRequestWithThread,
): Promise<AgentLinkRow> => {
  const userId = personOnly(cx);
  workablePage(cx, found);
  const organizationId = await machineOrganization(cx);
  return setAgentLink({
    pullRequestId: found.pull.issueId,
    repositoryId: found.pull.repositoryId,
    kind: "infrawrench",
    displayName: INFRAWRENCH_AGENT_DISPLAY_NAME,
    externalRefs: {
      [GIT_AGENT_MACHINE_REF]: "1",
      // A new ask every time: the pass works for an ask it has not seen.
      [GIT_AGENT_MACHINE_ASK_REF]: newId(),
      organizationId,
    },
    t3EnvironmentId: null,
    connectedByUserId: userId,
  });
};

/**
 * Ask for the page's machine to be stopped. The link stays as it is: the
 * pass destroys the machine and leaves the page alone until a person asks
 * again. A page with no machine running is answered as it is.
 */
export const stopAgentMachine = async (
  cx: RepoCx,
  found: PullRequestWithThread,
): Promise<AgentLinkRow> => {
  personOnly(cx);
  const link = await getAgentLink(found.pull.issueId);
  if (link === null || !isMachineLink(link)) {
    throw unprocessable("This branch's agent does not run on an agent machine");
  }
  await requestAgentMachineStop(found.pull.issueId);
  return link;
};
