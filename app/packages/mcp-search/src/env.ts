// The Worker's bindings. Types come from the module flavour of
// workers-types (`/index`), never the global one, which clashes with
// @types/node (the tests run on Node against a real SQLite).
import type { AiSearchNamespace, D1Database } from "@cloudflare/workers-types/index";

export interface Env {
  /** Servers, tools, parameters, links, the event inbox and crawl state. */
  DB: D1Database;
  /** The AI Search namespace holding the `mcp-search` instance. */
  AI_SEARCH?: AiSearchNamespace;
  /** Public origin, e.g. `https://mcp-search.infrawrench.com`. */
  PUBLIC_URL: string;
  /** The domain registered with MCPNow as an index (the DNS TXT record's parent). */
  MCPNOW_INDEX_DOMAIN?: string;
  /** The key in `<key>._authkey.<domain>`; public by design (it is in DNS). */
  MCPNOW_INDEX_KEY?: string;
  /** MCPNow's origin; only tests point it elsewhere. */
  MCPNOW_URL?: string;
}

/** The AI Search instance every document lives in. */
export const SEARCH_INSTANCE = "mcp-search";

export const mcpnowOrigin = (env: Env) => env.MCPNOW_URL ?? "https://mcpnow.app";
