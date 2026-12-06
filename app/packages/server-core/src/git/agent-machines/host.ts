/**
 * The connection an organisation's agent machines run on, as the pass
 * talks to it: the plugin's `agentHost*` methods behind a small interface,
 * so the pass names no plugin and its tests need none.
 *
 * Imports the plugin loader, so only the gateway's pass loads this module.
 */
import type {
  AgentHostHandle,
  AgentHostListed,
  AgentHostStarted,
  AgentHostStartSpec,
  AgentHostStatus,
} from "@infrawrench/plugin-base";

import { getOrgAccountClient } from "../../org-accounts.js";

export interface MachineHost {
  readonly pluginId: string;
  /** The plugin's name for what it hosts. */
  readonly label: string;
  start(spec: AgentHostStartSpec): Promise<AgentHostStarted>;
  send(handle: AgentHostHandle, message: string): Promise<void>;
  status(handle: AgentHostHandle): Promise<AgentHostStatus>;
  stop(handle: AgentHostHandle): Promise<void>;
  list(tagKey: string, setup: Readonly<Record<string, string>>): Promise<AgentHostListed[]>;
}

/** The host behind a connection, or null when it has none (deleted, or its plugin hosts no agents). */
export type MachineHostResolver = (
  organizationId: string,
  accountId: string,
) => Promise<MachineHost | null>;

/** The organisation's connection, when its plugin declares `agentHost`. */
export const accountMachineHost: MachineHostResolver = async (organizationId, accountId) => {
  const resolved = await getOrgAccountClient(accountId, organizationId);
  if (!resolved) return null;
  const { client, plugin } = resolved;
  const declared = plugin.manifest.agentHost;
  if (
    !declared ||
    !client.agentHostStart ||
    !client.agentHostSend ||
    !client.agentHostStatus ||
    !client.agentHostStop ||
    !client.agentHostList
  ) {
    return null;
  }
  // Called on the client each time: it is wrapped in the egress scope, and
  // a method taken off it would run outside that.
  return {
    pluginId: plugin.manifest.id,
    label: declared.label,
    start: (spec) => client.agentHostStart!(spec),
    send: (handle, message) => client.agentHostSend!(handle, message),
    status: (handle) => client.agentHostStatus!(handle),
    stop: (handle) => client.agentHostStop!(handle),
    list: (tagKey, setup) => client.agentHostList!(tagKey, setup),
  };
};
