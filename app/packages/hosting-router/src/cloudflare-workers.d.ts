/**
 * `cloudflare:workers` for a package that imports Cloudflare's types by name
 * (`@cloudflare/workers-types/index`) rather than globally, which keeps them
 * from clashing with `@types/node`; the same declaration as the forge's
 * `git/packages/worker/src/cloudflare-workers.d.ts`.
 */
declare module "cloudflare:workers" {
  import type { CloudflareWorkersModule } from "@cloudflare/workers-types/index";

  export const DurableObject: typeof CloudflareWorkersModule.DurableObject;
  export type DurableObject<Env = unknown> = CloudflareWorkersModule.DurableObject<Env>;
}
