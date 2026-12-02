#!/usr/bin/env bash
# Installs or reconfigures one hosting fleet host. Run by Terraform
# (infra/hosting-fleet) as root, with its inputs in /tmp. Idempotent.
#
# A change restarts the agent, which drains: SIGTERM, requests in flight
# finish (up to shutdownDrainSeconds), a last usage report goes out, then
# its machines stop. Nothing here kills the agent outright.
set -euo pipefail

cleanup() {
  rm -f /tmp/iwh-agent.upload /tmp/iwh-vmlinux.upload /tmp/iwh-base.upload \
    /tmp/iwh-cloud-hypervisor.upload /tmp/iwh-cloud-hypervisor.sha256 \
    /tmp/iwh-firecracker.upload /tmp/iwh-firecracker.sha256 \
    /tmp/iwh-agent.json /tmp/iwh-agent.env /tmp/iwh-agent.service /tmp/iwh-tunnel-token
}
trap cleanup EXIT

if [[ ! -e /dev/kvm ]]; then
  echo "error: /dev/kvm is missing: this host cannot run machines (bare metal, or an instance type with KVM)" >&2
  exit 1
fi
if [[ "$(stat -fc %T /sys/fs/cgroup)" != "cgroup2fs" ]]; then
  echo "error: the agent needs the unified cgroup hierarchy (cgroup v2)" >&2
  exit 1
fi

# What the agent runs: iproute2 (namespaces, veth, tap), nftables (egress
# rules) are on most images; install what is missing.
missing=()
command -v ip >/dev/null || missing+=(iproute2)
command -v nft >/dev/null || missing+=(nftables)
if ((${#missing[@]})); then
  if ! command -v apt-get >/dev/null; then
    echo "error: missing ${missing[*]} and no apt to install them" >&2
    exit 1
  fi
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends "${missing[@]}"
fi
# Machines reach the internet through the host (NAT in the iwh table).
sysctl -q -w net.ipv4.ip_forward=1
echo "net.ipv4.ip_forward = 1" >/etc/sysctl.d/90-iwh.conf

install -d -o root -g root -m 0755 /opt/iwh/bin
install -d -o root -g root -m 0700 /var/lib/iwh /var/lib/iwh/guest
install -d -o root -g root -m 0750 /etc/iwh

changed=0
# Install $1 as $2 (mode $3) when it differs; records a change.
put() {
  if ! cmp -s "$1" "$2"; then
    install -o root -g root -m "$3" "$1" "$2.new"
    mv -f "$2.new" "$2"
    changed=1
  fi
}

# A VMM, only if it matches the pin Terraform checked too.
vmm() {
  local name="$1" pin
  pin="$(cat "/tmp/iwh-$name.sha256")"
  [[ -n "$pin" ]] || return 0
  if [[ ! "$pin" =~ ^[0-9a-f]{64}$ ]] || ! echo "$pin  /tmp/iwh-$name.upload" | sha256sum -c --quiet; then
    echo "error: the $name upload is not the build its pinned SHA-256 names" >&2
    exit 1
  fi
  put "/tmp/iwh-$name.upload" "/opt/iwh/bin/$name" 0755
}
vmm cloud-hypervisor
vmm firecracker

put /tmp/iwh-agent.upload /opt/iwh/bin/iwh-agent 0755
put /tmp/iwh-vmlinux.upload /var/lib/iwh/guest/vmlinux 0644
put /tmp/iwh-base.upload /var/lib/iwh/guest/base.erofs 0644
put /tmp/iwh-agent.json /etc/iwh/agent.json 0640
put /tmp/iwh-agent.env /etc/iwh/iwh-agent.env 0600
put /tmp/iwh-agent.service /etc/systemd/system/iwh-agent.service 0644

# The site's tunnel: requests and the control API reach the agent through
# it, so neither port is open to the internet.
if [[ -s /tmp/iwh-tunnel-token ]]; then
  if ! command -v cloudflared >/dev/null; then
    if ! command -v apt-get >/dev/null; then
      echo "error: installing cloudflared needs apt; install it yourself on this host" >&2
      exit 1
    fi
    install -d -m 0755 /usr/share/keyrings
    curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg >/usr/share/keyrings/cloudflare-main.gpg
    echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main" \
      >/etc/apt/sources.list.d/cloudflared.list
    apt-get update -q
    DEBIAN_FRONTEND=noninteractive apt-get install -y -q cloudflared
  fi
  if ! systemctl is-enabled --quiet cloudflared 2>/dev/null; then
    cloudflared service install "$(cat /tmp/iwh-tunnel-token)"
  fi
fi

systemctl daemon-reload
systemctl enable iwh-agent >/dev/null
if ! systemctl is-active --quiet iwh-agent; then
  systemctl start iwh-agent
  echo "started iwh-agent"
elif ((changed)); then
  # Drains: systemd sends SIGTERM and waits TimeoutStopSec. --no-block so
  # Terraform does not hold the SSH session for the whole drain.
  systemctl restart --no-block iwh-agent
  echo "restarting iwh-agent (draining first)"
else
  echo "iwh-agent unchanged"
fi
