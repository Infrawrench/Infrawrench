( [ -r /etc/os-release ] && . /etc/os-release 2>/dev/null; \
  printf 'os_id=%s\n' "${ID:-unknown}"; \
  printf 'os_name=%s\n' "${PRETTY_NAME:-${NAME:-unknown}}" )
printf 'arch=%s\n' "$(uname -m 2>/dev/null || echo unknown)"
have() { command -v "$1" >/dev/null 2>&1; }
pm=
for c in apt-get dnf yum apk pacman zypper; do have "$c" && { pm=$c; break; }; done
printf 'pm=%s\n' "$pm"
if [ "$(id -u 2>/dev/null)" = "0" ]; then priv=root
elif have sudo && sudo -n true >/dev/null 2>&1; then priv=sudo
elif have sudo; then priv=sudo-password
else priv=none; fi
printf 'priv=%s\n' "$priv"
have gunzip && printf 'gzip=1\n' || printf 'gzip=0\n'
xkb=0
for r in "${XKB_CONFIG_ROOT:-}" /usr/share/X11/xkb /usr/local/share/X11/xkb; do
  [ -n "$r" ] || continue
  { [ -f "$r/rules/evdev.xml" ] || [ -f "$r/rules/base.xml" ] || [ -d "$r/symbols" ]; } && xkb=1 && break
done
printf 'xkb=%s\n' "$xkb"
dbus=0
[ -n "${DBUS_SESSION_BUS_ADDRESS:-}" ] && dbus=1
for b in "${XDG_RUNTIME_DIR:-}/bus" "/run/user/$(id -u 2>/dev/null)/bus"; do
  [ -S "$b" ] && dbus=1
done
have dbus-run-session && dbus=1
printf 'dbus=%s\n' "$dbus"
fonts=0
for d in /usr/share/fonts /usr/local/share/fonts "${HOME:-/root}/.local/share/fonts" "${HOME:-/root}/.fonts"; do
  [ -d "$d" ] || continue
  f=$(find "$d" -type f \( -name '*.ttf' -o -name '*.otf' -o -name '*.ttc' -o -name '*.pfb' \) 2>/dev/null | head -n 1)
  [ -n "$f" ] && fonts=1 && break
done
printf 'fonts=%s\n' "$fonts"
mesa=0
for d in /usr/lib /usr/lib64 /usr/lib/*-linux-gnu* /usr/lib32; do
  m=$(ls "$d"/dri/*swrast*.so "$d"/dri/libgallium*.so "$d"/libGL.so.1 2>/dev/null | head -n 1)
  [ -n "$m" ] && mesa=1 && break
done
printf 'mesa=%s\n' "$mesa"
icons=0
for d in /usr/share/icons /usr/local/share/icons "${HOME:-/root}/.local/share/icons"; do
  [ -d "$d" ] || continue
  i=$(ls "$d"/*/index.theme 2>/dev/null | head -n 1)
  [ -n "$i" ] && icons=1 && break
done
printf 'icons=%s\n' "$icons"
staging=$({{staging}})
[ -n "$staging" ] && printf 'staging=1\n' || printf 'staging=0\n'
n=0
for d in /usr/share/applications /usr/local/share/applications "${HOME:-/root}/.local/share/applications"; do
  [ -d "$d" ] || continue
  c=$(ls "$d"/*.desktop 2>/dev/null | wc -l)
  n=$((n + c))
done
printf 'apps=%s\n' "$n"
exit 0
