import { withEdgeInvocation } from "@infrawrench/server-core/runtime/edge-invocation";
import type { Env } from "../env";

export { db } from "@infrawrench/server-core/db/client";
export type { Db } from "@infrawrench/server-core/db/client";
export { keepAlive } from "@infrawrench/server-core/runtime/request-scope";

export interface WaitUntil {
  waitUntil(promise: Promise<unknown>): void;
}

export const withDb = <T>(
  env: Pick<Env, "HYPERDRIVE">,
  ctx: WaitUntil,
  fn: () => Promise<T>,
  options: { readonly maxConnections?: number } = {},
): Promise<T> => withEdgeInvocation(env, ctx, fn, { maxConnections: options.maxConnections ?? 2 });

export const newId = (prefix: string): string =>
  `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
