/**
 * The Durable Object classes the Worker exports, as wrangler.jsonc names
 * them. `RepoDO` and `TerraformStateDO` are stand-ins that load their
 * implementation (`repo/do/repo-do.ts`, `terraform/state-do.ts`) the first
 * time the object is called, not when the isolate starts.
 *
 * Why: a class the entry exports is evaluated, and every module it imports
 * compiled, before an isolate serves anything. `RepoDO` reaches the whole
 * Git storage stack (git-core, git-protocol, git-ops, the reader, hooks),
 * about 2 MB of the 2 MB an isolate compiled at start-up, while most
 * requests (a page's shell, the API's reads of Postgres, sign-in) never
 * touch it. The Worker's other code is loaded the same way (`index.ts`'s
 * `import()`s, `scripts/build.mjs`).
 *
 * A stand-in is a `DurableObject` whose prototype carries every method of
 * the real class, each forwarding to one instance of it, made on the first
 * call with the same `ctx` and `env`. RPC sees the same methods (workerd
 * serves those on the prototype), and callers keep calling them through
 * `repoClient` and `stateClient`. The lists below are checked against the
 * classes by the type system, so a method added there and not here fails
 * `tsc`, rather than answering "method not found" over RPC.
 *
 * `ChatSandboxDO` is exported as it is: it imports almost nothing, and its
 * constructor has to run before its first event (it restores a running
 * container's timeout).
 */
import { DurableObject } from "cloudflare:workers";
import type { DurableObjectState } from "@cloudflare/workers-types/index";
import type { Env } from "./env";
import type { RepoDO as RepoObject } from "./repo/do/repo-do";
import type { RepoShardDO as RepoShardObject } from "./repo/do/shard-do";
import type { TerraformStateDO as TerraformStateObject } from "./terraform/state-do";

export { ChatSandboxDO } from "./chat/sandbox-do";

/** The handlers the runtime calls on a Durable Object itself, rather than over RPC. */
type Handler = "fetch" | "alarm" | "webSocketMessage" | "webSocketClose" | "webSocketError";

/** The handlers `T` defines (`DurableObject` declares them all optional). */
type HandlersOf<T> = {
  [K in Handler]: K extends keyof T ? (undefined extends T[K] ? never : K) : never;
}[Handler];

/** `T`'s public methods that are not `DurableObject`'s: what callers reach over RPC. */
type RpcMethodsOf<T> = {
  [K in keyof T]: T[K] extends (...args: never[]) => unknown
    ? K extends keyof DurableObject<Env>
      ? never
      : K
    : never;
}[keyof T];

/** Every method a stand-in forwards: naming one too few or one too many fails `tsc`. */
type Forwarded<T> = Readonly<Record<RpcMethodsOf<T> | HandlersOf<T>, true>>;

type ObjectClass<T> = new (ctx: DurableObjectState, env: Env) => T;

/** A `DurableObject` class that makes a `T` on its first call and forwards `methods` to it. */
function lazyObject<T extends object>(
  name: string,
  load: () => Promise<ObjectClass<T>>,
  methods: Forwarded<T>,
): ObjectClass<DurableObject<Env>> {
  // Kept beside the stand-ins rather than on them: a method on the class
  // would be one more that RPC offers.
  const made = new WeakMap<object, { real: () => Promise<T> }>();
  const Stand = class extends DurableObject<Env> {
    constructor(ctx: DurableObjectState, env: Env) {
      super(ctx, env);
      let real: Promise<T> | undefined;
      made.set(this, { real: () => (real ??= load().then((Real) => new Real(ctx, env))) });
    }
  };
  for (const method of Object.keys(methods)) {
    Object.defineProperty(Stand.prototype, method, {
      async value(this: object, ...args: unknown[]): Promise<unknown> {
        const real = (await made.get(this)!.real()) as Record<
          string,
          (...args: unknown[]) => unknown
        >;
        return real[method]!(...args);
      },
      writable: true,
      configurable: true,
    });
  }
  Object.defineProperty(Stand, "name", { value: name });
  return Stand as unknown as ObjectClass<DurableObject<Env>>;
}

export const RepoDO = lazyObject<RepoObject>(
  "RepoDO",
  async () => (await import("./repo/do/repo-do")).RepoDO,
  {
    fetch: true,
    alarm: true,
    init: true,
    destroy: true,
    forkFrom: true,
    forkManifest: true,
    stats: true,
    maintain: true,
    listRefs: true,
    head: true,
    setHead: true,
    updateRefs: true,
    readObject: true,
    readObjects: true,
    hasObjects: true,
    resolvePrefix: true,
    readPath: true,
    writeObjects: true,
    exportPack: true,
    githubPlan: true,
    takeFetched: true,
    applyFetched: true,
    mirrorPlan: true,
    mirrorPack: true,
    reader: true,
  },
);

export const RepoShardDO = lazyObject<RepoShardObject>(
  "RepoShardDO",
  async () => (await import("./repo/do/shard-do")).RepoShardDO,
  {
    indexCommitSlice: true,
    walkDirSlice: true,
  },
);

export const TerraformStateDO = lazyObject<TerraformStateObject>(
  "TerraformStateDO",
  async () => (await import("./terraform/state-do")).TerraformStateDO,
  { fetch: true, head: true, restore: true, forceUnlock: true, destroy: true },
);
