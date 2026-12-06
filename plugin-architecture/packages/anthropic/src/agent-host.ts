/**
 * Agent host on Claude Managed Agents: a session is one agent working in a
 * sandbox Anthropic provisions for it, in the organisation that owns the API
 * key. The host says what to do; this starts the session, sends it more,
 * reads what it is doing and deletes it, which destroys the sandbox.
 *
 * https://platform.claude.com/docs/en/managed-agents/overview
 *
 * - One agent definition and one environment per account, made on the first
 *   start and reused (their ids go back to the host as `setup`).
 * - One vault per session, holding the session's secrets as
 *   `environment_variable` credentials: the sandbox sees a placeholder and
 *   Anthropic substitutes the value in request headers, only toward the
 *   hosts the secret names. Nothing secret is ever in a message.
 * - A session's tags are its `metadata`, which is how `list` finds what
 *   this plugin started.
 */
import type {
  AgentHostDeclaration,
  AgentHostHandle,
  AgentHostListed,
  AgentHostStarted,
  AgentHostStartSpec,
  AgentHostStatus,
} from "@infrawrench/plugin-base";

/** Every Managed Agents endpoint needs it. */
export const MANAGED_AGENTS_BETA = "managed-agents-2026-04-01";

const DEFAULT_MODEL = "claude-opus-5-5";

export const anthropicAgentHost = {
  label: "Claude Managed Agents",
  typicalStartSeconds: 30,
  models: [
    { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
    { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
    { id: "claude-fable-5-2", label: "Claude Fable 5.2" },
  ],
  spendLimit: true,
  helpLink: {
    label: "About Claude Managed Agents",
    url: "https://platform.claude.com/docs/en/managed-agents/overview",
  },
} satisfies AgentHostDeclaration;

const AGENT_NAME = "Infrawrench branch agent";
const ENVIRONMENT_NAME = "infrawrench-branch-agents";
/** Session metadata: the vault made for the session, so `list` can hand it back. */
const VAULT_KEY = "infrawrench-vault";
/** Session metadata holds at most this many keys. */
const MAX_METADATA_KEYS = 8;

/** A failed request, with the status the caller branches on. Its message never holds a request body. */
export class ManagedAgentsError extends Error {
  constructor(
    readonly status: number,
    path: string,
    detail: string,
  ) {
    super(`Anthropic API error ${status} for ${path}${detail ? `: ${detail}` : ""}`);
    this.name = "ManagedAgentsError";
  }
}

/** One request to the Managed Agents API. Throws {@link ManagedAgentsError} on a non-2xx. */
export type ManagedAgentsRequest = <T>(
  path: string,
  init?: { method?: string; body?: unknown },
) => Promise<T>;

/** Anthropic's error envelope, reduced to the sentence a person reads. */
export function managedAgentsFailure(status: number, path: string, body: string): Error {
  let detail = "";
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown } };
    if (typeof parsed.error?.message === "string") detail = parsed.error.message;
  } catch {
    // Not JSON: the status is the whole answer.
  }
  return new ManagedAgentsError(status, path, detail.slice(0, 500));
}

const isStatus = (error: unknown, ...statuses: number[]): boolean =>
  error instanceof ManagedAgentsError && statuses.includes(error.status);

/** FNV-1a, as hex: enough to tell whether the instructions an agent was made with are still the host's. */
function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

interface Archivable {
  id: string;
  archived_at?: string | null;
}

/** Whether a stored id still names something a new session can use. */
async function usable(request: ManagedAgentsRequest, path: string): Promise<boolean> {
  try {
    const found = await request<Archivable>(path);
    return !found.archived_at;
  } catch (error) {
    if (isStatus(error, 404)) return false;
    throw error;
  }
}

async function ensureAgent(
  request: ManagedAgentsRequest,
  spec: AgentHostStartSpec,
  setup: Record<string, string>,
): Promise<string> {
  const wanted = fingerprint(spec.system);
  const existing = setup["agentId"];
  if (existing && (await usable(request, `/v1/agents/${encodeURIComponent(existing)}`))) {
    if (setup["agentSystem"] !== wanted) {
      await request(`/v1/agents/${encodeURIComponent(existing)}`, {
        method: "POST",
        body: { system: spec.system },
      });
      setup["agentSystem"] = wanted;
    }
    return existing;
  }
  // The sandbox is the agent's own and nobody is there to approve a call,
  // so its tools run without asking. The web tools stay off: the sandbox
  // has the network, and these two run on Anthropic's side and bill apart.
  const created = await request<{ id: string }>("/v1/agents", {
    method: "POST",
    body: {
      name: AGENT_NAME,
      description: "Works on a branch of a repository on git.infrawrench.com.",
      model: DEFAULT_MODEL,
      system: spec.system,
      tools: [
        {
          type: "agent_toolset_20260401",
          default_config: { enabled: true, permission_policy: { type: "always_allow" } },
          configs: [
            { name: "web_fetch", enabled: false },
            { name: "web_search", enabled: false },
          ],
        },
      ],
    },
  });
  setup["agentId"] = created.id;
  setup["agentSystem"] = wanted;
  return created.id;
}

async function ensureEnvironment(
  request: ManagedAgentsRequest,
  setup: Record<string, string>,
): Promise<string> {
  const existing = setup["environmentId"];
  if (existing && (await usable(request, `/v1/environments/${encodeURIComponent(existing)}`))) {
    return existing;
  }
  // A coding agent installs toolchains and fetches dependencies from
  // wherever a project keeps them, so the sandbox gets the internet. What it
  // is lent is not in the sandbox to leak: see the vault below.
  const created = await request<{ id: string }>("/v1/environments", {
    method: "POST",
    body: {
      name: ENVIRONMENT_NAME,
      description: "Sandboxes for agents working on branches on git.infrawrench.com.",
      config: { type: "cloud", networking: { type: "unrestricted" } },
    },
  });
  setup["environmentId"] = created.id;
  return created.id;
}

async function deleteQuietly(request: ManagedAgentsRequest, path: string): Promise<void> {
  try {
    await request(path, { method: "DELETE" });
  } catch (error) {
    if (!isStatus(error, 404)) throw error;
  }
}

async function createVault(
  request: ManagedAgentsRequest,
  spec: AgentHostStartSpec,
): Promise<string | null> {
  if (spec.secrets.length === 0) return null;
  const vault = await request<{ id: string }>("/v1/vaults", {
    method: "POST",
    body: { display_name: spec.name.slice(0, 200), metadata: spec.tags },
  });
  try {
    for (const secret of spec.secrets) {
      await request(`/v1/vaults/${encodeURIComponent(vault.id)}/credentials`, {
        method: "POST",
        body: {
          display_name: secret.name,
          auth: {
            type: "environment_variable",
            secret_name: secret.name,
            secret_value: secret.value,
            networking: { type: "limited", allowed_hosts: secret.hosts },
            // Header only: a body is made of what the agent is working on.
            injection_location: { header: true },
          },
        },
      });
    }
  } catch (error) {
    await deleteQuietly(request, `/v1/vaults/${encodeURIComponent(vault.id)}`).catch(() => {});
    throw error;
  }
  return vault.id;
}

const handleOf = (sessionId: string, vaultId: string | null | undefined): AgentHostHandle => ({
  id: sessionId,
  label: `Claude session ${sessionId}`,
  ...(vaultId ? { data: { vaultId } } : {}),
});

export async function startAgentSession(
  request: ManagedAgentsRequest,
  spec: AgentHostStartSpec,
): Promise<AgentHostStarted> {
  if (Object.keys(spec.tags).length >= MAX_METADATA_KEYS) {
    throw new Error(`A Claude session holds at most ${MAX_METADATA_KEYS - 1} tags.`);
  }
  const setup: Record<string, string> = { ...spec.setup };
  const agentId = await ensureAgent(request, spec, setup);
  const environmentId = await ensureEnvironment(request, setup);
  const vaultId = await createVault(request, spec);
  try {
    const session = await request<{ id: string }>("/v1/sessions", {
      method: "POST",
      body: {
        agent: spec.model
          ? { type: "agent_with_overrides", id: agentId, model: spec.model }
          : agentId,
        environment_id: environmentId,
        title: spec.name.slice(0, 200),
        ...(vaultId ? { vault_ids: [vaultId] } : {}),
        initial_events: [{ type: "user.message", content: [{ type: "text", text: spec.prompt }] }],
        metadata: { ...spec.tags, ...(vaultId ? { [VAULT_KEY]: vaultId } : {}) },
        ...(spec.maxCostMinor && spec.maxCostMinor > 0
          ? {
              budget: {
                type: "limit",
                max_list_cost: {
                  amount: String(Math.floor(spec.maxCostMinor)),
                  currency: spec.currency ?? "USD",
                },
              },
            }
          : {}),
      },
    });
    return { handle: handleOf(session.id, vaultId), setup };
  } catch (error) {
    if (vaultId) {
      await deleteQuietly(request, `/v1/vaults/${encodeURIComponent(vaultId)}`).catch(() => {});
    }
    throw error;
  }
}

export async function sendToAgentSession(
  request: ManagedAgentsRequest,
  handle: AgentHostHandle,
  message: string,
): Promise<void> {
  await request(`/v1/sessions/${encodeURIComponent(handle.id)}/events`, {
    method: "POST",
    body: { events: [{ type: "user.message", content: [{ type: "text", text: message }] }] },
  });
}

interface SessionAnswer {
  status?: string;
  usage?: { list_cost?: { amount?: string; currency?: string } | null };
}

interface SessionEvent {
  type?: string;
  stop_reason?: { type?: string };
  error?: { message?: string };
}

const costOf = (session: SessionAnswer): Pick<AgentHostStatus, "costMinor" | "currency"> => {
  const cost = session.usage?.list_cost;
  const amount = cost?.amount !== undefined ? Number(cost.amount) : Number.NaN;
  if (!Number.isFinite(amount)) return {};
  return { costMinor: amount, ...(cost?.currency ? { currency: cost.currency } : {}) };
};

export async function agentSessionStatus(
  request: ManagedAgentsRequest,
  handle: AgentHostHandle,
): Promise<AgentHostStatus> {
  const path = `/v1/sessions/${encodeURIComponent(handle.id)}`;
  let session: SessionAnswer;
  try {
    session = await request<SessionAnswer>(path);
  } catch (error) {
    if (isStatus(error, 404)) return { activity: "ended", detail: "The session no longer exists." };
    throw error;
  }
  const cost = costOf(session);
  if (session.status === "terminated") {
    return { activity: "ended", detail: "The session ended.", ...cost };
  }
  if (session.status !== "idle") return { activity: "working", ...cost };
  // Why it is idle is on the newest `session.status_idle` event, and what
  // went wrong on the `session.error` beside it.
  const events = await request<{ data?: SessionEvent[] }>(
    `${path}/events?order=desc&limit=10&types[]=session.status_idle&types[]=session.error`,
  );
  const newest = events.data ?? [];
  const idle = newest.find((event) => event.type === "session.status_idle");
  const failure = newest.find((event) => event.type === "session.error")?.error?.message;
  switch (idle?.stop_reason?.type) {
    case "requires_action":
      return {
        activity: "blocked",
        detail: "The session waits for an approval nobody is there to give.",
        ...cost,
      };
    case "budget_reached":
      return { activity: "blocked", detail: "The session reached its spend limit.", ...cost };
    case "retries_exhausted":
      return {
        activity: "failed",
        detail: (failure ?? "The agent's turn failed.").slice(0, 500),
        ...cost,
      };
    default:
      return { activity: "idle", ...cost };
  }
}

export async function stopAgentSession(
  request: ManagedAgentsRequest,
  handle: AgentHostHandle,
): Promise<void> {
  const path = `/v1/sessions/${encodeURIComponent(handle.id)}`;
  try {
    await deleteQuietly(request, path);
  } catch (error) {
    // A session in the middle of a turn may refuse: stop the turn, and let
    // the host's next attempt delete it.
    await request(`${path}/events`, {
      method: "POST",
      body: { events: [{ type: "user.interrupt" }] },
    }).catch(() => {});
    throw error;
  }
  const vaultId = handle.data?.["vaultId"];
  if (vaultId) await deleteQuietly(request, `/v1/vaults/${encodeURIComponent(vaultId)}`);
}

interface ListedSession {
  id: string;
  created_at?: string;
  metadata?: Record<string, string>;
}

/** 5,000 sessions at 100 a page. Past that the list is cut short: the host only destroys what it sees. */
const MAX_SESSION_PAGES = 50;

export async function listAgentSessions(
  request: ManagedAgentsRequest,
  tagKey: string,
  setup: Readonly<Record<string, string>>,
): Promise<AgentHostListed[]> {
  const agentId = setup["agentId"];
  if (!agentId) return [];
  const found: AgentHostListed[] = [];
  let page: string | null = null;
  for (let i = 0; i < MAX_SESSION_PAGES; i++) {
    const query: string = `agent_id=${encodeURIComponent(agentId)}&limit=100${
      page ? `&page=${encodeURIComponent(page)}` : ""
    }`;
    const answer: { data?: ListedSession[]; next_page?: string | null } = await request(
      `/v1/sessions?${query}`,
    );
    for (const session of answer.data ?? []) {
      const { [VAULT_KEY]: vaultId, ...tags } = session.metadata ?? {};
      if (!(tagKey in tags)) continue;
      found.push({
        handle: handleOf(session.id, vaultId),
        tags,
        ...(session.created_at ? { createdAt: session.created_at } : {}),
      });
    }
    page = answer.next_page ?? null;
    if (!page) break;
  }
  return found;
}
