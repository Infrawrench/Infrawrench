// client-core's runtime, loaded on first use: the CLI project is CommonJS and
// imports that package's code dynamically (the types come type-only).
import { Effect } from "effect";

type Core = typeof import("@infrawrench/client-core", { with: { "resolution-mode": "import" } });
export type { Core };

export const loadCore = Effect.promise((): Promise<Core> => import("@infrawrench/client-core"));
