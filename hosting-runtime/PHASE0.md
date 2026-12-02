# Phase 0: cold starts and density

Two numbers decide whether the VM tiers work as designed, and neither has
been measured yet:

1. **Cold start to first byte**: how long a request waits when no instance
   is running, booting from nothing against restoring the release's
   snapshot. Fluid releases scale to zero, so this is the latency their
   first visitor after an idle period sees.
2. **Idle clones per host**: how many restored, idle instances of one
   snapshot a host holds, which sets what an idle fluid release costs us.

Both are measured for Cloud Hypervisor first, then Firecracker, with each
memory restore mode. `iwh-bench` drives the real VMMs through the same
`iwh-vmm` code and speaks to the guest through the same `guestlink` the
agent uses, so what it measures is what the agent does.

Nothing below has been run: the bench was written on a machine without KVM.
The table at the end is empty on purpose; fill it from real runs only.

## Method

**Cold start, boot** (`cold-start`, the `boot` row): a fresh machine
directory; start the VMM, boot the kernel, the guest agent (PID 1) mounts
the release image and greets on vsock; the bench sends `start`, the guest
starts the app and polls its health check; on `ready` the bench dials the
proxy port, sends `GET <path>`, and stops the clock at the response's first
byte. The machine is destroyed after each run.

**Cold start, restore** (the `restore` row): one boot and snapshot first
(timed separately, and the snapshot's size on disk reported), then, per
run, a fresh machine directory; start the VMM, restore the snapshot with the
chosen memory mode, dial the guest, send `restore` with a fresh identity
(seed, clock, MAC, hostname), wait for `restored`, then the same request to
the first byte. This is exactly the agent's cold path, minus networking.

**Density** (`density`): one snapshot, then clones restored one after
another, each given its identity and asked one request, and all kept
running. Five seconds after the last, the bench reads each VMM process's
`Pss` and `Rss` from `/proc/<pid>/smaps_rollup` and the host's
`MemAvailable` from `/proc/meminfo` (before and after). PSS is the fair
share: with copy-on-write restore, pages no clone has written are one copy
in the page cache shared by all, and PSS divides them between the clones.
It stops early, and says why, if a restore fails (out of memory, say).

Each figure is reported as n, min, p50, p90, p99 and max in milliseconds
(nearest-rank percentiles), or `--json` for the raw summary.

**Not measured here**: the agent's network namespace and tap (Phase 0
machines have no network; the guest is reached over vsock only), the
Cloudflare Tunnel and router hop, and image download. Those are added in
order once these numbers are in.

## Host

- Linux with KVM: bare metal, or an instance type that exposes it (on AWS a
  `.metal` type). `ls -l /dev/kvm` must show it, and the bench must be able
  to open it (root, or the `kvm` group).
- Record the CPU model, core count, memory, kernel version and the VMM
  versions with each result.
- Keep `--work` short (default `/var/tmp/iwhb`): machine directories hold
  Unix sockets, whose paths are limited to 108 bytes.

## Images

The guest needs a kernel, a base root file system with `iwh-guest` and Node,
and the release image with the app (README.md, "Guest image", has the
requirements).

```sh
cd hosting-runtime
cargo build --release -p iwh-bench
cargo build --release --target x86_64-unknown-linux-musl -p iwh-guest

# Base root file system: a Node runtime, with iwh-guest as /sbin/iwh-guest.
mkdir -p /var/tmp/iwhb-src/rootfs
docker export "$(docker create node:22-alpine)" | tar -x -C /var/tmp/iwhb-src/rootfs
install -m 0755 target/x86_64-unknown-linux-musl/release/iwh-guest /var/tmp/iwhb-src/rootfs/sbin/iwh-guest
mkdir -p /var/tmp/iwhb-src/rootfs/app /var/tmp/iwhb-src/rootfs/run /var/tmp/iwhb-src/rootfs/proc \
  /var/tmp/iwhb-src/rootfs/sys /var/tmp/iwhb-src/rootfs/dev /var/tmp/iwhb-src/rootfs/tmp
mkfs.erofs /var/tmp/iwhb/base.erofs /var/tmp/iwhb-src/rootfs

# Release image: a small HTTP server.
mkdir -p /var/tmp/iwhb-src/app
cat > /var/tmp/iwhb-src/app/server.js <<'JS'
require("http")
  .createServer((req, res) => res.end("ok\n"))
  .listen(Number(process.env.PORT), "127.0.0.1");
JS
mkfs.erofs /var/tmp/iwhb/app.erofs /var/tmp/iwhb-src/app

# Kernel: an uncompressed x86_64 vmlinux with the options README.md lists.
cp /path/to/vmlinux /var/tmp/iwhb/vmlinux
```

The VMMs are the static release binaries from each project's GitHub
releases, at `/usr/local/bin/cloud-hypervisor` and
`/usr/local/bin/firecracker` (or pass `--cloud-hypervisor-bin` /
`--firecracker-bin`).

## Commands

Common arguments:

```sh
IMG="--kernel /var/tmp/iwhb/vmlinux --base /var/tmp/iwhb/base.erofs --image /var/tmp/iwhb/app.erofs \
  --port 3000 --start 'node /app/server.js' --vcpus 1 --memory-mb 512"
```

Cold start, 20 runs each, warm page cache (run each once first and discard
it), then cold (drop caches before):

```sh
eval sudo ./target/release/iwh-bench cold-start --vmm cloud-hypervisor --memory-restore copy-on-write --runs 20 $IMG
eval sudo ./target/release/iwh-bench cold-start --vmm cloud-hypervisor --memory-restore userfault --runs 20 $IMG
eval sudo ./target/release/iwh-bench cold-start --vmm firecracker --memory-restore copy-on-write --runs 20 $IMG
eval sudo ./target/release/iwh-bench cold-start --vmm firecracker --memory-restore userfault --runs 20 $IMG

sync; echo 3 | sudo tee /proc/sys/vm/drop_caches
eval sudo ./target/release/iwh-bench cold-start --vmm cloud-hypervisor --memory-restore copy-on-write --runs 1 $IMG
```

Density, up to 500 idle clones (it stops early when the host cannot take
another):

```sh
eval sudo ./target/release/iwh-bench density --vmm cloud-hypervisor --memory-restore copy-on-write --clones 500 $IMG
eval sudo ./target/release/iwh-bench density --vmm firecracker --memory-restore copy-on-write --clones 500 $IMG
```

Add `--json` to any of them for a machine-readable line.

## Results

Host: (CPU, cores, memory, kernel). Cloud Hypervisor version: . Firecracker
version: . Guest kernel: . Node: . Date: .

### Cold start to first byte (ms, 1 vCPU, 512 MiB)

| VMM              | Memory restore | Cache | Path    | n   | p50 | p90 | p99 | max |
| ---------------- | -------------- | ----- | ------- | --- | --- | --- | --- | --- |
| Cloud Hypervisor | n/a            | warm  | boot    |     |     |     |     |     |
| Cloud Hypervisor | copy-on-write  | warm  | restore |     |     |     |     |     |
| Cloud Hypervisor | userfault      | warm  | restore |     |     |     |     |     |
| Cloud Hypervisor | copy-on-write  | cold  | restore |     |     |     |     |     |
| Firecracker      | n/a            | warm  | boot    |     |     |     |     |     |
| Firecracker      | copy-on-write  | warm  | restore |     |     |     |     |     |
| Firecracker      | userfault      | warm  | restore |     |     |     |     |     |
| Firecracker      | copy-on-write  | cold  | restore |     |     |     |     |     |

Snapshot (boot to snapshot written, size on disk):

| VMM              | ms  | MiB |
| ---------------- | --- | --- |
| Cloud Hypervisor |     |     |
| Firecracker      |     |     |

### Idle clones (1 vCPU, 512 MiB each)

| VMM              | Memory restore | Clones held | Stopped by | PSS MiB / clone | RSS MiB / clone | MemAvailable drop MiB / clone |
| ---------------- | -------------- | ----------- | ---------- | --------------- | --------------- | ----------------------------- |
| Cloud Hypervisor | copy-on-write  |             |            |                 |                 |                               |
| Firecracker      | copy-on-write  |             |            |                 |                 |                               |

## What the numbers decide

- Restore p99 against the cold-start timeout (`coldStartTimeoutSeconds`,
  30 s by default) and against what a visitor tolerates: if restore is not
  well under a second, fluid releases keep a minimum of one warm instance.
- Which VMM the fleet defaults to (`vmm` in the agent's configuration), and
  which memory restore mode.
- Idle clones per host, which prices an idle fluid instance.
