// The hosting router: the Workers for Platforms dispatch Worker in front of
// every hosted site. This file only wires: the admin API on ADMIN_HOSTNAME
// (`admin.ts`), every other host through the request flow (`proxy.ts`), the
// minute's usage from the Cron Trigger (`cron.ts`). See README.md.

import type {
  ExecutionContext,
  Request as WorkerRequest,
  ScheduledController,
} from "@cloudflare/workers-types/index";
import { handleAdmin } from "./admin";
import type { AssetBucket, Dispatcher, UsageDataset } from "./bindings";
import {
  CredentialCache,
  credentialsKey,
  type CredentialVault,
  type SecretKey,
} from "./credentials";
import { runUsageCron } from "./cron";
import { stub, type CredentialRpc, type EnvironmentRpc, type HostRpc } from "./durable";
import type { Env } from "./env";
import { Directory } from "./directory";
import { routerPage } from "./pages";
import { DEFAULT_FALLBACK_TIMEOUT_MS, proxy } from "./proxy";
import { RequestLogSampler } from "./usage";
import { normaliseHostname } from "./validate";

export { CredentialStore, EnvironmentRouter, HostDirectory } from "./durable";

// Per isolate: the host and bundle cache, the credential cache and the
// request-log sampler live as long as the isolate does.
let directory: Directory | null = null;
let credentialCache: CredentialCache | null = null;
let keyFor: string | undefined;
let cryptoKey: SecretKey | null = null;
const sampler = new RequestLogSampler();

function vault(env: Env): CredentialVault {
  return {
    get: (key) => stub<CredentialRpc>(env.CREDENTIALS, key).get(),
    put: (key, sealed) => stub<CredentialRpc>(env.CREDENTIALS, key).put(sealed),
    delete: (key) => stub<CredentialRpc>(env.CREDENTIALS, key).delete(),
  };
}

function directoryFor(env: Env): Directory {
  directory ??= new Directory({
    lookupHost: (host) => stub<HostRpc>(env.HOSTS, host).lookup(),
    readBundle: (environmentId, known) =>
      stub<EnvironmentRpc>(env.ENVIRONMENTS, environmentId).read(known),
  });
  return directory;
}

async function credentialsFor(
  env: Env,
): Promise<{ cache: CredentialCache; key: SecretKey | null }> {
  if (credentialCache === null || keyFor !== env.CREDENTIALS_KEY) {
    cryptoKey = await credentialsKey(env.CREDENTIALS_KEY);
    credentialCache = new CredentialCache(vault(env), cryptoKey);
    keyFor = env.CREDENTIALS_KEY;
  }
  return { cache: credentialCache, key: cryptoKey };
}

function randomHex(bytes: number): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  let out = "";
  for (const b of buf) out += b.toString(16).padStart(2, "0");
  return out;
}

export default {
  async fetch(incoming: WorkerRequest, env: Env, ctx: ExecutionContext): Promise<Response> {
    // The runtime's Request and the global one are the same object; the
    // cast only reconciles the two type libraries (as ci-proxy does).
    const request = incoming as unknown as Request;
    const host = normaliseHostname(new URL(request.url).hostname);
    const dir = directoryFor(env);
    const { cache, key } = await credentialsFor(env);
    try {
      if (env.ADMIN_HOSTNAME && host === normaliseHostname(env.ADMIN_HOSTNAME)) {
        return await handleAdmin(request, {
          token: env.ADMIN_TOKEN ?? "",
          bundles: {
            get: (id) => stub<EnvironmentRpc>(env.ENVIRONMENTS, id).get(),
            put: async (id, bundle) => {
              await stub<EnvironmentRpc>(env.ENVIRONMENTS, id).put(bundle);
            },
            delete: (id) => stub<EnvironmentRpc>(env.ENVIRONMENTS, id).remove(id),
          },
          vault: vault(env),
          credentialsKey: key,
          assets: env.ASSETS as unknown as AssetBucket,
          invalidate: (id) => dir.invalidate(id),
          forgetCredentials: (k) => cache.forget(k),
        });
      }
      const timeout = Number(env.FALLBACK_TIMEOUT_MS ?? "");
      return await proxy(request, {
        directory: dir,
        dispatcher: env.DISPATCHER as unknown as Dispatcher,
        assets: env.ASSETS as unknown as AssetBucket,
        credentials: (credentialKey) => cache.get(credentialKey),
        fetch: (input, init) => fetch(input, init),
        fleetRouterToken: env.FLEET_ROUTER_TOKEN ?? "",
        now: () => Date.now(),
        usage: (env.USAGE as unknown as UsageDataset | undefined) ?? null,
        sampler,
        random: () => Math.random(),
        randomHex,
        background: (work) => ctx.waitUntil(work),
        fallbackTimeoutMs: timeout > 0 ? timeout : DEFAULT_FALLBACK_TIMEOUT_MS,
      });
    } catch (e) {
      console.error(
        JSON.stringify({ event: "error", message: e instanceof Error ? e.message : String(e) }),
      );
      return routerPage(500, "The router failed; see its logs.", request);
    }
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runUsageCron(controller.scheduledTime, {
        accountId: env.ACCOUNT_ID,
        analyticsToken: env.ANALYTICS_API_TOKEN,
        ingestUrl: env.INGEST_URL,
        ingestToken: env.INGEST_TOKEN,
        dataset: env.DATASET,
        fetcher: (input, init) => fetch(input, init),
      }),
    );
  },
};
