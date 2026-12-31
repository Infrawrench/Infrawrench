// Only the packaged executable dispatches --cli. The workspace output also
// feeds test fixtures and dev builds, so never edit it in place.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const root = resolve(here, "../../..");
export const out = join(root, "pog/dist/desktop");
export const version = /^version = "(\d+\.\d+\.\d+)"$/m.exec(
  readFileSync(join(root, "pog/apps/desktop/pog.toml"), "utf8"),
)?.[1];
if (
  !version ||
  version !==
    JSON.parse(readFileSync(join(root, "app/packages/cli/package.json"), "utf8")).version ||
  version !==
    /^version = "(\d+\.\d+\.\d+)"$/m.exec(
      readFileSync(join(root, "app/packages/cli/pog.toml"), "utf8"),
    )?.[1] ||
  version !==
    /func appVersion\(\) string \{\s+return "(\d+\.\d+\.\d+)"/.exec(
      readFileSync(join(root, "pog/packages/ui-core/src/index.pog"), "utf8"),
    )?.[1]
) {
  throw new Error("Use the same stable version in the desktop and CLI manifests");
}

export function replaceOnce(text, old, value) {
  const parts = text.split(old);
  if (parts.length !== 2) throw new Error(`Expected one ${old} in the generated project`);
  return parts.join(value);
}

export function prepare() {
  const generated = join(root, "pog/dist/infrawrench__pog-desktop");
  const source = join(out, "source");
  const main = readFileSync(join(generated, "main.rs"), "utf8");
  let entry = replaceOnce(
    main,
    "\nfn main() {\n",
    "\nmod launch;\nfn main() {\n    launch::dispatch();\n",
  );
  if (process.platform === "linux") {
    // Tie X11 WM_CLASS and Wayland app_id to Infrawrench.desktop.
    entry = replaceOnce(
      entry,
      "let opts = WindowOptions {",
      'let opts = WindowOptions {\n            app_id: Some("Infrawrench".into()),',
    );
  }
  mkdirSync(out, { recursive: true });
  rmSync(source, { recursive: true, force: true });
  cpSync(generated, source, { recursive: true, preserveTimestamps: true });
  cpSync(join(root, "pog/apps/desktop/Cargo.lock"), join(source, "Cargo.lock"));
  cpSync(join(here, "launch.rs"), join(source, "launch.rs"));
  cpSync(join(root, "app/packages/cli/native"), join(source, "cli"), {
    recursive: true,
  });
  writeFileSync(join(source, "cli.version"), version);
  writeFileSync(
    join(source, "main.rs"),
    '#![cfg_attr(windows, windows_subsystem = "windows")]\n' + entry,
  );
  // Use one lockfile for all six builds. Linux AppImages must not depend on
  // a particular system OpenSSL/SQLite ABI. MSVC has no system SQLite.
  const manifest = join(source, "Cargo.toml");
  writeFileSync(
    manifest,
    readFileSync(manifest, "utf8") +
      `
[dependencies.tempfile]
version = "3"

[dependencies.crossterm]
version = "0.29"
default-features = false
features = ["events", "windows"]

[target.'cfg(unix)'.dependencies.signal-hook]
version = "0.3"
` +
      `\n[target.'cfg(any(windows, target_os = "linux"))'.dependencies.rusqlite]\nversion = "0.37"\nfeatures = ["bundled"]\n` +
      `\n[target.'cfg(target_os = "linux")'.dependencies.native-tls]\nversion = "0.2"\nfeatures = ["vendored"]\n` +
      // QuickJS 0.9 ships no pre-generated aarch64-pc-windows-msvc bindings.
      `\n[target.'cfg(all(windows, target_arch = "aarch64"))'.dependencies.rquickjs]\nversion = "0.9"\nfeatures = ["bindgen"]\n`,
  );
  return source;
}
