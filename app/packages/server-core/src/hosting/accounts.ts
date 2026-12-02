/**
 * A connected account's plugin client, for the engine's gateway work (deploy
 * targets, databases). Clients are `HostPluginClient`s: each call runs inside
 * the account's egress scope and returns a Promise.
 */
import type { HostPlugin, HostPluginClient } from "@infrawrench/plugin-base";
import { getOrgAccountClient } from "../org-accounts.js";

export interface AccountClient {
  accountId: string;
  pluginId: string;
  client: HostPluginClient;
  plugin: HostPlugin;
}

/** A connected account's client, or an error naming the account when it cannot be had. */
export async function accountClient(
  organizationId: string,
  accountId: string,
): Promise<AccountClient> {
  const loaded = await getOrgAccountClient(accountId, organizationId);
  if (!loaded)
    throw new Error(`The connected account ${accountId} is gone or its plugin is not loaded`);
  return {
    accountId,
    pluginId: loaded.account.pluginId,
    client: loaded.client,
    plugin: loaded.plugin,
  };
}

/** Calls a client method a plugin may not implement; refuses clearly when it does not. */
export function requireMethod<K extends keyof HostPluginClient>(
  account: AccountClient,
  method: K,
): NonNullable<HostPluginClient[K]> {
  const fn = account.client[method];
  if (typeof fn !== "function") {
    throw new Error(`The ${account.pluginId} plugin does not implement ${String(method)}`);
  }
  return (fn as (...args: unknown[]) => unknown).bind(account.client) as NonNullable<
    HostPluginClient[K]
  >;
}
