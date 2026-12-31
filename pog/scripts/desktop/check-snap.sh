#!/usr/bin/env bash
# Run in an isolated Ubuntu runner with the release snap installed.
set -euo pipefail
version=$1
test "$(snap run infrawrench --version)" = "$version"
test "$(snap run infrawrench --cli --version)" = "$version"
test "$(snap run infrawrench.cli --version)" = "$version"
snap run infrawrench cli status --json | jq -e \
  '.installed and .path == "/snap/bin/infrawrench" and .stale == false'
snap run infrawrench cli install --json | jq -e '.path == "/snap/bin/infrawrench"'
test ! -e "$HOME/snap/infrawrench/current/.local/bin/infrawrench"

# Keep the runner's session bus. A private bus prevents snapd from creating
# the application's systemd scope.
XDG_RUNTIME_DIR="/run/user/$(id -u)"
export XDG_RUNTIME_DIR
export XDG_SESSION_TYPE=x11
if [[ -S "$XDG_RUNTIME_DIR/bus" ]]; then
  export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
  dbus-update-activation-environment DISPLAY XAUTHORITY XDG_SESSION_TYPE XDG_RUNTIME_DIR
fi
openbox >wm.log 2>&1 &
wm=$!
sleep 1
snap run infrawrench --desktop >desktop.log 2>&1 &
app=$!
cleanup() {
  tail -20 desktop.log
  kill "$app" "$wm" 2>/dev/null || true
}
trap cleanup EXIT

# A missing graphics provider can leave a process alive without a window.
for _ in {1..45}; do
  kill -0 "$app"
  window=$(xdotool search --onlyvisible --class '^Infrawrench$' 2>/dev/null | head -1 || true)
  if [[ -n "$window" ]]; then break; fi
  sleep 1
done
test -n "$window"
xdotool windowactivate --sync "$window"
sleep 5
# Continue locally on the welcome screen, then edit the home search box.
xdotool mousemove --window "$window" 646 665 click 1
sleep 2
xdotool mousemove --window "$window" 393 149 click 1
xdotool type --delay 70 'agnts'
xdotool key --delay 100 Left Left Left e End ctrl+a ctrl+c
sleep 1
test "$(timeout 7 xclip -selection clipboard -out)" = agents
echo "Verified installed snap, desktop input and CLI"
xdotool key alt+F4
