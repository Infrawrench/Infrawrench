# Hosting fleet hosts

Terraform for the machines that run `iwh-agent` (`hosting-runtime/`), the
serving runtime for the hosting product's VM tiers, reached over SSH. It is
its own root, with its own state, so a production apply never connects to a
fleet host and a host change never plans production. It uses no providers:
`terraform_data` and SSH, like `infra/ci-runners`, and it is a separate
fleet from the CI runners.

```sh
cd infra/hosting-fleet
cp terraform.tfvars.example terraform.tfvars   # fill it in
terraform init
terraform apply
```

## Hosts

One host per site in this version (the agent keeps its site's releases,
snapshots and images on its own disk). Each needs KVM, so bare metal, or an
on-demand instance type that exposes it (on AWS, a `.metal` type); the
install script refuses a host without `/dev/kvm` or without the unified
cgroup hierarchy.

Each site has one remotely managed Cloudflare Tunnel with two public
hostnames:

- the site's `origin` to `http://127.0.0.1:8651`: requests from the router
  Worker, which the agent checks for `x-iw-router-token`;
- the site's `control_url` to `http://127.0.0.1:8650`: the fleet control
  API, bearer-authenticated. The control plane's `HOSTING_FLEET_URL` is any
  one site's control URL; that agent forwards what belongs to other sites.

Neither port is open to the internet.

## What happens on each host

`files/install.sh`, run with sudo, which is idempotent:

- checks for KVM and cgroup v2, installs `iproute2` and `nftables` if
  missing, and turns on IPv4 forwarding (machines reach the internet
  through the host, behind the agent's egress rules);
- installs the VMM the host uses only if it matches the SHA-256 pinned in
  the variables (checked by Terraform before upload too), the agent, the
  guest kernel and base image, `/etc/iwh/agent.json` (generated from the
  variables) and `/etc/iwh/iwh-agent.env` (mode 0600, the three tokens);
- writes `iwh-agent.service`: root (namespaces, nftables, `/dev/kvm`),
  `Delegate=yes` so the agent divides its own cgroup between itself and its
  instances, `KillMode=mixed` and `TimeoutStopSec` of the drain plus a
  minute;
- installs `cloudflared` with the site's tunnel token when one is given;
- starts the agent, or, when anything changed, restarts it with
  `--no-block`: **a restart drains**. systemd sends SIGTERM to the agent
  alone, the agent takes no new instances, requests in flight (WebSockets
  included) finish for up to `shutdown_drain_seconds`, a last usage report
  goes out, then its machines stop. Ready releases come back from their
  snapshots when it starts again.

Removing a host drains it the same way (`systemctl disable --now`). Move
the site's releases first: the control plane's placement decides that.

A host is re-provisioned when its configuration, the unit, the install
script, a binary or image, or its tunnel token changes. Secrets are hashed
into the trigger, so the state holds only digests.

## Inputs

`variables.tf` documents each. The binaries and images are local files:
`iwh-agent` built for the hosts, the guest kernel and base image
(`hosting-runtime/README.md`, "Guest image"), and the VMM's release binary
with the SHA-256 from that release's published checksums.

The tokens are shared with the app and the router:

| Variable       | Agent sees         | Shared with                                |
| -------------- | ------------------ | ------------------------------------------ |
| `fleet_token`  | `IWH_FLEET_TOKEN`  | the control plane's `HOSTING_FLEET_TOKEN`  |
| `router_token` | `IWH_ROUTER_TOKEN` | the router Worker's `FLEET_ROUTER_TOKEN`   |
| `ingest_token` | `IWH_INGEST_TOKEN` | the control plane's `HOSTING_INGEST_TOKEN` |
