/**
 * An organisation's agent machines: which connection they run on and
 * within what limits (`git_agent_machine_settings`), and the connections
 * that can host one. A connection can when its plugin declares `agentHost`;
 * nothing here names a provider.
 *
 * Reads manifests only, so the web edge Worker can answer these.
 */
import { GIT_AGENT_MACHINE_LIMITS } from "@infrawrench/client-core";
import { and, eq, inArray, sql } from "drizzle-orm";

import { db } from "../../db/client.js";
import { accounts, gitAgentMachineSettings, gitAgentMachines } from "../../db/schema.js";
import { loadPlugins } from "../../plugin-loader.js";

const MAX_AGENT_MACHINES = GIT_AGENT_MACHINE_LIMITS.maxMachines;
const DEFAULT_AGENT_MACHINES = GIT_AGENT_MACHINE_LIMITS.defaultMachines;
const MIN_AGENT_MACHINE_COST_CENTS = GIT_AGENT_MACHINE_LIMITS.minCostCents;
const MAX_AGENT_MACHINE_COST_CENTS = GIT_AGENT_MACHINE_LIMITS.maxCostCents;
const MAX_MODEL_LENGTH = 100;

/** A connection that can host agent machines. */
export interface AgentMachineHost {
  readonly accountId: string;
  /** The connection's own name. */
  readonly name: string;
  readonly pluginId: string;
  /** The plugin's name for what it hosts, e.g. "Claude Managed Agents". */
  readonly label: string;
  readonly models: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  /** Whether the host can hold a machine to a spend limit. */
  readonly spendLimit: boolean;
  readonly helpLink: { readonly label: string; readonly url: string } | null;
}

export interface AgentMachineSettings {
  readonly enabled: boolean;
  readonly accountId: string | null;
  readonly model: string | null;
  readonly maxMachines: number;
  readonly maxCostCents: number | null;
  /** The organisation's connections that can host a machine. */
  readonly hosts: readonly AgentMachineHost[];
  /** Machines that exist right now. */
  readonly running: number;
}

export interface AgentMachineSettingsInput {
  readonly enabled: boolean;
  readonly accountId: string | null;
  readonly model: string | null;
  readonly maxMachines: number;
  readonly maxCostCents: number | null;
}

/** A setting the organisation cannot have, in a sentence the form shows. */
export class AgentMachineInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentMachineInputError";
  }
}

/** The organisation's connections whose plugin can host an agent, by name. */
export async function listAgentMachineHosts(organizationId: string): Promise<AgentMachineHost[]> {
  const plugins = await loadPlugins();
  const declared = new Map(
    plugins.flatMap((loaded) =>
      loaded.plugin.manifest.agentHost
        ? [[loaded.plugin.manifest.id, loaded.plugin.manifest.agentHost] as const]
        : [],
    ),
  );
  if (declared.size === 0) return [];
  const rows = await db
    .select({ id: accounts.id, name: accounts.displayName, pluginId: accounts.pluginId })
    .from(accounts)
    .where(
      and(
        eq(accounts.organizationId, organizationId),
        inArray(accounts.pluginId, [...declared.keys()]),
      ),
    );
  return rows
    .map((row) => {
      const host = declared.get(row.pluginId)!;
      return {
        accountId: row.id,
        name: row.name,
        pluginId: row.pluginId,
        label: host.label,
        models: (host.models ?? []).map((model) => ({ id: model.id, label: model.label })),
        spendLimit: host.spendLimit === true,
        helpLink: host.helpLink ?? null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function getAgentMachineSettings(
  organizationId: string,
): Promise<AgentMachineSettings> {
  const [[row], hosts, [live]] = await Promise.all([
    db
      .select()
      .from(gitAgentMachineSettings)
      .where(eq(gitAgentMachineSettings.organizationId, organizationId))
      .limit(1),
    listAgentMachineHosts(organizationId),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(gitAgentMachines)
      .where(
        and(
          eq(gitAgentMachines.organizationId, organizationId),
          inArray(gitAgentMachines.state, ["starting", "running"]),
        ),
      ),
  ]);
  return {
    enabled: row?.enabled ?? false,
    accountId: row?.accountId ?? null,
    model: row?.model ?? null,
    maxMachines: row?.maxMachines ?? DEFAULT_AGENT_MACHINES,
    maxCostCents: row?.maxCostCents ?? null,
    hosts,
    running: live?.count ?? 0,
  };
}

/**
 * Save the organisation's settings. Throws {@link AgentMachineInputError}
 * for one it cannot have. Machines that are running keep running on what
 * they were started with; one on a connection that is no longer the chosen
 * one, or with machines turned off, is destroyed by the next pass.
 */
export async function setAgentMachineSettings(
  organizationId: string,
  input: AgentMachineSettingsInput,
  userId: string | null,
): Promise<AgentMachineSettings> {
  const hosts = await listAgentMachineHosts(organizationId);
  const host = input.accountId
    ? hosts.find((candidate) => candidate.accountId === input.accountId)
    : undefined;
  if (input.accountId && !host) {
    throw new AgentMachineInputError("That connection cannot host agent machines.");
  }
  if (input.enabled && !host) {
    throw new AgentMachineInputError(
      "Choose the connection machines run on before turning them on.",
    );
  }
  if (
    !Number.isInteger(input.maxMachines) ||
    input.maxMachines < 1 ||
    input.maxMachines > MAX_AGENT_MACHINES
  ) {
    throw new AgentMachineInputError(
      `The number of machines at once is between 1 and ${MAX_AGENT_MACHINES}.`,
    );
  }
  const model = input.model?.trim() || null;
  if (model && (model.length > MAX_MODEL_LENGTH || !/^[A-Za-z0-9._:/@-]+$/.test(model))) {
    throw new AgentMachineInputError("That is not a model name.");
  }
  const maxCostCents = input.maxCostCents;
  if (maxCostCents !== null) {
    if (host && !host.spendLimit) {
      throw new AgentMachineInputError(`${host.label} cannot hold a machine to a spend limit.`);
    }
    if (
      !Number.isInteger(maxCostCents) ||
      maxCostCents < MIN_AGENT_MACHINE_COST_CENTS ||
      maxCostCents > MAX_AGENT_MACHINE_COST_CENTS
    ) {
      throw new AgentMachineInputError(
        `A machine's spend limit is between $${MIN_AGENT_MACHINE_COST_CENTS / 100} and $${MAX_AGENT_MACHINE_COST_CENTS / 100}.`,
      );
    }
  }
  const values = {
    enabled: input.enabled,
    accountId: input.accountId,
    model,
    maxMachines: input.maxMachines,
    maxCostCents,
    updatedByUserId: userId,
    updatedAt: new Date(),
  };
  await db
    .insert(gitAgentMachineSettings)
    .values({ organizationId, ...values })
    .onConflictDoUpdate({
      target: gitAgentMachineSettings.organizationId,
      set: {
        ...values,
        // What the plugin made on one connection means nothing on another.
        hostSetup: sql`CASE WHEN ${gitAgentMachineSettings.accountId} IS NOT DISTINCT FROM ${input.accountId} THEN ${gitAgentMachineSettings.hostSetup} ELSE '{}'::jsonb END`,
      },
    });
  return getAgentMachineSettings(organizationId);
}
