#!/bin/sh
# Installs the Pog compiler on macOS or Linux:
#   curl -fsSL https://pog.infrawrench.com/install.sh | sh
# POG_INSTALL picks the folder (default ~/.pog); the command is linked into
# ~/.local/bin. Windows: download pog-windows-x64.zip from the site.
set -eu

base="https://pog.infrawrench.com/download"
dest="${POG_INSTALL:-$HOME/.pog}"
bin="$HOME/.local/bin"

case "$(uname -s)" in
  Darwin) os=macos ;;
  Linux) os=linux ;;
  *) echo "pog: no build for $(uname -s); see https://pog.infrawrench.com" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) echo "pog: no build for $(uname -m)" >&2; exit 1 ;;
esac

file="pog-$os-$arch.tar.gz"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT INT TERM

echo "Downloading $file"
curl -fsSL "$base/$file" -o "$tmp/$file"
curl -fsSL "$base/$file.sha256" -o "$tmp/$file.sha256"

want="$(cut -d ' ' -f 1 < "$tmp/$file.sha256")"
if command -v sha256sum > /dev/null 2>&1; then
  got="$(sha256sum "$tmp/$file" | cut -d ' ' -f 1)"
else
  got="$(shasum -a 256 "$tmp/$file" | cut -d ' ' -f 1)"
fi
if [ "$want" != "$got" ]; then
  echo "pog: checksum mismatch for $file" >&2
  exit 1
fi

mkdir -p "$tmp/pog"
tar -xzf "$tmp/$file" -C "$tmp/pog" --strip-components 1
# Only ever replace an earlier Pog install, never some other folder.
if [ -e "$dest" ] && [ ! -x "$dest/bin/pog" ]; then
  echo "pog: $dest exists and is not a Pog install; set POG_INSTALL to another folder" >&2
  exit 1
fi
rm -rf "$dest"
mkdir -p "$(dirname "$dest")" "$bin"
mv "$tmp/pog" "$dest"
ln -sf "$dest/bin/pog" "$bin/pog"

echo "Installed $("$dest/bin/pog" --version) to $dest"
# Parts of the standard library (Markdown, YAML, SSH...) load npm packages.
if command -v bun > /dev/null 2>&1; then
  (cd "$dest/runtime/ts" && bun install --frozen-lockfile --silent) ||
    echo "pog: bun install failed in $dest/runtime/ts; run it again later" >&2
else
  echo "Install Bun (https://bun.sh), then run: cd $dest/runtime/ts && bun install"
fi
case ":$PATH:" in
  *":$bin:"*) ;;
  *) echo "Add $bin to your PATH to run pog." ;;
esac
