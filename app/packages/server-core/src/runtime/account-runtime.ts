/**
 * Which runtime handles an account's web requests.
 *
 * An account belongs on the Node gateway when it is bound to a bastion agent
 * (the agent's connection lives in a Node process), when it has an SSH tunnel
 * (opening one needs ssh2 and a local listener), or when work for it has
 * already hit a Node-only code path on the edge (`requires_gateway`, set by
 * {@link markAccountRequiresGateway}). Everything else runs on the edge.
 */
import { eq, sql } from "drizzle-orm";
import { db } from "../db/client";
import { realtimeEnabled } from "../realtime/client";
import { accounts } from "../db/schema";

/** Route future web requests to the gateway. The scheduler owns the inventory lease. */
export async function markAccountRequiresGateway(accountId: string, reason: string): Promise<void> {
  const cached = runtimeCache.get(accountId);
  runtimeCache.set(accountId, {
    needsGateway: true,
    needsSession: cached?.needsSession ?? false,
    at: Date.now(),
  });
  await db
    .update(accounts)
    .set({ requiresGateway: true, gatewayReason: reason.slice(0, 500) })
    .where(eq(accounts.id, accountId));
}

const CACHE_TTL_MS = 30_000;
const CACHE_MAX = 5_000;
interface AccountRuntime {
  needsGateway: boolean;
  needsSession: boolean;
  at: number;
}
const runtimeCache = new Map<string, AccountRuntime>();

/**
 * Where an account's requests belong, cached per isolate or process for
 * {@link CACHE_TTL_MS}; a bastion bound a moment ago is picked up within that
 * window, and until then the request still works (it is handed on through the
 * gateway-only fallback). Unknown ids answer `false` to both: the route's own
 * lookup will 404 them.
 */
async function accountRuntime(accountId: string): Promise<AccountRuntime> {
  const cached = runtimeCache.get(accountId);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached;
  const rows = await db.execute(
    sql`SELECT (
          accounts.requires_gateway
          OR accounts.bastion_id IS NOT NULL
          OR EXISTS (SELECT 1 FROM ssh_tunnel_configs t WHERE t.account_id = accounts.id)
        ) AS needs, accounts.bastion_id IS NOT NULL AS session
        FROM accounts WHERE accounts.id = ${accountId} LIMIT 1`,
  );
  const first = Array.from(rows as Iterable<Record<string, unknown>>)[0];
  const value: AccountRuntime = {
    needsGateway: first?.["needs"] === true,
    // With the realtime relay the agent is reachable from any Node runtime
    // (realtime/protocol.ts), so a bastion no longer pins the session gateway.
    needsSession: first?.["session"] === true && !realtimeEnabled(),
    at: Date.now(),
  };
  if (runtimeCache.size >= CACHE_MAX) runtimeCache.clear();
  runtimeCache.set(accountId, value);
  return value;
}

/**
 * Whether requests about this account should be served by Node rather than
 * the edge. Read by the edge router on every account-scoped request.
 */
export async function accountNeedsGateway(accountId: string): Promise<boolean> {
  return (await accountRuntime(accountId)).needsGateway;
}

/**
 * Whether requests about this account need the long-lived session gateway
 * specifically, rather than any Node runtime: true when it is bound to a
 * bastion and the realtime relay is off, so its agent connection lives in one
 * session gateway process. With the relay every Node runtime reaches the agent. SSH
 * tunnels do not count; any Node process can open one for the duration of a
 * request. Read by the edge router to choose
 * between the Lambda gateway and the session gateway.
 */
export async function accountNeedsSession(accountId: string): Promise<boolean> {
  return (await accountRuntime(accountId)).needsSession;
}

/** Test-only. */
export function resetAccountRuntimeCacheForTests(): void {
  runtimeCache.clear();
}
