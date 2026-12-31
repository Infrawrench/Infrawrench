#!/usr/bin/env bash
# Build on the same glibc baseline as the bundled Node CLI. The host handles
# packaging, so an AppImage doesn't pick up the hosted runner's libc version.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
target=${CARGO_TARGET_DIR:?}
mkdir -p "$target"
sysroot=$(rustc --print sysroot)
zig=$(dirname "$(realpath "${ZIG:-$(command -v zig)}")")
builder=$(docker build -q - < "$here/linux.Dockerfile")
docker run --rm --cap-drop ALL --security-opt=no-new-privileges --user "$(id -u):$(id -g)" \
  -v "$sysroot:/rust:ro" -v "$zig:/zig:ro" -v "$PWD:/src:ro" -v "$target:/out" \
  -e HOME=/out -e ZIG=/zig/zig -e CARGO_HOME=/out/cargo -e CARGO_TARGET_DIR=/out \
  -e CARGO_NET_RETRY -e CARGO_PROFILE_RELEASE_OPT_LEVEL -e CARGO_PROFILE_RELEASE_STRIP \
  -w /src "$builder" cargo "$@"

# Install the license for the statically linked TLS library alongside the app.
version=$(awk '/^name = "openssl-src"$/ { getline; gsub(/"/, "", $3); print $3 }' Cargo.lock)
test -n "$version"
cp "$target"/cargo/registry/src/*/"openssl-src-$version"/openssl/LICENSE.txt "$target/OpenSSL-LICENSE.txt"
