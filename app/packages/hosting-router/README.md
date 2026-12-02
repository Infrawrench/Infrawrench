# Hosting router

The Workers for Platforms dispatch Worker in front of every site Infrawrench hosts. Every request to
the user-app zone (platform hostnames and Cloudflare for SaaS custom hostnames alike) lands here; the
router decides which release and which backend answers it, and forwards it there. It also serves
static files from the shared asset store, holds the route tables the control plane publishes, and
reports usage and logs back to the control plane once a minute.

Three Workers, three configs, one package:

| Worker                         | Config                    | Entry             | What it is                                                       |
| ------------------------------ | ------------------------- | ----------------- | ---------------------------------------------------------------- |
| `infrawrench-hosting-router`   | `wrangler.jsonc`          | `src/index.ts`    | The dispatch Worker, the admin API, the minute's usage cron      |
| `infrawrench-hosting-tail`     | `wrangler.tail.jsonc`     | `src/tail.ts`     | Tail Worker every user Worker names: console output and CPU time |
| `infrawrench-hosting-outbound` | `wrangler.outbound.jsonc` | `src/outbound.ts` | Outbound Worker every user Worker's `fetch` passes through       |

## Request flow

For a request to any host other than the admin hostname (`src/proxy.ts`):

1. **Pin and strip.** The release pin is read from the `x-iw-release` header, else the
   `__iw_release` cookie (`<releaseId>.<session>`). Then every incoming `x-iw-*` header is removed:
   past this point only the router sets them.
2. **Host to bundle** (`src/directory.ts`). A per-isolate cache in front of the Durable Objects:
   a host's environment is kept 60 s (10 s when the host is unknown), a bundle 3 s and then
   revalidated with one cheap call that answers "same" by `publishedAt`. An unknown host gets the
   router's 404 page. A Durable Object that does not answer leaves the isolate serving the copy it
   has.
3. **Release.** A pin is honoured while its release is the current one, a weighted canary, or
   retained with `retainedUntil` in the future and not revoked by `pinsRevokedBefore`. Otherwise a
   canary split over `releaseWeights` (the current release gets the rest of 100), else the current
   release. A pin that fell through answers `x-iw-release-missing: <the pinned id>`.
4. **Route and target.** The most specific route in the release's table (host-specific first, then
   path specificity, then order); a weighted target chosen by a stable hash of the browser's session
   and the route, so one browser stays on one target.
5. **Trace and forward.** A W3C `traceparent` continues the incoming trace (or starts one), and
   `x-forwarded-host` / `x-forwarded-proto` are set. Then the backend (below).
6. **Fallback.** For GET, HEAD and OPTIONS on a route with a `fallback`: a throw, a 5xx or no answer
   within `FALLBACK_TIMEOUT_MS` (30 s) is retried once on the fallback. Never for any other method,
   since a POST may already have done its work.
7. **Answer.** Backend `x-iw-*` headers are dropped, `x-iw-release` is set, and a document
   response (GET or HEAD, `Sec-Fetch-Dest: document`, or `Accept: text/html`) without a pin
   honoured gets `Set-Cookie: __iw_release=<release>.<session>; Path=/; Max-Age=<skew window>;
Secure; SameSite=Lax`. Not `HttpOnly`, so a framework can read which release it is on.
   WebSocket answers (101) go back untouched.
8. **Usage.** One Analytics Engine point per request (`src/usage.ts`).

### Backends

| Kind     | How                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `worker` | `DISPATCHER.get(script, {}, { limits: { cpuMs, subRequests }, outbound: { iw_context } })` with the bundle's `workerLimits`. The request carries `x-iw-route` for the tail Worker. A missing script is 502.                                                                                                                                                                                                                                                                                              |
| `static` | R2 `ASSETS`: the release prefix, then `p/<projectId>/shared/`, then `<path>/index.html` and `<path>.html` for a path without an extension, then (with `spa`) the release's `index.html` for a document, then the release's `404.html` (404) or the router's 404. Conditionals (304, 412) and ranges (206).                                                                                                                                                                                               |
| `vm`     | `${origin}${path}${search}` with `x-iw-service`, `x-iw-release` and `x-iw-router-token` (`FLEET_ROUTER_TOKEN`).                                                                                                                                                                                                                                                                                                                                                                                          |
| `http`   | `${origin}${path}${search}`; with a `hostHeader`, `https://<hostHeader><path>` with `cf.resolveOverride` naming the origin (see "Limits").                                                                                                                                                                                                                                                                                                                                                               |
| `invoke` | `aws-lambda`: Lambda's Invoke API signed with SigV4 (WebCrypto, `src/sigv4.ts`) under the credentials stored for `credentialKey`, sending an HTTP API payload 2.0 event and mapping back `statusCode`, `headers`, `multiValueHeaders`, `cookies`, `body` and `isBase64Encoded`. `bearer-http`: a plain HTTPS request to `endpoint` with `Bearer <token>` (the token stored for `credentialKey`) in `tokenHeader` (default `authorization`) plus constant `headers`; streams and WebSockets pass through. |

Caching for `static`: files from the shared prefix, and files whose name carries a hash (a run of 8
or more letters and digits with at least one of each before the extension), are
`public, max-age=31536000, immutable`; everything else, HTML included, is
`public, max-age=0, must-revalidate` with its ETag.

WebSockets pass through for `worker`, `vm`, `http` and `invoke` with `bearer-http`. `invoke` with `aws-lambda` and `static` answer 426, as does a
route whose declared `limits.websockets` is false.

## Admin API

Only on `ADMIN_HOSTNAME`, only with `Authorization: Bearer <ADMIN_TOKEN>` (SHA-256 digests compared
without stopping early). A user host never reaches it: the hostname is checked before anything else.

| Method and path                                      | Body                                                              | Answer                                                                            |
| ---------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `PUT /__iw/admin/bundles/:environmentId`             | `HostingRouterBundle`                                             | 204; its hosts point at it, hosts it dropped stop resolving                       |
| `GET /__iw/admin/bundles/:environmentId`             | none                                                              | 200 bundle, or 404                                                                |
| `DELETE /__iw/admin/bundles/:environmentId`          | none                                                              | 204; its hosts answer 404                                                         |
| `PUT /__iw/admin/credentials/:credentialKey`         | `DeployRouterCredentials` (keys, or `{ bearerToken, expiresAt }`) | 204; sealed with AES-256-GCM under `CREDENTIALS_KEY` (the key as additional data) |
| `DELETE /__iw/admin/credentials/:credentialKey`      | none                                                              | 204                                                                               |
| `POST /__iw/admin/assets/missing`                    | `{ "keys": string[] }` (at most 1000)                             | `{ "missing": string[] }`                                                         |
| `PUT /__iw/admin/assets/<key...>`                    | the file; `content-type`, `content-length`                        | 204                                                                               |
| `DELETE /__iw/admin/assets?prefix=p/<projectId>/...` | none                                                              | 204, every key under the prefix                                                   |

A bundle is checked before it is stored: for this environment, version 1, a table for the current
release, every backend usable (a static prefix under its own project, HTTPS origins with no path,
an implemented invoke protocol), at most 1.5 MB. Asset keys are `p/<id>/r/<id>/<path>` or
`p/<id>/shared/<path>`, with no `.` or `..` segment.

## State

Three SQLite-backed Durable Object classes, thin shells (`src/durable.ts`) over `src/state.ts`:

- `EnvironmentRouter`, one per environment: the bundle and the hosts it last pointed at. A publish
  re-claims every host and releases the dropped ones, serialised with `blockConcurrencyWhile`.
- `HostDirectory`, one per hostname: which environment owns it. One per host, not one global
  directory, so no single object is on every request's cold path. Releasing a host only clears it
  while it still names the releasing environment.
- `CredentialStore`, one per credential key: one sealed value. The Worker seals before the object
  sees anything, and an isolate keeps an opened credential at most 60 s and never within 60 s of
  its expiry.

## Usage and logs

Every request writes an Analytics Engine point (dataset `hosting_router`, index the environment);
the tail Worker writes CPU and console points and the outbound Worker egress points, in one layout
documented at the top of `src/usage.ts`. A once-a-minute Cron Trigger reads the minute that ended
two minutes ago with the Analytics Engine SQL API (weighting by `_sample_interval`) and posts one
`HostingIngestBatch` (`usage[]` and `logs[]`) to `${INGEST_URL}/api/hosting-ingest` with
`INGEST_TOKEN`.

Why Analytics Engine and not a Durable Object aggregator: a data point is a non-blocking write in
the request's own isolate, with no extra hop and no single object every request of an environment
funnels through. The price is sampling at high volume, which `_sample_interval` corrects for in
counts and sums; the environment id is the index, so one busy site is sampled without touching
the others.

Log sampling:

- Request lines: every 5xx (up to 200 per environment per minute) and at most **20** others per
  environment per minute (`REQUEST_LOG_PER_MINUTE`), held per isolate and again when the minute is
  shaped.
- App lines (console and exceptions from user Workers): at most 20 per invocation and **100** per
  environment per minute (`APP_LOG_PER_MINUTE`), per isolate and again in the cron.

## Deploying

Once, per account:

```sh
npx wrangler dispatch-namespace create hosting
npx wrangler dispatch-namespace create hosting-staging
npx wrangler r2 bucket create infrawrench-hosting-assets
npx wrangler r2 bucket create infrawrench-hosting-assets-staging
```

Fill in the placeholders in the three configs (`USER_APP_DOMAIN.example`, `PLATFORM_DOMAIN.example`,
`CLOUDFLARE_ACCOUNT_ID`, and the staging ones), then set the router's secrets for each environment:

```sh
npx wrangler secret put ADMIN_TOKEN          # the control plane's HOSTING_ROUTER_ADMIN_TOKEN
npx wrangler secret put INGEST_TOKEN         # the control plane's HOSTING_INGEST_TOKEN
npx wrangler secret put CREDENTIALS_KEY      # openssl rand -base64 32
npx wrangler secret put ANALYTICS_API_TOKEN  # an API token with Account Analytics Read
npx wrangler secret put FLEET_ROUTER_TOKEN   # what the VM fleet expects as x-iw-router-token
```

Deploy the outbound Worker first (the router's namespace binding names it), then the others:

```sh
npx wrangler deploy -c wrangler.outbound.jsonc --env ""
npx wrangler deploy -c wrangler.tail.jsonc --env ""
npx wrangler deploy -c wrangler.jsonc --env ""
# and the same three with --env staging
```

CI: `.infrawrench/ci/hosting-router-deploy.yml` tests and dry-runs all three on a pull request, and
deploys them when started by hand from the CI tab on main.

The deploy engine uploads each user Worker with the tags from client-core's
`hostingWorkerScriptTags` (`org-`, `project-`, `env-`, `release-`, `service-`) and
`tail_consumers: [{ "service": "infrawrench-hosting-tail" }]`, which is how the tail Worker knows
whose output it is reading.

## Limits

- **Lambda payloads.** Invoke takes at most 6 MB synchronously, so a request body over 4.4 MB answers
  413 without calling; responses are buffered (no streaming, no WebSockets).
- **`http` with a `hostHeader`.** A Worker cannot send a Host header other than its URL's host, and
  TLS SNI follows the URL, so the router requests `https://<hostHeader>` with `cf.resolveOverride`
  naming the origin. Cloudflare honours `resolveOverride` only inside the router's own zone;
  elsewhere the `hostHeader` name's own DNS decides where the request lands.
- **`connect()`.** With an outbound Worker on the namespace, user Workers cannot open raw TCP with
  `connect()` except through Hyperdrive bindings. Databases go through Hyperdrive.
- **Usage lag.** Usage reaches the control plane two to three minutes after the fact. A minute whose
  report fails is not retried.

## What it never does

- Serves the admin API on a user host, or answers it without the bearer.
- Forwards an incoming `x-iw-*` header, or lets a backend's `x-iw-*` header reach the browser.
- Retries a request that is not GET, HEAD or OPTIONS.
- Stores a credential in the clear, returns one from any endpoint, or logs one.
- Reads an asset outside `p/<projectId>/` of the bundle's own project.
- Lets a user Worker's `fetch` reach a private, loopback, link-local or metadata address, or our
  own hostnames, or adds a credential of ours to it.
- Names an environment, project or backend in its own error pages.

## Development

```sh
pnpm --filter @infrawrench/client-core build   # the router imports client-core's dist
pnpm --filter @infrawrench/hosting-router typecheck
pnpm --filter @infrawrench/hosting-router test
npx wrangler deploy --dry-run -c wrangler.jsonc --env "" --outdir /tmp/router
```

Local secrets go in `.dev.vars` (gitignored).
