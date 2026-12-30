/**
 * Per-invocation state for code that runs on both Node and the edge.
 *
 * On Node a process holds one database pool for its lifetime. A Worker cannot:
 * a socket opened while handling one request cannot be touched while handling
 * another ("Cannot perform I/O on behalf of a different request"), so each
 * edge invocation opens its own client (cheap: Hyperdrive holds the real pool)
 * and closes it when the invocation ends. The same invocation also owns the
 * `waitUntil` that keeps fire-and-forget work alive after the response is
 * sent, which Node gets for free.
 *
 * Both live here, in one AsyncLocalStorage, so the hundreds of modules that
 * `import { db }` keep doing exactly that: `db` resolves through this scope
 * when one is active and falls back to the process-wide pool otherwise.
 */
import { AsyncLocalStorage } from "node:async_hooks";

export interface RequestScope {
  /** The invocation's own Drizzle handle (edge only; Node uses the shared pool). */
  db?: unknown;
  /** Extends the invocation until the promise settles (`ExecutionContext.waitUntil`). */
  waitUntil?: (promise: Promise<unknown>) => void;
}

const storage = new AsyncLocalStorage<RequestScope>();

export function runInRequestScope<T>(scope: RequestScope, fn: () => T): T {
  return storage.run(scope, fn);
}

export function currentRequestScope(): RequestScope | undefined {
  return storage.getStore();
}

/**
 * Mark a promise the caller deliberately does not await (an audit write, a
 * drift notification) as work the invocation must finish. A no-op on Node,
 * where the process outlives the request anyway; on the edge it is the
 * difference between the write landing and the isolate being torn down
 * mid-flight. Rejections are swallowed here only for the keep-alive copy;
 * the returned promise is the caller's, unchanged.
 */
export function keepAlive<T>(promise: Promise<T>): Promise<T> {
  storage.getStore()?.waitUntil?.(promise.catch(() => {}));
  return promise;
}
