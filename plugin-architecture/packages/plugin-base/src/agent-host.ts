/**
 * Agent hosts: a provider that runs a coding agent for the connected account
 * in a sandbox of its own (`manifest.agentHost`).
 *
 * The host owns the work: which repository and branch, what the agent is
 * asked, when a sandbox is made and when it is destroyed. The plugin only
 * starts a session with a first message, sends it more messages, says what
 * it is doing, destroys it, and lists what it started. Nothing in the host
 * knows a provider: the name, the models and the calls all come from the
 * plugin.
 *
 * A session's secrets never go in a message. The host gives them as
 * {@link AgentHostStartSpec.secrets}, each with the hosts it may be sent to,
 * and the plugin hands them to the provider's own secret store, so the
 * sandbox holds a placeholder and the provider puts the value in on the way
 * out.
 */

/** A model the provider can run an agent on, for the settings picker. */
export interface AgentHostModel {
  id: string;
  label: string;
}

/** `manifest.agentHost`: this plugin can run a coding agent in a sandbox of its own. */
export interface AgentHostDeclaration {
  /** The provider's name for it, e.g. "Claude Managed Agents". */
  label: string;
  /** Roughly how long until a new session starts working, for the UI. */
  typicalStartSeconds?: number;
  /**
   * Models the UI offers. Free text stays allowed: the provider's own list is
   * the authority, and a wrong name fails at start. The first is the default.
   */
  models?: readonly AgentHostModel[];
  /** The session can be given a spend limit ({@link AgentHostStartSpec.maxCostMinor}). */
  spendLimit?: boolean;
  /** Where the user reads about it, or grants what it needs. */
  helpLink?: { label: string; url: string };
}

/** One secret a session's sandbox may use, without ever holding it. */
export interface AgentHostSecret {
  /** The environment variable the sandbox reads it from. */
  name: string;
  value: string;
  /** The only hosts the value may be sent to. */
  hosts: readonly string[];
}

/** What the host asks a plugin to start for one piece of work. */
export interface AgentHostStartSpec {
  /** A short name for the session, where the provider shows one. */
  name: string;
  /** The first message: what the agent is asked to do. */
  prompt: string;
  /** How the agent is told to behave for every message. The same for every session of a host. */
  system: string;
  /** The provider's model name. Omitted: the plugin's default. */
  model?: string;
  /** Hosts the sandbox may reach besides package registries. */
  hosts: readonly string[];
  secrets: readonly AgentHostSecret[];
  /**
   * Put on everything the plugin creates for this session, where the
   * provider has tags, labels or metadata. `agentHostList` gives them back
   * as they were sent.
   */
  tags: Readonly<Record<string, string>>;
  /** The most the session may spend, in minor units of `currency`. Omitted: no limit. */
  maxCostMinor?: number;
  /** ISO 4217. Only read with `maxCostMinor`. */
  currency?: string;
  /**
   * What an earlier start of this connection returned as
   * {@link AgentHostStarted.setup}: the ids of what the plugin made once and
   * reuses (an agent definition, an environment). Not secret.
   */
  setup?: Readonly<Record<string, string>>;
}

/**
 * What a plugin started, as the host keeps it. Opaque to the host apart from
 * `label` and `url`.
 */
export interface AgentHostHandle {
  /** The provider's id for the session. */
  id: string;
  /** Shown on the branch page, e.g. `Claude session sesn_01ab`. */
  label: string;
  /** The session in the provider's own console, when it has one. */
  url?: string;
  /** Anything else the plugin needs to find and destroy it. Not secret. */
  data?: Readonly<Record<string, string>>;
}

export interface AgentHostStarted {
  handle: AgentHostHandle;
  /** Kept by the host and sent back as {@link AgentHostStartSpec.setup} on the next start. */
  setup: Readonly<Record<string, string>>;
}

/** What a session is doing, as the provider reports it. */
export interface AgentHostStatus {
  /**
   * `working`: the agent is busy, or the provider is still bringing it up.
   * `idle`: it finished what it was asked and waits for a message.
   * `failed`: its last turn ended on an error or a limit; a message may
   * start it again. `blocked`: it waits for something no message can give
   * it (an approval nobody is there to give, a spend limit). `ended`: the
   * provider no longer has it, or it can never run again.
   */
  activity: "working" | "idle" | "failed" | "blocked" | "ended";
  /** The provider's own words for `failed`, `blocked` and `ended`. Never a secret. */
  detail?: string;
  /** What the session has cost so far, in minor units of `currency`, when the provider says. */
  costMinor?: number;
  currency?: string;
}

/** A session a plugin finds that it started. */
export interface AgentHostListed {
  handle: AgentHostHandle;
  /** The tags it carries, as {@link AgentHostStartSpec.tags} sent them. */
  tags: Readonly<Record<string, string>>;
  /** When the provider says it was created. */
  createdAt?: string;
}

/** The tag every agent host session carries. Its value is the organization's scope. */
export const AGENT_HOST_TAG = "infrawrench-agent";
/** The tag naming the host's own record of the session. */
export const AGENT_HOST_MACHINE_TAG = "infrawrench-agent-machine";
