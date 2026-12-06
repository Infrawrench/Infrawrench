/**
 * What an agent working on a branch of git.infrawrench.com is told about
 * keeping reviewers informed: how to record traces and how to read, take
 * and answer instructions through the forge's API. One text for every way
 * the app starts such an agent (a session on a VM the person opened, and a
 * machine the app runs by itself), so they follow the same rules.
 *
 * Every command authenticates with the token in
 * `$INFRAWRENCH_GIT_TOKEN` as a Bearer header, which is also how a sandbox
 * that only holds a placeholder for it can make them.
 */

/**
 * Agent machines: the limits an organisation's settings are held to, and
 * how long a machine with nothing to do is kept in case more work arrives.
 * One definition for the app's API, its form and the forge's page.
 */
export const GIT_AGENT_MACHINE_LIMITS = {
  /** The most machines an organisation may run at once. */
  maxMachines: 20,
  defaultMachines: 3,
  /** A machine's spend limit, in US cents. Below the smallest a machine stops before it has cloned anything. */
  minCostCents: 100,
  maxCostCents: 1_000_000,
  /** Minutes an idle machine is kept before it is destroyed. */
  idleMinutes: 5,
} as const;

/** The environment variable the agent's process gets its forge token in. */
export const GIT_WORK_TOKEN_ENV = "INFRAWRENCH_GIT_TOKEN";
/** How the agent names itself to the forge's trace and instruction endpoints. */
export const GIT_WORK_AGENT_KIND = "infrawrench";
/** The name the branch page shows for it. */
export const GIT_WORK_AGENT_NAME = "Infrawrench agent";

/**
 * One path segment of a forge API URL. `encodeURIComponent` leaves `'`
 * alone, and these URLs sit inside single quotes in the prompt's commands.
 */
export const gitForgePathSegment = (value: string): string =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

export interface GitWorkAddress {
  /** The forge's origin, without a trailing slash. */
  readonly forgeOrigin: string;
  /** The namespace's and the repository's names on the forge. */
  readonly owner: string;
  readonly repo: string;
  /** The branch page's key (`git-branch-key.ts`): what names the page in the forge's API. */
  readonly key: string;
  /** The branch, short. */
  readonly branch: string;
  /** What the agent's trace entries are recorded under. */
  readonly sessionId: string;
}

/** The forge API addresses an agent's commands use. */
export function gitWorkApi(address: GitWorkAddress): {
  readonly repository: string;
  readonly instructions: string;
} {
  const origin = address.forgeOrigin.replace(/\/+$/, "");
  const repository = `${origin}/api/repos/${gitForgePathSegment(address.owner)}/${gitForgePathSegment(address.repo)}`;
  return {
    repository,
    instructions: `${repository}/branches/${gitForgePathSegment(address.key)}/instructions`,
  };
}

/** `-H "Authorization: Bearer $INFRAWRENCH_GIT_TOKEN"`, as the commands write it. */
export const GIT_WORK_AUTH_HEADER = `-H "Authorization: Bearer $${GIT_WORK_TOKEN_ENV}"`;
const JSON_HEADER = `-H 'Content-Type: application/json'`;

/** The command that marks one instruction answered. `id` may be a placeholder. */
export function gitWorkAnswerCommand(address: GitWorkAddress, id: string): string {
  return `curl -fsS -X PUT ${GIT_WORK_AUTH_HEADER} ${JSON_HEADER} '${gitWorkApi(address).instructions}/${id}/answered' --data '{}'`;
}

/**
 * The numbered steps: record a trace, read the queued instructions, mark
 * one delivered, mark one answered, then push. Lines of markdown.
 */
export function gitWorkReviewerSteps(address: GitWorkAddress): string[] {
  const api = gitWorkApi(address);
  const agent = JSON.stringify({
    kind: GIT_WORK_AGENT_KIND,
    name: GIT_WORK_AGENT_NAME,
    sessionRef: address.sessionId,
  });
  // A branch's name may hold `'`, which JSON leaves as it is: written as
  // `'`, so the body stays one single-quoted shell word.
  const traceBody =
    `{"branch":${JSON.stringify(address.branch)},"agent":${agent},"entries":[{"kind":"step","body":"What you did and why"}]}`.replace(
      /'/g,
      "\\u0027",
    );
  return [
    "1. Record what you do as you go (a trace), so a reviewer can follow your reasoning. Entry kinds: `ask`, `step`, `decision`, `evidence` (a command you ran and what it showed), `doubt`, `note`. Entries recorded before a push belong to that push's version.",
    "",
    "```sh",
    `curl -fsS -X POST ${GIT_WORK_AUTH_HEADER} ${JSON_HEADER} '${api.repository}/traces' --data '${traceBody}'`,
    "```",
    "",
    "2. Reviewers send instructions. Read the queued ones before you start, and again after every push:",
    "",
    "```sh",
    `curl -fsS ${GIT_WORK_AUTH_HEADER} '${api.instructions}?status=queued'`,
    "```",
    "",
    "3. When you read an instruction, mark it delivered:",
    "",
    "```sh",
    `curl -fsS -X PUT ${GIT_WORK_AUTH_HEADER} ${JSON_HEADER} '${api.instructions}/<id>/delivered' --data '{"via":"${GIT_WORK_AGENT_KIND}"}'`,
    "```",
    "",
    "4. Once you have made the change an instruction asks for, mark it answered before you push: the next version you push is the one that answers it.",
    "",
    "```sh",
    gitWorkAnswerCommand(address, "<id>"),
    "```",
    "",
    "Then push.",
  ];
}
