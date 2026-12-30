import { builtinModules } from "node:module";

// Share the same driver across query builders and mock fixtures in each suite.
export const SERVER_CORE_PREBUNDLED = [
  "drizzle-orm",
  "drizzle-orm/pg-core",
  "drizzle-orm/pg-proxy",
  "drizzle-orm/postgres-js",
  "drizzle-orm > postgres",
  "@infrawrench/client-core",
];

/** The `test.deps` of a Vitest config that prebundles `include`. */
export function prebundle(include: readonly string[]) {
  return {
    optimizer: {
      ssr: { enabled: true, force: true, include: [...include], exclude: [...builtinModules] },
    },
  };
}
