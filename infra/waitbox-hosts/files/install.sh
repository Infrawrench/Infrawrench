#!/usr/bin/env bash
set -euo pipefail

install -d -m 0700 /etc/waitbox
install -d -m 0755 /var/lib/waitbox /var/lib/waitbox/workspaces

if [[ ! -x /dev/kvm ]]; then
  echo "warning: /dev/kvm not detected; Firecracker requires KVM hardware virtualization" >&2
fi

install -m 0755 /tmp/waitbox-runner.upload /usr/local/bin/waitbox-runner
rm -f /tmp/waitbox-runner.upload

install -m 0600 /tmp/waitbox-runner.env /etc/waitbox/runner.env
install -m 0644 /tmp/waitbox-runner.service /etc/systemd/system/waitbox-runner.service

systemctl daemon-reload
systemctl enable waitbox-runner.service
systemctl restart waitbox-runner.service
