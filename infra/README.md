# Production infrastructure

Production uses Neon Postgres for application and analytics data.

- **Cloudflare Workers** serve the SPA and most of the API at
  `app.infrawrench.com/*`. See [Cloudflare edge](#cloudflare-edge).
- **AWS Lambda** handles Node work that finishes within a request.
  See [Lambda gateway](#lambda-gateway).
- **ECS Fargate** runs the [production scheduler](#production-scheduler)
  compiled from Pog to Rust.
- **AWS EC2**: the session gateway, two instances behind a Cloudflare Tunnel
  for WebSockets, SSE, PTYs and large uploads. See
  [AWS session gateway](#aws-session-gateway).
- **Oracle Cloud**: the `github-watcher`, on one Always Free VM. See
  [Oracle Cloud](#oracle-cloud).

GCP hosts the Artifact Registry for the web and GitHub watcher images and the
keyless CI identity that pushes them. Lambda and Fargate use ECR.
The CF Workers deployables (website, telemetry) are not part of this.

| Layer                                                                            | Owner                                     |
| -------------------------------------------------------------------------------- | ----------------------------------------- |
| Registry, CI identity, Lambda, Fargate, session gateway, Oracle VM, edge secrets | `infra/terraform` (applied manually)      |
| Images `web` / `github-watcher`, tagged `:<commit sha>`                          | `.github/workflows/web-deploy.yml`        |
| Container registry `registry.infrawrench.com` (CF Worker + R2)                   | `infra/registry` (deployed manually)      |
| Image `bastion-agent`, tagged `:<commit sha>` + `:latest`                        | `.infrawrench/ci/bastion-deploy.yml`      |
| Workflow egress proxy `egress.infrawrench.com` (CF Worker)                       | `.infrawrench/ci/egress-proxy-deploy.yml` |
| Edge Worker `infrawrench-web`                                                    | `.github/workflows/web-deploy.yml`        |
| Native scheduler image, pinned by digest                                         | `.github/workflows/pog-poller.yml`        |
| Lambda image `lambda`, tagged `:<commit sha>`                                    | `.github/workflows/web-deploy.yml`        |

**The egress proxy is deliberately not on the gateways.** Workflow `fetch()`
runs in a web or scheduler sandbox. If the gateway made the request, every
workflow would be one URL away from the gateway's own network and the cloud
metadata server on 169.254.169.254. The request is handed to a Cloudflare
Worker instead (`app/packages/egress-proxy`), which has no route into a VPC.
The gateways find it via `WORKFLOW_FETCH_PROXY_URL` /
`WORKFLOW_FETCH_PROXY_TOKEN` in `app_env`; with those unset, workflow
`fetch()` fails rather than falling back to an in-process request.

History: this replaced a DigitalOcean DOKS stack (destroyed 2026-07-25), whose
successor, a regional GKE cluster running `web`, `poller` and
`github-watcher` from the manifests in `infra/k8s`, was emptied by 2026-10-13
and removed on 2026-11-17 along with `infra/k8s`. Git history has both.

## What is left on GCP

- **Artifact Registry** (`main.tf`): `build-push` builds each image here first;
  `deploy-aws-web` and `deploy-oci` copy them on to ECR and OCIR. It keeps the
  30 most recent versions per image and deletes anything older than 90 days.
- **Keyless CI** (`ci.tf`). GitHub's OIDC token is exchanged for short-lived
  credentials on a CI service account via Workload Identity Federation,
  restricted to `main` of this repository and to jobs running under the
  `production` GitHub environment. No GCP JSON key exists in repo secrets. The
  account can push to the registry and nothing else.

## One-time bootstrap

1. **Terraform**: authenticate as a principal with Owner (or Project IAM
   Admin + Artifact Registry Admin) on the project, plus AWS and Oracle
   credentials for the sections below:

   ```sh
   gcloud auth application-default login
   cd infra/terraform
   cp terraform.tfvars.example terraform.tfvars   # fill in project_id + app_env
   terraform init && terraform apply
   ```

   If the project has never had these APIs enabled, `apply` can fail once on
   API-not-enabled while the enablement propagates; re-run it.

2. **GitHub repo settings**: the GCP variables are terraform outputs:

   ```sh
   terraform output   # registry_endpoint, ci_service_account,
                      # workload_identity_provider
   ```

   - Environment: create `production` (Settings, Environments) with a
     deployment branch rule allowing only `main`; add required reviewers if
     deploys should wait for approval. Every `web-deploy` job runs under it,
     and the Workload Identity condition rejects any job that does not.
   - Environment secret (on `production`, not the repository):
     `PROD_DATABASE_URL`
   - Repository variables: `GCP_WORKLOAD_IDENTITY_PROVIDER`,
     `GCP_SERVICE_ACCOUNT`, `AR_REGISTRY`, plus `GCP_REGION` if the registry
     is not in us-east4. The Lambda, AWS, Oracle and edge sections below add
     their own.

3. **Allowlists**: if Neon's IP allow is enabled, add the Lambda VPC's
   `lambda_egress_ip` output, which the Lambda functions and the session
   gateway both leave from.

4. **First deploy**: push to `main` (or run the `web-deploy` workflow
   manually). CI builds the three images, tags them with the commit SHA, pushes
   to Artifact Registry, runs drizzle migrations against Neon, then runs each
   enabled deploy job.

## The default compute service account

The project's default compute account, on most projects
`<project-number>-compute@developer.gserviceaccount.com`, was granted
**project Editor** automatically when the Compute Engine API was enabled.
Terraform never created that binding and deliberately does not remove it,
because things outside this config (a VM created by hand, an old Cloud
Function) may run as that account. **Manual step:**

1. Find what uses the default account:
   `gcloud compute instances list --format='table(name,serviceAccounts[].email)'`,
   plus Cloud Functions, Cloud Run and Dataflow if the project uses them.
2. If nothing does, remove the grant:
   `gcloud projects remove-iam-policy-binding <project> --member='serviceAccount:<number>-compute@developer.gserviceaccount.com' --role=roles/editor`.
   Projects old enough to have the legacy
   `<number>@cloudbuild.gserviceaccount.com` account should apply the same
   check to it.

The org policy `iam.automaticIamGrantsForDefaultServiceAccounts` stops new
projects from granting Editor to begin with.

## Cloudflare edge

Most of the web app runs on a Cloudflare Worker, with the web Lambda
and the AWS session gateway as the Node **gateway** for what a
Worker cannot do: socket database
drivers, SSH and SFTP, kubectl and k9s, Docker, bastion agents, shared
consoles, Linux app streams, chat and the workflow isolate. KNOWLEDGE.md
("Edge/gateway split") explains the mechanism; this section is the runbook.

- **`infrawrench-web`** (`app/packages/web/edge`) sits on the
  `app.infrawrench.com/*` route _in front of_ the origin. It serves the SPA
  from static assets, runs the API itself, sends Node work to the Lambda,
  and forwards session work to the origin with a plain `fetch(request)`,
  which a Worker's subrequest to its own route sends to the origin (the
  session gateway's tunnel) rather than back through the Worker. The bastion
  agents and desktop clients keep connecting to the same URL.
  The Worker reaches Postgres, including the analytics tables, through
  **Hyperdrive**.

### Provisioning (once)

Run wrangler from the web package (`pnpm --filter @infrawrench/web exec
wrangler ...`) on the Infrawrench Production account.

1. **Neon must accept Hyperdrive.** Hyperdrive connects from Cloudflare's
   network, not the Cloud NAT address. The `core` project has no IP allowlist
   (checked 2026-10-06), so nothing is needed today; if one is ever added it
   must cover Hyperdrive and the GitHub-hosted runners that run migrations,
   neither of which has a fixed address.
2. **Hyperdrive**, pointed at Neon's _direct_ endpoint (not `-pooler`;
   Hyperdrive is the pool), with query caching off:
   `wrangler hyperdrive create infrawrench-db --caching-disabled --connection-string="postgres://…"`.
   Hyperdrive never drops a cached read when a write lands, so with caching
   on (its default, a minute) a page refetched after a save, or after a live
   update says something changed, shows the row from before. It was on
   until 2026-11-30, and turning it off (`wrangler hyperdrive update <id>
--caching-disabled`) is what fixed the app and the forge reading stale
   state everywhere.
3. Replace `HYPERDRIVE_ID` in `app/packages/web/edge/wrangler.jsonc` with the
   id from step 2 and commit it.
4. Set the repo variable `EDGE_DEPLOY_ENABLED=true`. The next main push runs
   `deploy-edge` after `deploy-lambda`. Using the Lambda gateway's repository
   variables, the job reads the edge-env secret from AWS Secrets Manager and
   uploads it to the web Worker.

### Web routing

The web Worker runs close to the database and loads plugin metadata only.
Measure per-request CPU with `wrangler tail` after changing what the API loads.

To roll back web routing, remove the web Worker route so requests go to the session gateway. Scheduler ownership is independent of web routing.

### Day-2

- **Secrets** still rotate through `app_env`. The web Worker picks up a change on
  the next `deploy-edge` run; to push one without a code change, re-run the
  workflow.
- **An account stuck on the gateway** (`requires_gateway = true`) is
  harmless, the gateway can do everything, but `gateway_reason` says why it
  moved, and setting the flag back to false lets the edge try again.
- **A write that 503s** with "could not be completed here" reached a Node-only
  path on the edge. The Worker logs `[edge] <method> <path> reached a
gateway-only path`; add the route to `src/edge/gateway-routes.ts`.

## ombud.io (Ombud by Infrawrench)

The forge (`git/`) is one Worker, `infrawrench-git` (`git/packages/worker`),
on the Infrawrench Production account: the UI as static assets, the API, Git
over HTTPS, and Git over SSH through a Spectrum application. It reads the
app's Postgres through the app's Hyperdrive and keeps repositories in R2 and
one Durable Object each. `git/packages/worker/README.md` lists every binding,
variable and secret and what breaks without each; this section is how they
come to exist.

`infra/git/setup.mjs` does the Cloudflare part through the API. It reads the
names from the Worker's `wrangler.jsonc`, looks before it changes anything, so
it can be run again at any point, and prints no secret. `--dry-run` prints
every request it would send and sends none:

```sh
node infra/git/setup.mjs --dry-run
```

It needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the
environment. The token: Workers Scripts, Workers R2 Storage and Queues (edit)
and Hyperdrive (read) on the account; Zone (read) and Zone Settings (edit) on
`ombud.io` and `infrawrench.com`, which is what Spectrum's API asks for.

### Provisioning (once)

1. **WorkOS** (dashboard, production environment, **Redirects**): add the
   redirect URI `https://ombud.io/auth/callback` and the sign-out
   redirect `https://ombud.io/`. The forge uses the app's client,
   so there is no new key; without the redirect URI WorkOS refuses the
   sign-in before it shows a page.
2. **The app's side of CI**: `GIT_JOB_TOKEN_KEY` in `app_env`
   (`terraform.tfvars.example` says how to make one), `terraform apply`. The
   Worker gets the same value from there at each deploy. Skip it and the
   deploy stops, naming the key.
3. **Bucket, queues and the Worker's own secrets**:

   ```sh
   node infra/git/setup.mjs
   ```

   - R2 bucket `infrawrench-git` (`--location` picks the hint; `enam` by
     default, next to the database).
   - Queues `infrawrench-git-events`, `infrawrench-git-reviews` (review
     agents' runs), `infrawrench-git-jobs` (push mirrors and issue imports),
     `infrawrench-git-static` (static checks and cryptography inventory scans)
     and `infrawrench-git-events-dlq`: every queue
     `wrangler.jsonc` names. The consumers' settings are the Worker's
     `wrangler.jsonc` and arrive with the deploy. A queue added there later
     is made by running the script again (`--only queues`) before the deploy
     that binds it.
   - It checks that the Hyperdrive in `wrangler.jsonc` exists and has query
     caching off, and creates nothing. It is the forge's own,
     `infrawrench-git-db`: the same origin as the app's `infrawrench-db`
     ("Cloudflare edge" above; the forge's tables are in the app's
     database) but made with `--caching-disabled`, because Hyperdrive
     never drops a cached read when a write lands and the forge must read
     its own writes (a branch page marked ready for review read as a draft
     again for up to a minute on the cached one). Make it once, before the
     first deploy, with the same origin, user and password as
     `infrawrench-db`: `wrangler hyperdrive create infrawrench-git-db
--caching-disabled --origin-connection-limit 20` and the origin flags,
     or a `POST` to the Hyperdrive API with the password in the body, then
     put its id in `wrangler.jsonc`.
   - `WORKOS_COOKIE_PASSWORD` (48 random bytes) and `SSH_HOST_KEY`: an
     ed25519 key from `ssh-keygen -t ed25519`, stored with `wrangler secret
put` and deleted from disk. Both are made only when absent and never
     replaced. The script prints the host key's public half and fingerprint:
     keep them, they are what people check a first connection against. The
     Worker does not exist yet at this point, and `wrangler secret put` makes
     it, empty, to hold them.

4. **Deploy**: set the repo variable `GIT_DEPLOY_ENABLED=true` and run
   `git-deploy` (Actions, **Run workflow**), or push to `main`. It needs the
   Lambda gateway's repository variables to read the edge-env secret, as
   `deploy-edge` does, and the `CLOUDFLARE_API_TOKEN` secret must cover this
   Worker (the workflow's header lists the permissions). The deploy attaches
   the custom domains `ombud.io`, `www.ombud.io`, and `git.infrawrench.com`
   (`www.ombud.io` redirects to `ombud.io`; `git.infrawrench.com` redirects
   browser routes to `ombud.io` and keeps serving Git smart HTTP, Terraform,
   webhooks, and MCP directly so existing remotes and credentials keep
   working), creates the Durable Object class
   and attaches the queue consumer.
5. **Check HTTPS** before opening SSH: sign in at `https://ombud.io`,
   create a repository, push to it with a personal access token.
6. **Spectrum**, which needs the deployed Worker's tag:

   ```sh
   node infra/git/setup.mjs --only spectrum
   ```

   It ensures a Spectrum application per SSH host (`dns`
   `{ "type": "CNAME", "name": <host> }`, `protocol` `tcp/22`,
   `traffic_type` `worker`, `origin_worker_id` the Worker's 32-character tag
   from `GET /accounts/$ACCOUNT_ID/workers/scripts`): `ssh.ombud.io` on the
   `ombud.io` zone, and the legacy `ssh.git.infrawrench.com` on the
   `infrawrench.com` zone so existing SSH remotes keep working against the
   same Worker and host key. Worker origins are a public beta, on one TCP
   port, without Proxy Protocol. A Pro or Business zone gets one such
   application; an Enterprise zone gets them only with Spectrum Enterprise,
   which is an add-on to the zone's plan. `infrawrench.com` is an Enterprise
   zone with it, and its application (`eaa192f792a146c9b4108640ecc2d0e0`) was
   made on 2026-11-30.

   The primary name is `ssh.ombud.io`, not the site's: Cloudflare refuses
   a Spectrum application on a name that already has a proxied record, and
   the site's name is the Worker's custom domain. Clone URLs follow
   `SSH_HOST`, so the two cannot disagree; `ssh.git.infrawrench.com` stays
   attached alongside it.

   The script finds the tag by listing the account's Workers, so its token
   needs Workers Scripts (read) as well; one that cannot see them gets "not
   deployed yet".

7. **Check SSH**: `ssh -T git@<SSH_HOST>` should print the host key's
   fingerprint from step 3 to accept, then the forge's greeting. Then clone
   and push over SSH, including a push of a few hundred megabytes: the
   Durable Object's full-duplex `fetch` is the one thing the local tests
   cannot confirm for production (`git/packages/worker/NOTES.md`, "Where
   things run"). Cloudflare documents `socket.opened.remoteAddress` as the
   client's address for a connection Spectrum delivers, which the limit on
   failed sign-ins is keyed by (`transport/ssh/rate-limit.ts`); `wrangler
tail` shows it if in doubt.

### GitHub sync (optional, once)

GitHub sync (`git/packages/worker/NOTES.md`, "GitHub sync") acts through a
GitHub App of the forge's own; the app's CI GitHub App sends its webhooks to
app.infrawrench.com and is not used. Make it under the GitHub organization
that should own it (Settings > Developer settings > GitHub Apps > New):

- **Callback URL** `https://ombud.io/auth/github/callback`, with
  **Expire user authorization tokens** on and **Request user authorization
  (OAuth) during installation** off (people connect from Settings > GitHub).
- **Webhook URL** `https://ombud.io/-/github/webhook`, with a
  secret of 32 random bytes.
- **Repository permissions**: Contents, Issues, Pull requests and Commit
  statuses read and write; Workflows write (a push that changes
  `.github/workflows` is refused without it); Checks read; Metadata read.
- **Events**: Push, Create, Delete, Issues, Issue comment, Pull request,
  Label, Status, Check run, Repository. GitHub sends installation events by
  itself.
- **Where it can be installed**: any account.

Then set the Worker's six secrets from its page (the numeric App ID, the
URL name, the client id, a new client secret, a new private key as GitHub
downloads it, and the webhook secret). They are the Worker's own and no
deploy touches them:

```sh
cd git/packages/worker
for name in GITHUB_SYNC_APP_ID GITHUB_SYNC_APP_SLUG GITHUB_SYNC_CLIENT_ID \
  GITHUB_SYNC_CLIENT_SECRET GITHUB_SYNC_WEBHOOK_SECRET; do
  pnpm exec wrangler secret put "$name"
done
pnpm exec wrangler secret put GITHUB_SYNC_PRIVATE_KEY < /path/to/the-app.private-key.pem
```

Delete the downloaded key afterwards. Without all six, Settings > GitHub
says sync is not set up and nothing else changes. Rotating the private key
or the client secret is the same `wrangler secret put`.

### Day-2

- **Deploys** follow pushes to `main` that touch `git/**` or what the Worker
  and the UI are built from. A deploy waits up to twenty minutes for the
  commit's newest migration to be in the database (`web-deploy`'s `migrate`
  job applies it) and fails rather than run ahead of the schema.
- **Secrets shared with the app** rotate through `app_env`: `terraform apply`,
  then re-run `git-deploy`. `GIT_JOB_TOKEN_KEY` changes on both sides in that
  order, and runs being cloned in between fail; retry them.
- **The SSH host key is not rotated.** A new one makes every client that has
  connected before refuse to. If it must change (it leaked), delete the
  secret, run `node infra/git/setup.mjs --only secrets`, deploy, and publish
  the new fingerprint.
- **Review agents** need `CLOUDFLARE_ACCOUNT_ID`, `AI_GATEWAY_ID` and
  `AI_GATEWAY_TOKEN` in `app_env` (the app's own, for AI chat): the deploy
  passes them on and warns when one is missing, and without them no review
  runs. What a run uses is billed from the organisation's AI spend; the
  Stripe meter event is sent by the app's poller (`git-storage` pass), not
  the Worker.
- **A push event that failed five deliveries** is in
  `infrawrench-git-events-dlq`. Nothing consumes it: read it with
  `wrangler queues` to see what the consumer could not process. The
  repository itself is unaffected (the refs moved before the event was sent).
- **Rollback**: `wrangler rollback` in `git/packages/worker` returns to the
  previous version; Durable Object storage and R2 are not rolled back, and
  neither needs to be for a code change. Setting `GIT_DEPLOY_ENABLED` to
  anything else stops further deploys.
- **Turning SSH off**: delete the Spectrum application (dashboard, or
  `DELETE /zones/$ZONE_ID/spectrum/apps/$APP_ID`). HTTPS is untouched.

## Production scheduler

One private Fargate task runs the [Pog scheduler](../pog/packages/api/src/poller.pog) compiled to Rust in the Lambda VPC. The scheduler and its workflow sandboxes share 2 vCPUs and 4 GiB of memory. The cluster, service and task family share the name `infrawrench-prod-lambda-pog-poller`. The task has no public IP, inbound security-group rules or application IAM role. It uses the existing NAT address. ECS reads the current production `app-env` secret at startup. Replace the task after rotating that secret.

The image runs a single native executable as an unprivileged user. Each scheduled workflow starts the same executable with `--workflow` and a clean environment. It runs saved TypeScript inside QuickJS and asks the parent for authorized operations. The parent alone holds the database and cloud credentials. Node and Bun are build tools only.

Web deployments update the web gateway independently. Only the [scheduler workflow](../.github/workflows/pog-poller.yml) publishes scheduler images. Terraform sets the task count with `pog_poller.owner`. Use `paused` to keep a published image at zero tasks or `pog` to run one task.

**Upgrading an existing installation**. Keep the old Cloudflare poller paused and the legacy EventBridge schedule disabled. Wait for in-flight Lambda invocations to finish before starting the native scheduler. The next Terraform apply removes the old schedule, its invoke role and policy, the poller Lambda and its log group. Export any logs you need before applying. The retired Cloudflare Worker is outside Terraform.

### Publish and promote

1. With the production state in `infra/terraform`, place `pog_poller = {}` in an ignored `poller.auto.tfvars` and apply the reviewed plan once. This adds an immutable ECR repository and push access for the existing CI role. Keep the file with the production state. Omitting `pog_poller` removes the scheduler resources.
2. Run [Publish Pog production poller](../.github/workflows/pog-poller.yml) on `main`. The production variable `POG_COMPILER_DIGEST` pins the Pog v0.1 toolchain from Ombud. The job builds the Rust target, tests the isolated workflow protocol, then exercises the ECS health check, cron queue, lease takeover and shutdown against a disposable migrated PostgreSQL database. It has no ECS rollout permissions. Match the tag to the commit and copy the published digest into the private variables file.

   ```hcl
   pog_poller = {
     image_digest = "sha256:<64 hex digits from the publish job>"
     owner        = "paused"
   }
   ```

3. Apply the reviewed standby plan. Verify zero desired and running tasks. Check that no other scheduler is claiming work.
4. Set `owner = "pog"` and apply the plan that raises only the service's desired count. Verify one healthy task on the requested digest and one fresh `background:work` database lease. Check account freshness, sync failures, overdue schedules, feed freshness and workflow outcomes.

For later Pog releases, change only the digest while keeping `owner = "pog"`. ECS stops the old task before starting the new one. The old process stops claiming, drains for up to 90 seconds, cancels remaining sandboxes and releases its lease. An unclean exit leaves a 60-second lease. The replacement's private health endpoint returns 503 until it has a recent leadership heartbeat and a working database.

### Verify and roll back

```sh
name=infrawrench-prod-lambda-pog-poller
aws ecs describe-services --cluster "$name" --services "$name" \
  --query 'services[0].[desiredCount,runningCount,pendingCount,deployments[].rolloutState]'
aws logs tail "/ecs/$name" --since 10m --filter-pattern '{ $.event = "poller.minute" }'
aws logs tail "/ecs/$name" --since 10m --filter-pattern '{ $.event = "poller.process" }'
```

The minute summary records pass durations, work still running and cron claims, completions, failures and deferrals. Deferrals count each time a due row waits for a slot, so several can belong to one workflow. A `poller.workflow` record contains elapsed time and a coarse failure category. Neither event includes workflow source or arguments.

Look for `runtime=rust` in the `poller.start` event and match the release to the published tag. The `poller.process` sample reports the parent process's peak resident memory in MiB (`peakRssMiB`) and CPU use as a percentage of one core (`cpuPercent`). ECS reports CPU use for the whole task, including the sandbox processes, as a percentage of the allocated two cores. Compare the two over the same minutes when investigating delays.

For a bad image, keep `owner = "pog"` and restore the last known good native digest. To pause all scheduled work, apply `owner = "paused"` with the digest still set. Wait for the task to reach `STOPPED` and the lease to expire or disappear. Restore `pog` to resume, then repeat the health and freshness checks.

## Lambda gateway

The Node half of the edge split is two tiers. The **Lambda gateway** runs on
AWS Lambda and takes the Node work that finishes within a request; the
**session gateway** on AWS EC2 takes what needs a long-lived process.
KNOWLEDGE.md ("Edge/gateway split") explains the routing; this is the runbook.

| Work                                                                                                                      | Runs on                              |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Most of the API                                                                                                           | `infrawrench-web` Worker             |
| Plugin calls (the web Worker carries no plugin code), socket drivers, request-scoped SSH, account writes, OAuth, webhooks | Lambda `infrawrench-prod-lambda-web` |
| WebSockets, bastion agents and bastion-bound accounts, shared consoles, Linux apps, MCP, chat, deploys, storage uploads   | AWS session gateway (`aws-web.tf`)   |
| Production scheduler                                                                                                      | ECS Fargate, Pog compiled to Rust    |
| `github-watcher` (deploys run up to 20 minutes, past Lambda's 15)                                                         | Oracle Cloud VM (`oci.tf`)           |

- **The web image** (`infra/docker/lambda.Dockerfile`) uses the OS-only
  `provided.al2023` image with Amazon Linux's Node and our own runtime client.
  Its function URL uses `RESPONSE_STREAM` mode on the `live` alias.
- **The web function runs on SnapStart.** Init (the whole API with every
  plugin) runs once when a version is published, and new environments resume
  from a snapshot of it in about a second instead of a ~30-second cold start.
  Only published versions have snapshots, which is why the URL serves the
  `live` alias. KNOWLEDGE.md ("Lambda gateway") has why the runtime and the
  base image are what they are.
- **The function URL is public**, so the web function refuses any request
  without `LAMBDA_GATEWAY_SECRET`, which only the Worker holds. Terraform
  generates it and merges it, with the URL, into the edge-env secret, which is
  how the Worker gets both.
- **`app_env` stays the one place a value lives.** Terraform writes it to a
  Secrets Manager secret the function loads at cold start, merged with
  `lambda_app_env` for the few values that must differ there.
- **Egress** leaves through a NAT gateway with one Elastic IP
  (`lambda_egress_ip`). Allowlist it wherever the stack needs a fixed source
  address; the session gateway leaves through the same NAT.

### Provisioning (once)

1. **Neon pooler.** Point `lambda_app_env.DATABASE_URL` at the `-pooler`
   endpoint. Every warm execution environment holds its own small pool, and
   the pooler keeps that from eating the compute's connection limit.
2. **Terraform**, with AWS credentials for the target account:
   `lambda_enabled = true`, then `terraform apply`. This creates the ECR
   repository, the secret, the VPC and NAT, the roles and GitHub's OIDC
   provider (set `aws_github_oidc_provider_arn` instead if the account
   already has one). The function needs an image before Terraform can create it.
3. **GitHub**: repository variables `LAMBDA_ECR_REPOSITORY` and
   `AWS_LAMBDA_CI_ROLE_ARN` from the outputs (plus `AWS_REGION` if not
   us-east-2), then `LAMBDA_DEPLOY_ENABLED=true`. The next deploy pushes the
   image and reports that the function does not exist yet.
4. **Terraform again** with `lambda_initial_image_tag` set to that commit SHA.
   Terraform creates the web function and its URL, then adds
   `LAMBDA_GATEWAY_URL` to the edge-env secret.
5. **Smoke test** before the Worker uses it: a request to the function URL
   without the secret must answer 403. `GET /healthz` with the
   `x-iw-gateway-secret` header answers `ok`. The apply that creates the
   function also publishes version 1 and its snapshot, which takes a minute
   or two; the URL answers once it is done.

### Route web requests

Re-run `deploy-edge` to give the Worker `LAMBDA_GATEWAY_URL`. Watch the web
function's logs and the Worker's `wrangler tail`. A 421 from the Lambda signals
a handoff to the session gateway. To roll back, restore the previous web
`live` alias. The [production scheduler](#production-scheduler) has its own release cycle.

### Day-2

- **Code** deploys with every main push (`deploy-lambda`, before the Worker).
  Terraform ignores `image_uri`, so an apply never rolls code back. For the
  web function the job also publishes a version, waits for its snapshot,
  moves `live` to it and deletes all but the newest three versions.
- **A deploy that fails at "Publish the web function"** left `live` where it
  was; nothing is serving the new version. The job prints the version's
  state reason and the init log is in `/aws/lambda/infrawrench-prod-lambda-web`.
  The usual cause is init drawing randomness (`[lambda-runtime] refusing the
snapshot`, with the call sites): load the module that does it lazily.
- **Rolling the web function back** is moving the alias:
  `aws lambda update-alias --function-name infrawrench-prod-lambda-web --name live --function-version <n>`.
  The previous two versions are kept for this; the next deploy moves it on.
- **Configuration**: edit `app_env` or `lambda_app_env`, `terraform apply`.
  The secret version in the function environment triggers a new web
  version and snapshot. Replace the Fargate task to pick up the rotated
  secret as well.
- **Cold starts** resume the web function from its snapshot in about a second.
- **A Lambda request that 503s** with "could not be completed here" wrote to
  the database and then reached a bastion agent. The path should go to the
  session gateway: add it to the `SESSION_ROUTES` list in
  `src/edge/gateway-routes.ts`.

## AWS session gateway

The session gateway (the third tier, after the edge Worker and the Lambda:
WebSockets, SSE, SSH and kubectl PTYs, uploads over 4 MiB) runs on two AWS
t4g.medium instances, in place of the GKE `web` Deployment it replaced on
2026-10-13. Terraform is `infra/terraform/aws-web.tf`; the instances' side is
`infra/vm/`.

- **Where**: one instance per availability zone in the Lambda VPC's private
  subnets. No public address, nothing can connect in, and they egress through
  the Lambda's NAT Elastic IP (`terraform output lambda_egress_ip`), the one
  address to allowlist for everything Infrawrench runs on AWS.
- **Traffic and failover**: each runs the web image and a connector for the
  Cloudflare Tunnel `infrawrench-session-gateway`, whose routes are
  `app.infrawrench.com` and `session-gateway.infrawrench.com` (a test
  hostname that skips the Worker) to `http://localhost:3000`.
  `app.infrawrench.com` is a proxied CNAME to the tunnel, so the Worker's
  `fetch(request)` to its own host lands there. Cloudflare spreads requests
  over the connected replicas; an instance that dies drops out, and so does
  one whose app fails `/healthz`, because the agent stops its connector.
  Verified on 2026-10-13: 200 requests through one instance going down, none
  failed, and the agent brought it back within a minute.
- **State across the two**: a bastion agent's connection and a shared
  console's pty live in one process; the other instance reaches them through
  the realtime relay (KNOWLEDGE.md, "Realtime relay"), so the tunnel's lack of
  affinity costs nothing. Needs `APP_URL` and `INTERNAL_RELAY_SECRET` in
  `app_env`.
- **Configuration**: the Lambda's own Secrets Manager secret (`app_env` merged
  with `lambda_app_env`), read through the instance role. The tunnel token and
  the agent itself are in a private S3 bucket.
- **Deploys**: CI's `deploy-aws-web` job copies each deploy's
  `web:<sha>-arm64` (built on an arm runner) from Artifact Registry to the
  session ECR repository as `session-arm64`. Each instance's agent
  (`infra/vm/agent.sh`, every minute) pulls it and restarts on a new image id;
  web-2 waits three minutes after web-1, and an instance's connector is down
  while its app restarts. ECR keeps the last ten images.

### Day-2

- **Shell**: `aws ssm start-session --target <id>` (`terraform output
aws_web_instances`). No SSH. Then `sudo docker logs app`, `sudo docker logs
cloudflared`, `sudo journalctl -u infrawrench-agent`.
- **Configuration change**: edit `app_env` or `lambda_app_env`, `terraform
apply`; the agents restart the app within a minute.
- **Agent change**: edit `infra/vm/agent.sh`, `terraform apply` (it is an S3
  object). Changes to `cloud-init-aws.yaml` only reach new instances.

## Oracle Cloud

The github-watcher runs on an Oracle Cloud Always Free micro VM
(`infra/terraform/oci.tf`), in place of the GKE `github-watcher` Deployment
it replaced. It runs the same agent (`infra/vm/agent.sh`) and follows
`github-watcher:oci` in OCIR, which CI's `deploy-oci` job sets after each
deploy and prunes of untagged images. Oracle's free Ampere capacity in
us-ashburn-1 was exhausted in every availability domain for days, which is
why the session gateway went to AWS instead. SSH as `ubuntu` from
`oci_admin_cidrs`; `terraform output oci_instances`.

## Day-2 notes

- **Deploys are push-to-main.** Every deploy is a full image rebuild pinned to
  the commit SHA. The Lambda's `live` alias names the version serving, the
  session gateway and the Oracle VM follow a moving tag (`session-arm64`,
  `github-watcher:oci`) that CI points at each commit, and rolling back is
  reverting the commit (or, for the Lambda, moving the alias).
- **Secrets rotate through terraform**: edit `app_env` in `terraform.tfvars`
  and `terraform apply`. The Lambda functions get a new configuration, the VM
  agents restart their app within a minute, and the Workers pick it up on the
  next `deploy-edge` run (re-run the workflow to push one without a code
  change).
- **Migrations run before the deploy jobs**, so schema changes must be
  backward-compatible with the previous release (expand, deploy, contract).
- **Image retention**: Artifact Registry keeps the 30 most recent versions per
  image and deletes anything older than 90 days. Rollback targets beyond that
  window need a rebuild.
- Terraform state is local by default; move it to a remote backend before a
  second operator touches this.
