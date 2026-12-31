# pog.infrawrench.com

The Pog language's site: one static page (`public/`) and a small Worker (`src/worker.ts`) that serves compiler builds under `/download/<file>` from the `pog-downloads` R2 bucket. `public/install.sh` is the `curl | sh` installer for macOS and Linux.

```sh
pnpm --filter @infrawrench/pog-website test
pnpm --filter @infrawrench/pog-website dev      # wrangler dev
```

`.infrawrench/ci/pog-website-deploy.yml` deploys on every push to `main` that touches this folder. The page's Pog sample is checked with `pog check` (both targets) and `pog rizz --check`; keep it compiling when the language changes.

## Builds

The compiler lives in its own repository (`Infrawrench/pog` on the forge). It has no Rust dependencies, so every target cross-compiles from one Linux machine with `cargo-zigbuild`; macOS builds come from a Mac.

| File                     | Target                       |
| ------------------------ | ---------------------------- |
| `pog-macos-arm64.tar.gz` | `aarch64-apple-darwin`       |
| `pog-macos-x64.tar.gz`   | `x86_64-apple-darwin`        |
| `pog-linux-x64.tar.gz`   | `x86_64-unknown-linux-musl`  |
| `pog-linux-arm64.tar.gz` | `aarch64-unknown-linux-musl` |
| `pog-windows-x64.zip`    | `x86_64-pc-windows-gnu`      |

Each archive holds one folder, `pog-<os>-<arch>/`, with `bin/pog` (`pog.exe` on Windows), the compiler's `runtime/` folder from the same commit (the compiler finds it beside `bin/`), `LICENSE`, `README.md` and `VERSION`. Each file has a `<file>.sha256` beside it in `shasum -a 256` format, which `install.sh` checks, and `version.txt` names the release.

The names are stable: a release replaces the objects in place (the Worker caches them for five minutes).

```sh
for f in out/*; do
  pnpm exec wrangler r2 object put "pog-downloads/$(basename "$f")" --file "$f" --remote
done
```
