# Infrawrench in Pog

`packages` holds the server (`api`), screens (`ui`, `ui-core`) and provider plugins (`providers`, `plugin-base`). The `api`, `web` and `desktop` programs live in `apps`.

Use `.pog` for source files. The repository's `pog.toml` lists the workspace members, and each package has its own `pog.toml`. Build the compiler in a separate Pog checkout and put `target/release` on your `PATH`. For a checkout at `~/pog`, run these commands from the Infrawrench worktree.

```sh
(cd ~/pog/runtime/ts && bun install --frozen-lockfile)
(cd ~/pog && cargo build --release --locked)
export PATH="$HOME/pog/target/release:$PATH"
pnpm install --frozen-lockfile --filter @infrawrench/web... --filter .
node pog/scripts/link-dependencies.mjs
pnpm --filter @infrawrench/web build
pog test .
pnpm --filter @infrawrench/web start
```

The web package runs the Pog compiler and packages the browser, API and workflow runner together. Use `pnpm --filter @infrawrench/web dev` for local development with the web environment file. The standalone server listens on port 3000 by default. Run the scheduler separately. The package also owns the [Pog migration tool](../app/packages/web/scripts/migrate.pog), the OpenAPI document and the [SDK generators](../app/packages/web/scripts/sdk). The native desktop and CLI have independent local builds.

## Running tools

Standalone scripts use `pog run`. Put compiler options before `--` and program arguments after it. Run these in `app/packages/web` with the current source build of Pog.

```sh
pog run scripts/migrate.pog --platform node -- check
pog run scripts/generate-openapi.pog --platform node -- --check
pog run scripts/generate-sdk.pog --platform node -- --list
```

The web package commands work with both compilers. [run-tool.sh](../app/packages/web/scripts/run-tool.sh) checks for argument forwarding before executing the program. It uses `pog run` with a current build or `pog build` and Node with the pinned v0.1 Linux release. It never retries a failed command.

```sh
pnpm --filter @infrawrench/web db:check
pnpm --filter @infrawrench/web test:sdk
pnpm --filter @infrawrench/web generate:sdk -- --list
```

## Supporting services

The [bastion agent](../app/packages/bastion-agent) runs a bundled Node program on the customer's network. It compiles [the same destination policy](packages/api/src/bastion_policy.pog) as the server. Use `pnpm --filter @infrawrench/bastion-agent test` to check the protocol, DNS rules and a local WebSocket connection to the packaged program.

The [egress proxy](../app/packages/egress-proxy) handles outbound HTTP calls. The [telemetry Worker](../app/packages/telemetry) records desktop pings via Hyperdrive. Both compile Pog before Wrangler bundles the Worker. Their release jobs run independently of web and desktop.

## Native desktop and CLI

The native client uses the same shared UI and `https://app.infrawrench.com` as the web build. The desktop release workflow builds on macOS, Linux and Windows, with separate x64 and ARM64 runners. Web deployments do not publish a desktop release.

Desktop terminals use libghostty-vt for the terminal grid and GPUI for rendering. Web terminals still use xterm.js. Build with a Pog compiler that emits `ghostty.sh`. The packaging script uses this helper to link the static library, then includes the license notices in the app bundle. The first build needs internet access for Ghostty unless a compatible static library is already available through `pkg-config` or the local cache.

From the repository root on macOS, use Node 22.24.0, Bun and the compiler revision in [the desktop workflow](../.github/workflows/desktop-build.yml). The separately distributed CLI embeds Node 22 on Mac to support macOS 13.0. Use Node 24.22.1 for Linux and Windows. Leave the signing environment unset for a local, ad hoc signature. On Linux or Windows, substitute `linux` or `windows` for `macos` and install the corresponding native dependencies from the workflow.

```sh
pnpm install --frozen-lockfile
pog workspace build . --filter @infrawrench/pog-desktop --target rust --platform macos --force
node pog/scripts/package-desktop.mjs
```

The build writes `pog/dist/desktop/Infrawrench.app` on macOS and `pog/dist/desktop/unpacked` elsewhere. The main executable accepts `--cli` and runs the Rust build of `app/packages/cli/src` before initializing the desktop UI. The v2 launcher keeps working. The npm package and standalone binary use the Node build of the same commands. Both builds use the same encrypted CLI profile, separate from the desktop UI’s cloud login.

The desktop includes all CLI code at build time. `app/packages/cli/native` supplies terminal, file, Git and login callback operations. `build-parser.mjs` bundles the shared JSON and YAML source-range parser into the executable. It runs in an isolated QuickJS context when a structured Git filter needs it. No Node installation, helper download or runtime cache is required. Use `node pog/scripts/package-desktop.mjs --release` in the release environment to also build the standalone CLI archives and desktop installers.

The [desktop workflow](../.github/workflows/desktop-build.yml) runs `--release --compile-only` and `--release --package-only` separately. Each compile job reports its time and cache result in the run summary. A cache hit reuses Cargo dependencies for the target. Cargo records the path to registry sources, so keep the Cargo home directory stable across builds. Linux uses `/out/cargo` in the builder container. The generated app, standalone CLI and release files stay out of that cache.

Both Mac compile jobs run on Apple Silicon. The Intel build sets `DESKTOP_ARCH=x64` and requires `rustup target add x86_64-apple-darwin`. Each signing job downloads its own `unsigned-mac-<arch>` artifact from the same run and checks the app version, commit, compiler revision, platform, release mode and Mach-O architecture. Signing, notarization and tests run on the target CPU. If the network drops during notarization, the job retries the interrupted operation. Use **Re-run failed jobs** while the unsigned artifacts are available to repeat packaging without rebuilding Rust.

Linux release builds also need Docker. The packaging script compiles against glibc 2.28 for both architectures and links SQLite and OpenSSL into the desktop executable. It checks the glibc requirement on the combined executable before packaging. Local development builds use the host toolchain.

The x86-64 snap uses the [gpu-2404 provider](https://github.com/canonical/mesa-2404) for graphics and gnome-46-2404 for desktop libraries. CI installs the actual snap under strict confinement, opens its window and tests keyboard input and the shell command. Running the unpacked files alone can hide missing runtime dependencies.

### Preparing a release

1. Match the stable versions in `pog/apps/desktop/pog.toml`, the UI version, `app/packages/cli/pog.toml` and `app/packages/cli/package.json`. Run the CLI tests, `node --test pog/scripts/desktop/*.test.mjs` and the [native UI checks](scripts/README.md).
2. Run the desktop workflow on the candidate commit. Each runner checks the packaged CLI with fresh and existing profiles. On macOS and Linux, it also runs the Git filter tests against the packaged executable. The installed macOS ARM64 app must stay below 110 MB. Mac installers use ULMO compression. The v2 updater still receives a ZIP archive. Both Mac builds require Developer ID signing and notarization. The metadata job checks the v2 reader against the website's rewritten feeds and the actual release files.
3. Test the candidate on each platform, including an existing shell command, a fresh profile, editable fields, scrolling and browser links. Keep the old app and its user profile backed up during the upgrade.
4. Fast-forward `main` to the tested commit and run the desktop workflow from `main` with `draft_run` set to the successful build ID. It checks all 24 files and creates a draft. Review the notes and checksums, then publish the matching `vX.Y.Z` release as latest. Publishing the release triggers the APT upload and npm trusted publishing from the same build.
5. Check the four public feeds at `https://infrawrench.com/api/updates/` after the edge cache refreshes. Use the previous signed app's normal update prompt and confirm that the restarted app and the same `infrawrench --version` both report the new version.

## Browser sessions and navigation

The browser checks the session before opening a private page. If you need to sign in, the app returns you to the requested path and query after sign-in. The workspace opens an organization you belong to. New users go to onboarding, and invitations and claim links remain usable before joining an organization. Public status pages skip the session check.

**Sign out** clears the local session and sends the browser to WorkOS to end the current AuthKit session. The native desktop app opens the system browser for this step. Set the [default Sign-out URI](https://workos.com/docs/authkit/sessions) in WorkOS to a public page such as `https://infrawrench.com/`. A private destination starts a fresh sign-in. Session expiry still uses the original page as the return address.

Use your browser’s Back and Forward buttons to navigate the dashboard. Desktop keeps its window controls and Local workspace. Each entry point creates its own `std/router` instance. A browser tab shows the selected tab name followed by ` | Infrawrench`. A desktop window shows the tab name alone. Moment and Admin use their own titles, and a public status page uses its published name.

Register standalone pages in `apps/web/src/pages.pog` and workspace routes in `packages/ui-core/src/routes.pog`. The product catalog supplies tool paths and labels. Set the initial page name in `createRouter` and put static files in `apps/web/public/`. The compiler picks up both automatically.

Keep rarely visited pages and dialogs behind `async import`. Deploy the entire generated web directory so deep links, deferred routes, translations and workers can find their files.

Run the browser session tests after building the web app. They load the compiled modules with simulated API responses and never contact production. They also check the number and compressed size of JavaScript files requested by guests, Home and public status pages.

```sh
node --experimental-vm-modules --test pog/scripts/check-web-session.mjs
```

## Analytics and desktop telemetry

The web build reads `VITE_POSTHOG_KEY` and the optional `VITE_POSTHOG_HOST` at compile time. The production workflow uses the same `POSTHOG_KEY` and `POSTHOG_HOST` repository variables as the TypeScript app. With no key the browser skips both PostHog and the Revnu tag. Keep `REVNU_EVENT_KEY` in the server settings.

To exercise consent, identity, redaction and checkout locally, run both commands with the same test key. The browser tests use a simulated SDK and intercept requests. Rebuild without the test key before using the app.

```sh
VITE_POSTHOG_KEY=phc_test pog workspace build . --filter @infrawrench/pog-web --target ts --platform web --force
VITE_POSTHOG_KEY=phc_test node --experimental-vm-modules --test pog/scripts/check-web-session.mjs
```

The macOS app sends one background request to `https://telemetry.infrawrench.com/api/hello` per launch. It reuses the existing `~/Library/Application Support/Infrawrench/telemetry-token`. Set `INFRAWRENCH_DISABLE_TELEMETRY=1` when launching a development build to skip the request. Run `pog test pog/apps/desktop/src/telemetry.pog --target ts` for the file and payload tests.

## Production scheduler

[Pog's background process](packages/api/src/poller.pog) runs independently of either website. It uses the Rust target and the same PostgreSQL database and application settings as production. A dedicated [publish job](../.github/workflows/pog-poller.yml) tests the image. The [deployment runbook](../infra/README.md#production-scheduler) covers promotion, pauses and rollback.

GitHub App polling runs inside this scheduler. [Branch tracking](packages/api/src/github_watch.pog), pull request checks, deployment reads and repository scans use the shared application settings. Set `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` and `GITHUB_APP_SLUG` to enable the integration locally.

For local development, `docker compose -f docker-compose.dev.yml up poller` also starts Postgres and runs migrations. The [development image](../infra/docker/poller.dev.Dockerfile) builds the same entry point with the release name `local`. Only a local build running with `NODE_ENV=development` can read the Compose settings directly. Published builds require the production application settings. Keep the compiler digest in this Dockerfile in sync with the publish job's `POG_COMPILER_DIGEST`.

From the repository root, `node pog/scripts/build-native.mjs poller` stages an isolated Linux build at `pog/dist/poller/workspace`. The publish job builds it with the locked Cargo dependencies. Only the resulting `pog-poller` executable enters the runtime image alongside system libraries. Node and Bun are only used during the build and tests.

Add `--with-checks` to stage the [native concurrency tests](production/check-polling.pog). CI runs the resulting `poller-checks` executable with a 30-second timeout before publishing. It checks that concurrent Neon reads share results, respect the two-request limit and finish under load. It also checks RSS dates against a 1,000-item feed.

Inventory polling gives provider reads four minutes of each five-minute account claim. A timeout discards the incomplete read before it can change inventory. Each free worker takes the next account or status feed from its queue.

The [native process](production/poller/main.pog) holds a renewable database lease. Each pass has an independent timer. Scheduled workflows run in up to four child processes, with one active run per workflow. A due job that cannot start stays due. Once it starts, the next scheduled time is calculated from the current time, coalescing missed intervals. The process serves only a loopback health check on port 9181. The public Pog servers keep their own pollers disabled.

The scheduler launches `pog-poller --workflow` for each run with a clean environment. The [worker](production/poller/runner.pog) uses embedded QuickJS for existing TypeScript workflows. Only the parent can access production settings. It checks the permissions on each request before using a provider, the database or the fetch proxy.

Each native worker has a 320 MiB QuickJS heap. Host calls queue inside that heap, with up to 64 in flight. The parent allows at most 250 fetches per run and checks this limit before dispatch. The worker also rejects excess `fetch()` calls locally to avoid building and sending requests that the parent will refuse.

## Production web

[Deploy web](../.github/workflows/web-deploy.yml) runs for web changes on `main` and on manual dispatch from `main`. It serves [app.infrawrench.com](https://app.infrawrench.com). Browser and desktop both sign in against this origin. The workflow never publishes a desktop build.

Both servers use the production database, encryption key and WorkOS credentials. CI tests with disposable PostgreSQL before running the Pog migration tool with `PROD_DATABASE_URL`. The scheduler deploys independently of the web app.

| Component                  | Where it runs                                        | What it handles                                                                                                                                                       |
| -------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pog Worker and browser app | `infrawrench-pog-web` on `app.infrawrench.com/*`     | Assets, deep links and routing. Only the Pog Function URL and the shared gateway key go to this Worker.                                                               |
| Rust API                   | `<lambda-prefix>-pog`, alias `live`                  | Stateless requests, including authentication and provider calls. The Lambda Web Adapter streams responses. The gateway checks the secret before dispatching requests. |
| Pog session API on Node    | One ARM instance behind a separate Cloudflare Tunnel | WebSockets, stateful routes, workflows, custom graphs, dashboard and canvas exports, large or unknown-length uploads and Lambda handoffs.                             |

Both servers override `APP_URL` and `WORKOS_REDIRECT_URI` for this hostname. They force `INFRAWRENCH_POLLER=off` and `INFRAWRENCH_AUTO_BOOTSTRAP=false` after reading shared settings. The session server has its own release marker and does not join the existing relay. Never change the poller setting in shared `app_env` or publish a Pog image as `session-arm64`.

### First deployment

Keep the three Pog settings in a private, ignored `infra/terraform/pog.auto.tfvars` in the checkout holding production state. The Lambda reads the current version label from Secrets Manager. Check each Terraform plan for unrelated drift before applying it. The seed plan adds five resources, then the serving plan adds ten. Stop if either plan changes an existing resource, particularly a production secret version.

You can check the disabled, seed and serving plans locally with Terraform 1.7 or newer. After initializing the module, run `terraform -chdir=infra/terraform test -test-directory=pog-tests`. These tests use mock providers and synthetic credentials.

1. Publish the reviewed compiler from the [Pog repository](https://ombud.io/Infrawrench/pog). Configure its Ombud CI secret `POG_REGISTRY_TOKEN` with package write access. The main-branch workflow builds v0.1 from source. Copy the manifest digest printed for `registry.ombud.io/infrawrench/pog/compiler:v0.1` into the Infrawrench production variable `POG_COMPILER_DIGEST`, including `sha256:`. If authenticated pulls are needed, give the consumer a read-only `POG_REGISTRY_READ_TOKEN`. The compiler, runtimes and toolchain stay pinned until the digest changes.
2. Merge the reviewed workflow to `main`. It reuses the current production settings `AWS_LAMBDA_CI_ROLE_ARN`, `LAMBDA_ECR_REPOSITORY`, `LAMBDA_FUNCTION_PREFIX`, `AWS_REGION` and `CLOUDFLARE_API_TOKEN`. With the existing AWS Lambda and session stack enabled, set `pog_enabled = true` and leave `pog_initial_image_tag` empty. Review and apply the production Terraform plan. [pog.tf](../infra/terraform/pog.tf) first provisions only the two Pog repositories, their lifecycle policies and CI access.
3. Run the workflow on `main` with **seed** checked once. It builds and smoke-tests both servers with a disposable database and publishes the two images. Copy the exact `pog-<commit>-<run>-<attempt>` tag from the run summary to `pog_initial_image_tag`. The seed run creates `pog-session-arm64` in the new session repository and refuses to move an existing tag.
4. Create a **separate** Cloudflare Tunnel named `infrawrench-pog-session`. Register an HTTP VPC service on that tunnel for `127.0.0.1:3000` and bind its ID to `SESSION` in [wrangler.jsonc](production/wrangler.jsonc). Give the deploy token permission to bind that service and manage the Workers route on the proxied `app.infrawrench.com` record. The tunnel needs no public hostname or DNS entry. Supply the connector token as the sensitive Terraform variable `pog_tunnel_token`. Allow `https://app.infrawrench.com/callback` in the production WorkOS application, keeping the existing default. Review and apply the second plan to start the Pog Lambda and session host.
5. Run the workflow again with **seed** unchecked. It publishes a new Lambda version, checks the authenticated API and moves the Pog session tag and Worker. The run checks the new `x-pog-lambda-version` on `/api/health` both directly and through the Worker. It also checks the session release in `/healthz`, verifies the home page and compares every served JavaScript file to the build. The check retries while the new entry, chunks and workers reach the edge. Test sign-in and a session on the new hostname. Avoid creating resources just to test a deployment.

### Updates and rollback

Push web changes to `main` or dispatch the workflow with **seed** unchecked. Keep the bootstrap tag in Terraform. The workflow owns subsequent image and alias updates. Run it again after rotating shared credentials so the Worker and Lambda pick up the same key. Bump `POG_COMPILER_DIGEST` explicitly when taking a newer Pog build.

A failed direct API check restores the previous Pog Lambda alias before any session or Worker update. For a failure later in the rollout, revert the change on `main` and run the workflow again with the last good compiler digest.
