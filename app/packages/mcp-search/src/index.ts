// mcp-search.infrawrench.com: a search engine for MCP servers, fed by
// MCPNow and searched with Cloudflare AI Search. routes.ts has the pages,
// the MCP endpoint and the MCPNow webhook; scheduled.ts keeps the index
// current; README.md has the design and the one-time setup.
//
// Only the two handlers are exported: workerd treats every export of the
// entry module as a handler.

import type { ExecutionContext, ScheduledController } from "@cloudflare/workers-types/index";
import type { Env } from "./env";
import { handle } from "./routes";
import { tick } from "./scheduled";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return await handle(request, env, ctx);
  },
  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(tick(env));
  },
};
