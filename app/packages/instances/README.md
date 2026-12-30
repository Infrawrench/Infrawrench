# instances.infrawrench.com

A chat about cloud instance prices on the home page, and one page per instance type, for every platform the bulk pricing data
covers: AWS (EC2, RDS, ElastiCache, OpenSearch, Redshift, DocumentDB, Neptune,
MemoryDB, DAX, SageMaker, EMR and GameLift), Azure Virtual Machines, Google
Cloud Compute Engine, Alibaba Cloud ECS, Oracle Cloud Compute, IBM Cloud Virtual
Servers for VPC, Hetzner cloud servers and Server Auction listings, OVHcloud
Public Cloud and eco servers, and RunPod's
GPU types and CPU pods: specs, current prices in every region, and the full
history of both. EC2 pages also show spot prices. The clouds and their
platforms are listed in `lib/platforms.ts`.

Built with [vinext](https://github.com/cloudflare/vinext) (the Next.js App
Router on Vite) and served by a Cloudflare Worker.

## Routes

| Path                                                                                      | What                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                                                                                       | The chat; `?q=` asks at once, `?draft=` only fills the box (breadcrumb button)                                                                                                      |
| `/<cloud>`                                                                                | One cloud's services (`/aws`, `/azure`, `/gcp`, `/alibaba`, `/oracle`, `/ibm`, `/hetzner`, `/ovh`, `/runpod`), with instance-type and family counts                                 |
| `/chat/<id>`                                                                              | A conversation, kept in the visitor's browser (`lib/chat/storage.ts`)                                                                                                               |
| `/v/<id>`                                                                                 | A table or chart shared from the chat, full window; a follow-up opens `/chat/<id>`                                                                                                  |
| `/alerts/<id>`                                                                            | Confirm or stop an email alert (the link in alert emails)                                                                                                                           |
| `/<cloud>/<platform>`                                                                     | One service: every family and every instance type in it, with a filter                                                                                                              |
| `/<cloud>/<platform>/<instance>`                                                          | The instance page, e.g. `/aws/ec2/m5.large`, `/azure/vms/Standard_D2s_v3`, `/gcp/compute/n2-standard-2`, `/alibaba/ecs/ecs.g7.large`, `/runpod/pods/NVIDIA%20L4`                    |
| `/<locale>/...`                                                                           | Any of the above in `es`, `fr`, `de`, `ja`, `zh`, `he`, `ar` or `hi` (`he` and `ar` right to left)                                                                                  |
| `/index.md`, `/<cloud>.md`, `/<cloud>/<platform>.md`, `/<cloud>/<platform>/<instance>.md` | Markdown for agents; also served for `Accept: text/markdown`                                                                                                                        |
| `/<cloud>/<platform>/<instance>/opengraph-image`                                          | The share card: specs beside the price history (Satori, `next/og`), per language                                                                                                    |
| `/v/<id>/opengraph-image`                                                                 | The shared view's card and X poster: its title above its first rows                                                                                                                 |
| `/embed/<locale>/<cloud>/<platform>/<instance>`, `/embed/<locale>/v/<id>`                 | X Player Card embeds, framable by X only (`lib/embed.ts`): compact content above a call to action, new-tab links, cookieless PostHog with no prompt, an in-memory `document.cookie` |
| `/sitemap.xml`, `/sitemaps/*.xml`                                                         | Sitemap index, the home and cloud pages and per-platform sitemaps, with hreflang alternates                                                                                         |
| `/robots.txt`                                                                             | Allows everything; points at the sitemap                                                                                                                                            |
| `/api/prices/<platform>/<instance>/<region>`                                              | One region's full price history, fetched when the visitor switches region (KV platform name)                                                                                        |
| `POST /api/chat`                                                                          | One chat turn, streamed as NDJSON                                                                                                                                                   |
| `/api/views/<id>`, `POST /api/views/<id>/subscribe`                                       | A saved view with fresh data; start an email alert on it                                                                                                                            |
| `/api/alerts/<id>`, `POST /api/alerts/<id>/unsubscribe`                                   | Alert status, confirm and stop; RFC 8058 one-click unsubscribe                                                                                                                      |
| `POST /api/internal/notify`                                                               | Called by the sync after a warehouse load; emails subscribers whose view changed                                                                                                    |

Pages are ISR, revalidated every 30 minutes.

The page takes `?region=<code>`, `?currency=<ISO code>`, `?duration=`, `?reserved=<class>|<option>` and
one parameter per price-picking field (`?operatingSystem=Windows`), so a
selection can be linked. They are applied in the browser: the page is cached
without its query string.

`proxy.ts` does the request-time routing: the English rewrite, the
language-cookie redirect and the Markdown negotiation.

## Translations

Marked with gt-react like the web and desktop apps (CLAUDE.md, "UI
translations"); catalogs are `_gt/<locale>.json`. The CI gate and the status
report cover this package:

```sh
pnpm --filter @infrawrench/web translations:audit
pnpm --filter @infrawrench/web translations:status
```

## Data

Read straight from the `AWS_BULK_PRICING` Workers KV namespace that
`/api/v1/aws-bulk-pricing` serves, written by
`.infrawrench/ci/aws-bulk-pricing-sync.yml`. The format belongs to
`app/packages/instances-sync/src/aws-bulk-pricing/format.ts`; `lib/decode.ts` reads it.
A busy instance carries tens of thousands of price rows, so the page ships
current prices for every region plus one region's history (`lib/model.ts`),
and the rest comes from the region API on demand.

EC2 pages also read the instance's spot prices (`instance:spot:<name>`, from the
`spot` bundle; `loadSpot` in `lib/load.ts`): the current spot price next to on
demand and reserved, a spot line in the price history, spot by region, and
spot sections in the Markdown. Spot only applies to the Linux and Windows,
shared, license-included variants with nothing pre-installed (`spotSystem` in
`lib/model.ts`), and its locations are matched to the EC2 instance's by region
code. The share card shows the spot price and its saving under the on-demand
price, with a sparkline of the spot history; spot is not a line on the card's
main chart, where 90 days would be a sliver beside years of on-demand history.

Other currencies use the ECB's daily euro reference rates (`lib/fx.ts`, parsed by
server-core's `parseEcbXml`), converted at the latest rate.

## The chat

`lib/chat/` and `lib/alerts.ts`: Claude Sonnet 5.5 through Cloudflare AI Gateway,
with tools that run read-only SQL against the instance pricing warehouse (CloudHouse
on `instances-clickhouse.infrawrench.com`; the schema is
`@infrawrench/server-core/aws-pricing-warehouse/schema`, loaded by the bulk
pricing sync). The same warehouse has AWS's public status page history
(`service_events`, every incident AWS posted since 2008), merged in by the
same sync, so the chat answers outage and reliability questions too. Saved views and email alerts are in the `INSTANCES_CHAT` KV
namespace. KNOWLEDGE.md ("Instance pricing warehouse and the instances chat") has
the design. Claude is called with the `AI` binding through the `instances`
gateway on Unified Billing, so the Worker holds no model key. Secrets, set
with `wrangler secret put` (and in `.dev.vars` for `dev`):
`PRICING_WAREHOUSE_READ_TOKEN`, `NOTIFY_SECRET`, `MAILGUN_API_KEY`. To skip
the binding locally, `.dev.vars` can set
`AI_GATEWAY_URL=https://api.anthropic.com` and `ANTHROPIC_API_KEY`.

## Developing

```sh
pnpm --filter @infrawrench/instances dev     # vite dev, reading the real KV namespace
pnpm --filter @infrawrench/instances test
pnpm --filter @infrawrench/instances build
pnpm --filter @infrawrench/instances start   # the built Worker under wrangler dev
```

`dev` and `start` need `wrangler login` (or `CLOUDFLARE_API_TOKEN`) with read
access to the namespace, because the binding is `remote`.

## Deploying

`.infrawrench/ci/instances-deploy.yml` runs `vinext-cloudflare deploy` on
every push to `main` that touches this package. It builds, then deploys the
generated `dist/server/wrangler.json`, which adds the two Workers Cache
entrypoints `workersCacheCdnAdapter()` serves ISR pages from. The custom
domain is created by the deploy.
