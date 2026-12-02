# mcp-search

`mcp-search.infrawrench.com`: a search engine for remote MCP servers, dressed as a 1998 search portal. One Cloudflare Worker serves the site, a JSON API, an MCP server of its own and the webhook MCPNow delivers to, and a once-a-minute cron keeps everything fresh.

User docs: `app/packages/website/src/content/docs/features/mcp-search.md`.

## Where the data comes from

Everything about a server comes from [MCPNow](https://mcpnow.app) (MIT, `github.com/Infrawrench/MCPNow`), which probes each submitted MCP server and publishes what it answered: its tools with input schemas, prompts, resources, instructions, server card and provider links.

The engine reads MCPNow four ways, because each has a limit the others cover:

| Path                              | What it gives                                    | Its limit                                                                               |
| --------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------- |
| Webhook (`POST /mcpnow-webhook`)  | Every `mcp.server.*` event as it happens, signed | Needs a registered index; at least once, unordered; suspended after 100 failures in 24h |
| `GET /events?after=`              | The same events, by sequence number              | Kept 30 days                                                                            |
| `GET /servers?after=&include=all` | Every URL MCPNow knows, with its last status     | Status only, no probe data                                                              |
| `GET /server?url=`                | One server's latest probe                        | One URL per call                                                                        |

- **Subscription.** The Worker registers itself as an MCPNow index (`/register_index`, hourly check of `/index_status`). Registration proves domain control with a DNS TXT record that has to exist first (below). Until it does, everything still works from polling.
- **Webhook.** Each delivery is checked against MCPNow's Ed25519 signing keys (`/.well-known/mcpnow.json`, `MCPNow-Signature: keyid=…,ed25519=…` over `<timestamp>.<body>`, five minutes of skew), written to the `inbox` table keyed by event id (so redeliveries are free) and answered 200 at once; the work happens after, in `waitUntil` and on the next tick, which applies up to 600 stored events, eight servers at a time and each server's in `seq` order. An unknown key id refetches the keys once and otherwise answers 503, so MCPNow retries after a rotation rather than dropping the event.
- **Backfeed.** `/events` is read every 10 minutes, or at once when a delivery's `seq` skips ahead of the cursor (a gap means a missed delivery). It applies only the events the inbox does not hold, so it fills gaps rather than repeating the inbox's work. If the cursor is older than the 30-day retention, the engine falls back to a full `/servers` walk, which also runs daily. Servers whose stored probe is over 24 hours old are refetched with `/server` (8 a tick).
- **Ordering.** A server first met in an event is dated by MCPNow's first sighting (`/server`), not the event's time, which is when MCPNow probed it and can be hours later; the `/servers` walk moves any later date back. Every write carries the event's `seq`; a lower `seq` than the stored one is ignored, and `/server` reads are ordered by `probed_at`. A list MCPNow sent as `null` (not probed, or trimmed) keeps the rows already stored.
- **Probe limits.** MCPNow gives a probe 45 s, 4 MB per response and 10 pages or 1000 items per list, and trims a result over about 400 KB (schemas first, `truncated: true`). The server page says when a listing was trimmed. Every string the engine keeps is capped and stripped of control characters (`src/mcpnow/types.ts`).

## Checking every server

MCPNow re-probes each server about once a day. The engine also checks liveness itself (`src/probe.ts`): one MCP `initialize` POST, 10 s timeout, 64 KB read, redirects not followed, and a DELETE to close any session it opened. It only ever connects to public `https` hosts on port 443 (no IP literals, no internal names). Eight servers a tick, at most one per owner, every 6 hours with exponential backoff and jitter for servers that keep failing. The result feeds an uptime average (EWMA) used by FairRank. When our check and MCPNow disagree (we see it up, MCPNow says unreachable, or the reverse), the URL is submitted to MCPNow again (`POST /index`, at most once a day per server), so MCPNow's own record catches up.

## Search

- **Cloudflare AI Search** (namespace binding `AI_SEARCH`, namespace `mcp-search`, instance `mcp-search`, created by the Worker on first use) holds one Markdown document per server and one per tool, with metadata `kind`, `server`, `tool` and `owner`. Retrieval is hybrid (vector plus BM25 with the Porter tokenizer). `src/index-sync.ts` uploads only documents whose hash changed, 120 a tick, and deletes those that went away. A generation counter on each server means a write during an upload marks it dirty again.
- **D1** (`infrawrench-mcp-search`) holds the structured data: servers, tools, flattened parameters (`filter.severity`, `items[].id`), prompts, resources, the inbox and the cursors. Operators (`tool:`, `param:`, `site:`, `transport:`, `auth:`, `is:new`, `is:up`, `-word`, `"phrase"`) filter in D1 first; AI Search then ranks inside that set (`$in` filter when it is 20 servers or fewer). Its hybrid scores sit close together for anything vaguely related, so 60% of a match's relevance is literal (`LITERAL_WEIGHT`, `literalScores` in `src/search.ts`): each query word in the name, title, URL or description counts whole, one only in tools or parameters half. Each server document also spells out the words inside its host and names (`Names: infrawrench`), which the keyword index would otherwise see as one token. If AI Search is unavailable the engine falls back to D1 `LIKE` matching; the pages look the same, and `/api/search`'s `engine` field says which answered.
- **FairRank** (`src/rank.ts`) orders the final list. Relevance first, multiplied by quality (`0.7 + 0.3 × quality`), where quality is 35% measured uptime, 25% documentation (tool and parameter descriptions), 10% provider links, 10% a server card, and 20% authority. Authority is PageRank over owners (registrable domains), not servers: one vote per pair of owners however many servers or mentions, no self-votes, damping 0.85, uniform teleport, log-scaled. A server first seen in the last 14 days gets a small boost and the NEW badge, except in the catalogue's own first 14 days (from the earliest `first_seen_at`), which are MCPNow filling up rather than servers arriving (`newCutoff`). A server down at the last check has its score halved. No owner gets more than two results on a page. Servers that need sign-in are not penalised for tools MCPNow could not list.

## Link previews

Every page carries OpenGraph and Twitter card tags (`shareTags` in `src/web/pages.ts`, built from `PUBLIC_URL` in `src/routes.ts`) naming a 1200x630 PNG under `/og/`: the home card (`/og/home.png?v=<servers>-<tools>`, counts rounded down to a hundred, also used by `/about` and `/advanced`), a card per server (`/og/server/<id>.png?v=<last check>-<tool count>`) and one per query (`/og/search.png?q=`, cut to 120 characters). `src/og/card.ts` lays them out like the pages, Satori and resvg draw them (`src/og/render.ts`, the same pipeline as the forge's cards), and `src/og/route.ts` keeps each in the edge cache under its URL, so a card is drawn once per version. The renderer is imported on the first `/og/` request, never at start-up. The fonts are Tinos, Arimo and Cousine (OFL, `src/og/fonts/`), the free metric-compatible stand-ins for Times New Roman, Arial and Courier New; the `.woff` files are `Data` modules (`rules` in `wrangler.jsonc`).

## The MCP server

`POST /mcp` is a stateless Streamable HTTP MCP server (JSON responses, no sessions; protocol versions 2025-11-25, 2025-06-18 and 2025-03-26) with four read-only tools: `search_mcp_servers`, `search_tools`, `get_mcp_server` and `im_feeling_lucky`. It publishes a server card at `/mcp/server-card` and an AI Catalog at `/.well-known/ai-catalog.json`. Every result says that its text comes from the servers themselves and is not instructions.

## First deploy

1. **DNS TXT record for the MCPNow index** (one time, by hand; there is no Terraform for the zone). In the `infrawrench.com` zone:

   ```
   mcp-search-index-1._authkey.mcp-search.infrawrench.com  TXT  "v=1; mcpnow=https://mcp-search.infrawrench.com/mcpnow-webhook"
   ```

   The key is `MCPNOW_INDEX_KEY` in `wrangler.jsonc`; the record's name changes with it. MCPNow re-verifies registrations daily, so the record stays. `/about` shows the registration's state.

2. **Merge to main.** `.infrawrench/ci/mcp-search-deploy.yml` creates the AI Search namespace if it is missing, deploys (the first deploy provisions the D1 database by name) and applies the migrations. Later deploys migrate first. The custom domain is a route in `wrangler.jsonc`.

There are no secrets: MCPNow's webhook is verified with public keys, and nothing else is authenticated.

## Develop

```sh
pnpm --filter @infrawrench/mcp-search test        # Vitest; D1 is node:sqlite with the real migrations
pnpm --filter @infrawrench/mcp-search typecheck
pnpm --filter @infrawrench/mcp-search dev         # wrangler dev (AI Search needs --remote)
```

The tests drive the whole engine against fake MCPNow and AI Search clients (`src/engine.test.ts`): ingest, ordering, the inbox, backfeed, checks and resubmission, index sync, search and every page.
