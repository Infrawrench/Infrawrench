#!/usr/bin/env bash
# Match v2's /opt tree, desktop file and executable. The lowercase binary
# under /usr/bin belongs to the independently installable infrawrench-cli.
set -euo pipefail
stage=$1
release=$2
icon=$3
version=$4
case "$5" in
  x64) arch=amd64 ;;
  arm64) arch=arm64 ;;
  *) exit 2 ;;
esac
test "$arch" = "$(dpkg --print-architecture)"
# Check both executables because the v2 launcher enters through the GUI.
glibc_min=2.28
for exe in "$stage/Infrawrench" "$stage/resources/cli/infrawrench"; do
  required=$(readelf --version-info "$exe" | grep -oE 'GLIBC_[0-9]+(\.[0-9]+)+' | sort -Vu | tail -1)
  echo "$exe requires $required"
  dpkg --compare-versions "${required#GLIBC_}" le "$glibc_min"
done
pkg=$(mktemp -d)
trap 'rm -r "$pkg"' EXIT
chmod 755 "$pkg"
mkdir -p "$pkg"/{DEBIAN,opt,usr/bin,usr/share/applications,usr/share/icons/hicolor/512x512/apps}
cp -a "$stage" "$pkg/opt/Infrawrench"
ln -s /opt/Infrawrench/Infrawrench "$pkg/usr/bin/Infrawrench"
install -m644 "$icon" "$pkg/usr/share/icons/hicolor/512x512/apps/Infrawrench.png"
cat > "$pkg/usr/share/applications/Infrawrench.desktop" <<'DESKTOP'
[Desktop Entry]
Name=Infrawrench
Exec=/opt/Infrawrench/Infrawrench %U
Icon=Infrawrench
Type=Application
Categories=Development;
MimeType=x-scheme-handler/infrawrench;
Terminal=false
StartupWMClass=Infrawrench
DESKTOP
# Resolve ELF dependencies of both the application and standalone CLI from
# this distribution. Desktop services and Vulkan are loaded dynamically.
mkdir -p "$pkg/debian"
cat > "$pkg/debian/control" <<'CONTROL'
Source: infrawrench
Section: devel
Priority: optional
Maintainer: Infrawrench Services, Inc. <astrid@infrawrench.com>

Package: infrawrench
Architecture: any
Description: Infrawrench desktop
CONTROL
# On recent Debian systems libpthread and libdl are part of libc. Scanning
# their compatibility stubs would impose the packaging host's 2.34 floor.
# Use the verified ELF baseline above for libc and scan all other libraries.
deps=$(cd "$pkg" && dpkg-shlibdeps -O -xlibc6 -eopt/Infrawrench/Infrawrench -eopt/Infrawrench/resources/cli/infrawrench | sed -n 's/^shlibs:Depends=//p')
test -n "$deps"
rm "$pkg/debian/control"
rmdir "$pkg/debian"
cat > "$pkg/DEBIAN/control" <<CONTROL
Package: infrawrench
Version: $version
Architecture: $arch
Section: devel
Priority: optional
Maintainer: Infrawrench Services, Inc. <astrid@infrawrench.com>
Homepage: https://infrawrench.com
Depends: libc6 (>= $glibc_min), $deps, xdg-utils, libvulkan1, libfontconfig1, libx11-6, libwayland-client0
Recommends: default-dbus-session-bus | dbus-session-bus, gnome-keyring | keepassxc, mesa-vulkan-drivers
Description: Infrawrench desktop
 Manage infrastructure and cloud costs in a native desktop app.
CONTROL
# On upgrade dpkg unpacks our link *before* running the old Electron
# package's postrm. Its update-alternatives cleanup deletes the new link.
cat > "$pkg/DEBIAN/postinst" <<'POSTINST'
#!/bin/sh
set -eu
link="${DPKG_ROOT:-}/usr/bin/Infrawrench"
if [ "$1" = configure ] && [ ! -L "$link" ] && [ ! -e "$link" ]; then
  ln -s /opt/Infrawrench/Infrawrench "$link"
fi
POSTINST
chmod 755 "$pkg/DEBIAN/postinst"
deb="$release/Infrawrench_${version}_${arch}.deb"
dpkg-deb --root-owner-group -Zxz -z6 --build "$pkg" "$deb"
dpkg-deb --info "$deb"

# Exercise the packaged maintainer script with the link missing after a
# v2 upgrade, then again on reconfiguration. Leave the CLI path alone.
check="$pkg/upgrade-check"
mkdir -p "$check/usr/bin"
dpkg-deb --control "$deb" "$check/DEBIAN"
touch "$check/usr/bin/infrawrench"
for previous in 2.8.0 "$version"; do
  DPKG_ROOT="$check" "$check/DEBIAN/postinst" configure "$previous"
  test "$(readlink "$check/usr/bin/Infrawrench")" = /opt/Infrawrench/Infrawrench
  test -f "$check/usr/bin/infrawrench"
done
if [[ "$arch" != amd64 ]]; then exit 0; fi

snap="$pkg/snap"
mkdir -p "$snap/meta/gui" "$snap/lib"
cp -a "$stage/." "$snap/"
install -m644 "$icon" "$snap/meta/gui/icon.png"
# Snap expands this variable when the desktop entry is installed.
# shellcheck disable=SC2016
sed -e 's|^Exec=.*|Exec=infrawrench --desktop %U|' -e 's|^Icon=.*|Icon=${SNAP}/meta/gui/icon.png|' \
  "$pkg/usr/share/applications/Infrawrench.desktop" > "$snap/meta/gui/infrawrench.desktop"
cat > "$snap/meta/snap.yaml" <<YAML
name: infrawrench
version: '$version'
base: core24
summary: Infrawrench desktop
description: Manage infrastructure and cloud costs in a native desktop app.
architectures: [amd64]
grade: stable
confinement: strict
plugs:
  gpu-2404:
    interface: content
    target: \$SNAP/gpu-2404
    default-provider: mesa-2404
  gnome-46-2404:
    interface: content
    target: \$SNAP/gnome-platform
    default-provider: gnome-46-2404
apps:
  infrawrench:
    command: bin/infrawrench
    desktop: meta/gui/infrawrench.desktop
    plugs: [home, network, network-bind, desktop, desktop-legacy, x11, wayland, opengl, password-manager-service, audio-playback, audio-record]
    environment:
      LD_LIBRARY_PATH: \$SNAP/lib:\$SNAP/gnome-platform/usr/lib/x86_64-linux-gnu:\$LD_LIBRARY_PATH
      XDG_DATA_DIRS: \$SNAP/gnome-platform/usr/share:/usr/local/share:/usr/share
      XKB_CONFIG_ROOT: \$SNAP/gnome-platform/usr/share/X11/xkb
      XLOCALEDIR: \$SNAP/share/X11/locale
  cli:
    command: resources/cli/infrawrench
    plugs: [home, network, network-bind, desktop]
YAML
# Mesa supplies the graphics libraries at runtime through gpu-2404.
# libxkbcommon also needs locale data for compose keys under confinement.
mkdir -p "$snap"/{bin,gpu-2404,gnome-platform,share/X11}
install -m755 "$(dirname "$0")/snap-launch" "$snap/bin/infrawrench"
cp -a /usr/share/X11/locale "$snap/share/X11/"
cp /usr/share/doc/libx11-data/copyright "$snap/resources/libx11-data.copyright"
# core24 provides glibc. Include non-base runtime libraries in the snap.
while read -r file; do
  case "$(basename "$file")" in
    libc.so.*|libm.so.*|libpthread.so.*|libdl.so.*|librt.so.*|libresolv.so.*) continue ;;
  esac
  cp -L "$file" "$snap/lib/"
  package=$(dpkg-query -S "$(realpath "$file")" 2>/dev/null | head -n1 | cut -d: -f1 || true)
  if [[ -n "$package" && -f "/usr/share/doc/$package/copyright" ]]; then
    cp "/usr/share/doc/$package/copyright" "$snap/resources/$package.copyright"
  fi
done < <(ldd "$stage/Infrawrench" "$stage/resources/cli/infrawrench" | awk '$2=="=>" && $3~/^\// {print $3}' | sort -u)
snap pack --filename="Infrawrench_${version}_amd64.snap" "$snap" "$release"
