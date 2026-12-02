# Hosting runtime

The serving runtime for the hosting product's VM tiers (persistent and
fluid): a host agent that boots each release once in a microVM, snapshots it
when its health check passes, and serves requests from clones restored from
that snapshot, scaling them with load and billing what they use. It is a
fleet of its own, separate from the CI runners.

It is a standalone Rust workspace, outside every JS toolchain (not in
`pnpm-workspace.yaml`, `turbo.json` or `cliff.toml`: the desktop app does not
ship it). Its CI is `.infrawrench/ci/hosting-runtime.yml`; the hosts are
`infra/hosting-fleet/`.

```sh
cd hosting-runtime
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

Everything builds and tests on macOS and Linux without KVM: the VMMs are
faked behind their API sockets (`iwh-vmm`'s `fake`), the guest agent runs as
a plain process, and Linux-only code (the guest's init, `AF_VSOCK`, the
userfaultfd page server) is behind `cfg(target_os = "linux")`. Booting a real
machine needs Linux with KVM; `PHASE0.md` is how that is measured.

## Crates

| Crate       | What it is                                                                                                                                                                                                              |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `iwh-proto` | The wire: the fleet control API (`control`), the ingest report (`ingest`), the host to guest protocol (`guest`). Golden fixtures in `tests/fixtures/` hold the JSON shape.                                              |
| `iwh-vmm`   | One `Vmm` trait over Cloud Hypervisor and Firecracker, each driven through its REST API on a Unix socket; vsock dialing; the userfaultfd page server (Linux); the identity a restored clone gets; a fake VMM for tests. |
| `iwh-guest` | The guest agent, `/sbin/iwh-guest` and PID 1 in every machine: mounts, network, starts the app, health-checks it, proxies connections to it, makes a restored clone unique.                                             |
| `iwh-agent` | The host agent: the control API, the request proxy behind the site's Cloudflare Tunnel, the release lifecycle persisted to disk, scaling, cgroup billing, egress rules, the reaper.                                     |
| `iwh-bench` | Phase 0: cold start to first byte (boot against restore) and idle clones per host. Prints "needs Linux with KVM" and exits 2 anywhere else.                                                                             |

## What runs where

```
router Worker ──HTTPS──> Cloudflare Tunnel (site origin) ──> iwh-agent proxy (127.0.0.1:8651)
control plane ──HTTPS──> Cloudflare Tunnel (control URL) ──> iwh-agent control API (127.0.0.1:8650)
                                                                │
                              per instance: netns iwh-<id>, cgroup, workdir
                                                                │
                                   cloud-hypervisor | firecracker (API socket, vsock socket)
                                                                │
                                         guest: /sbin/iwh-guest (PID 1) ──> the app on 127.0.0.1:<port>
iwh-agent ──HTTPS──> ${ingestUrl}/api/hosting-ingest   (usage every minute, logs every 5 s)
```

- **One host per site** in this version: the agent keeps its site's
  releases, snapshots and images on its own disk. Every agent can answer the
  whole control API: it serves its own site and forwards the rest to the
  site's `controlUrl` with `x-iwh-peer: 1` (never forwarded again).
- **The guest is reached only over vsock.** Control on port 1024 (newline
  JSON), proxied HTTP on port 1025 (one connection per request, after an
  `IWH1` greeting). A machine's network is for its own outbound traffic;
  nothing reaches it from outside except replies.
- **A release image is a read-only block device** (erofs, `/dev/vdb`,
  mounted at `/app`), the base root file system another (`/dev/vda`). No
  virtio-fs: Firecracker has none, and Cloud Hypervisor's copy-on-write
  restore is off with the shared memory it needs.

## Release lifecycle

`booting` (image fetched and verified, machine booted, `start` sent, health
check) then `snapshotting` (paused, snapshot written) then `ready`. Any step
failing is `failed` with a message; a `PUT` with the same spec retries a
failed release. `DELETE` moves it to `draining` (no new instances; requests
in flight, WebSockets included, finish until `drainSeconds`, at most an
hour), then `gone`, kept an hour so `GET` still answers. A release is
immutable: a `PUT` with another spec is a 409.

The record (`<dataDir>/releases/<service>/<release>/record.json`) is written
atomically on every change, so a restarted agent resumes: `ready` keeps
serving from its snapshot, `booting`/`snapshotting` boot again, `draining`
finishes its drain. Machines never survive a restart (a VMM is the agent's
child); the agent removes what the last run left (machine directories,
`iwh-*` namespaces, cgroups) before it starts.

## Scaling and requests

`scaling` per release: `policy` (`fluid` or `persistent`), `minInstances`,
`maxInstances`, `targetConcurrency`, `memoryMb`, `cpus`. `POST .../scale`
changes the policy and numbers without a rebuild; `memoryMb` and `cpus` are
in the snapshot and need a new release (409).

- A request goes to the least loaded instance under `targetConcurrency`.
  When all are at it and fewer than `maxInstances` run, one is restored from
  the snapshot and the request waits for it (up to
  `coldStartTimeoutSeconds`, then 503 with `Retry-After`). Waiting requests
  count towards the next start, so a burst starts `ceil(load / target)`
  instances, not one per request.
- **Fluid** scales to zero: an instance idle for `idleSeconds` stops.
  **Persistent** keeps at least `max(minInstances, 1)` running.
- After three failed starts in a row the release backs off for ten seconds
  (503), so a broken release does not restore in a loop.

The proxy checks `x-iw-router-token` (constant time) before anything else,
routes by `x-iw-service` and `x-iw-release`, strips every `x-iw-*` header and
the hop-by-hop ones, and sends the app `Connection: close` (or the
`Upgrade` it asked for, for WebSockets), then pipes bytes both ways.

## Uniqueness after restore

Every clone of one snapshot starts with the same memory, so each restore
gives the guest a `RestoreIdentity` before it serves: a generation number,
a 32-byte seed (credited with `RNDADDENTROPY` and the CRNG reseeded), the
wall clock (`clock_settime`), an instance id, hostname and fresh locally
administered MAC, and `dropConnections` (kills TCP connections that were
open when the snapshot was taken). Both VMMs also change the VM Generation
ID on restore, which a kernel with `CONFIG_VMGENID` uses to reseed by
itself. The app can opt in to a signal (`IWH_RESTORE_SIGNAL=SIGUSR2`, say)
and read `/run/iwh/generation`.

## Billing

Each instance has a cgroup v2 directory (`cpu.max` from `cpus`,
`memory.max` from `memoryMb` plus 128 MiB for the VMM). Every five seconds
the agent reads `cpu.stat` `usage_usec` and `memory.current`; CPU is the sum
of deltas (a counter reset counts from zero), memory is integrated over time
(trapezoids) into GiB-seconds. Persistent instances are billed their
reserved `memoryMb` for as long as they run, fluid ones what they held. Once
a minute the agent posts one `instances[]` entry per release (environment,
release, service, site, instance count, `cpuMs`, `memoryGbSeconds`, `at`)
to `${ingestUrl}/api/hosting-ingest` with the ingest bearer; a failed post is
retried with the next one. Logs (`logs[]`: app output, deploy steps) go every
five seconds, at most a thousand at a time, the oldest dropped past 5,000.

## Configuration

`iwh-agent --config /etc/iwh/agent.json` (written by `infra/hosting-fleet`):

| Key                                                      | Default                                                  | Meaning                                                                            |
| -------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `site`, `sites[]`                                        | required                                                 | This host's site, and every site with its `controlUrl`.                            |
| `controlListen`, `proxyListen`                           | `127.0.0.1:8650`, `127.0.0.1:8651`                       | Where cloudflared reaches the agent.                                               |
| `dataDir`                                                | `/var/lib/iwh`                                           | Records, snapshots, images, machine directories. Keep it short: Unix socket paths. |
| `vmm`                                                    | `cloud-hypervisor`                                       | Or `firecracker`.                                                                  |
| `cloudHypervisorBin`, `firecrackerBin`                   | `/usr/local/bin/...`                                     | The VMM binaries.                                                                  |
| `kernel`, `baseImage`                                    | required                                                 | The guest kernel and base root file system.                                        |
| `memoryRestore`                                          | `copy-on-write`                                          | Or `userfault`.                                                                    |
| `ingestUrl`                                              | none                                                     | Without it nothing is reported (and nothing billed).                               |
| `idleSeconds`                                            | 300                                                      | A fluid instance idle this long stops.                                             |
| `coldStartTimeoutSeconds`                                | 30                                                       | How long a request waits for an instance.                                          |
| `defaultDrainSeconds`, `shutdownDrainSeconds`            | 30, 300                                                  | A `DELETE` without `drainSeconds`; a host restart.                                 |
| `network.enabled`, `network.dns`, `network.blockedPorts` | `true`, Cloudflare's resolvers, `[25]`                   | Machine networking and its rules.                                                  |
| `cgroupRoot`                                             | `/sys/fs/cgroup/system.slice/iwh-agent.service/machines` | Instances' cgroups; `null` turns cgroups (and measured billing) off.               |
| `maxImageBytes`, `allowHttpImages`                       | 16 GiB, `false`                                          | Image downloads are https only, verified by SHA-256.                               |

Secrets come from the environment only:

| Variable           | Control plane name     | Meaning                                                 |
| ------------------ | ---------------------- | ------------------------------------------------------- |
| `IWH_FLEET_TOKEN`  | `HOSTING_FLEET_TOKEN`  | The control API's bearer. Required.                     |
| `IWH_ROUTER_TOKEN` | `FLEET_ROUTER_TOKEN`   | What the router sends as `x-iw-router-token`. Required. |
| `IWH_INGEST_TOKEN` | `HOSTING_INGEST_TOKEN` | The ingest bearer. Required with `ingestUrl`.           |

## Control API

The protocol in the hosting plan ("Protocol: control plane to VM fleet"),
JSON, `Authorization: Bearer <IWH_FLEET_TOKEN>` on every route:

| Route                                                   | Answer                                                                                                                                                                                                                          |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/sites`                                         | `{ sites: [{ id, label, country, lat, lon, metro, workersPlacement, origin }] }`                                                                                                                                                |
| `PUT /v1/services/:service/releases/:release`           | 202 `{ state }`; idempotent for the same spec, 409 for another                                                                                                                                                                  |
| `GET /v1/services/:service/releases/:release`           | `{ state, message, snapshotId, instances }`                                                                                                                                                                                     |
| `POST /v1/services/:service/releases/:release/scale`    | 204                                                                                                                                                                                                                             |
| `DELETE /v1/services/:service/releases/:release`        | 202 `{ state }`; body `{ drainSeconds }` optional                                                                                                                                                                               |
| `GET /v1/services`                                      | `{ releases: [{ service, release, site, state }] }`, every site; 502 if a site cannot be asked, since the control plane's reaper must not read a partial list as complete                                                       |
| `POST /v1/services/:service/releases/:release/runs`     | body `{ runId, command, timeoutSeconds }`; 202 with the run's status when it starts, 200 when `runId` was seen (nothing starts); a run asked for while another of the service is going is recorded `skipped` and starts nothing |
| `GET /v1/services/:service/releases/:release/runs/:run` | `{ runId, state, exitCode, message, startedAt, finishedAt }`; `state` is `running`, `succeeded`, `failed`, `timedOut` or `skipped`                                                                                              |

A spec with `job: true` is a scheduled job (a cron service): the agent
fetches its image and marks it ready without booting or snapshotting
anything, the proxy never sends it a request, and each run boots one
machine from the image that runs `command` (or the release's `start`) to its
end or `timeoutSeconds`. A run's output goes to the logs and its machine's
usage to the release's report, like an instance's. Run ids are the
idempotency key and are kept with the release's record, so a restart never
runs one twice; a run that was going when the agent stopped is `failed`.

A release spec may carry `releaseId` (the control plane's release UUID): it
is what usage and logs are reported under. Without it the release name is
used, which the ingest endpoint only accepts if it is a UUID.

## Guest image

Not built by this workspace yet. What the agent expects:

- **Kernel**: an uncompressed `vmlinux` (x86_64) with virtio-blk,
  virtio-net, virtio-vsock (`CONFIG_VIRTIO_VSOCKETS`), erofs and
  `CONFIG_VMGENID`. Command line:
  `console=ttyS0 reboot=k panic=1 root=/dev/vda ro init=/sbin/iwh-guest iwh.app=/dev/vdb:erofs`
  plus `iwh.ip=172.16.0.2/30 iwh.gw=172.16.0.1 iwh.dns=...` when networked.
- **Base root file system** (`/dev/vda`, erofs, read-only): `iwh-guest`
  built static (`cargo build --release --target x86_64-unknown-linux-musl -p iwh-guest`)
  at `/sbin/iwh-guest`, `/bin/sh`, and the language runtimes releases use
  (Node for Phase 0). `/tmp` and `/run` are tmpfs.
- **Release image** (`/dev/vdb`, erofs): the app, mounted at `/app`, started
  with `start` (default `/app/start`) in `/app` with only `PATH`, `HOME`,
  `PORT` and the release's `env`. The guest binds nothing else.

## Security invariants

- **The control API and the proxy listen on loopback** and are reached only
  through the site's tunnel. Both check their token in constant time before
  reading anything else; an empty configured token matches nothing.
- **The router's token never reaches the app**, nor any `x-iw-*` header.
- **A machine reaches public unicast addresses only**: not loopback,
  private, link-local (cloud metadata), shared, reserved or documentation
  ranges, not the host's own addresses, not another machine, not SMTP
  (`egress.rs`, nftables `inet iwh` table). IPv6 is dropped until it has
  its own rules.
- **Nothing in a snapshot is shared state after restore**: fresh seed,
  clock, MAC, hostname, generation; snapshot-time connections dropped.
  vsock connections are reset by the VMMs at snapshot.
- **Images are verified**: https only, size bounded, SHA-256 checked before
  an image is renamed into place; names (service, release) are
  `[A-Za-z0-9._-]{1,128}` not starting with a dot, so no path escapes
  `dataDir`.
- **Every machine is bounded**: its own cgroup (`cpu.max`, `memory.max`),
  its own namespace, its own directory; `cgroup.kill` ends it.
- **Tests never reach a network or a real VMM**: outbound HTTP is behind a
  trait with a fake, the VMM behind its socket with a fake.

## What is not done

- No real machine has booted under this code: it needs a KVM host
  (`PHASE0.md`). The REST bodies follow the VMMs' published API documents
  (links in `cloud_hypervisor.rs` and `firecracker.rs`) and are tested
  against the fake only.
- One host per site; no placement across hosts of a site, no snapshot
  transfer between hosts.
- No guest image build (above).
