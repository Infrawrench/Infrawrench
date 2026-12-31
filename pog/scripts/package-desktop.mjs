#!/usr/bin/env node
// First generate @infrawrench/pog-desktop for the current platform.
// --release also makes the standalone CLI archives, installers and update payloads.
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { prepare, root, out, version } from "./desktop/prepare.mjs";
import { macBundle, macRelease } from "./desktop/mac.mjs";
import { windowsResource } from "./desktop/windows.mjs";
import { checkLauncher } from "./desktop/check-cli.mjs";

const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--release"))
  throw new Error("Usage: package-desktop.mjs [--release]");
const release = args.includes("--release");
const mac = process.platform === "darwin";
const win = process.platform === "win32";
if ((!mac && !win && process.platform !== "linux") || !["arm64", "x64"].includes(process.arch))
  throw new Error("Unsupported desktop platform");

const run = (program, args, env = {}) =>
  execFileSync(program, args, { cwd: root, stdio: "inherit", env: { ...process.env, ...env } });
const cliRoot = join(root, "app/packages/cli");
const cliBuild = join(cliRoot, "out/cli");
const cliName = win ? "infrawrench.exe" : "infrawrench";
const cli = join(cliBuild, "sea", cliName);
const artifacts = join(out, "release");
for (const dir of [artifacts, join(cliBuild, "release")])
  rmSync(dir, { recursive: true, force: true });
mkdirSync(artifacts, { recursive: true });
run(process.execPath, [join(cliRoot, "scripts/build-cli.mjs")]);
run(process.execPath, [join(cliRoot, "scripts/package-cli.mjs")], {
  CLI_CODESIGN_IDENTITY: process.env.SIGN_IDENTITY || "-",
});
const source = prepare();
const target = resolve(process.env.CARGO_TARGET_DIR ?? join(out, "target"));
const build = [
  win ? "rustc" : "build",
  "--release",
  "--locked",
  "--jobs",
  process.env.JOBS || "4",
  "--config",
  "profile.release.package.pog_gpui_app.opt-level='s'",
  "--config",
  "profile.release.package.pog_gpui_app.codegen-units=64",
  ...(mac
    ? [
        "--config",
        `target.'cfg(target_os = "macos")'.rustflags=["-Cforce-unwind-tables=no", "-Cllvm-args=-emit-compact-unwind-non-canonical"]`,
      ]
    : []),
  "--manifest-path",
  "Cargo.toml",
  ...(win ? ["--bin", "pog_gpui_app", "--", `-Clink-arg=${windowsResource(source)}`] : []),
];
const portableLinux = process.platform === "linux" && release;
const builder = portableLinux
  ? ["bash", join(root, "pog/scripts/desktop/linux-build.sh")]
  : mac
    ? ["sh", "ghostty.sh"]
    : ["cargo"];
execFileSync(builder[0], [...builder.slice(1), ...build], {
  cwd: source,
  stdio: "inherit",
  env: {
    ...process.env,
    CARGO_TARGET_DIR: target,
    CARGO_PROFILE_RELEASE_OPT_LEVEL: "2",
    CARGO_PROFILE_RELEASE_STRIP: mac ? "debuginfo" : "symbols",
    MACOSX_DEPLOYMENT_TARGET: "13.0",
  },
});
const binary = join(target, "release", win ? "pog_gpui_app.exe" : "pog_gpui_app");
const notices = [
  join(root, "LICENSE"),
  join(source, "ghostty-LICENSE.txt"),
  join(cliBuild, "THIRD_PARTY_LICENSES.txt"),
  ...(portableLinux ? [join(target, "OpenSSL-LICENSE.txt")] : []),
];
const stage = join(out, "unpacked");
function unpacked() {
  rmSync(stage, { recursive: true, force: true });
  const resources = join(stage, "resources");
  mkdirSync(join(resources, "cli"), { recursive: true });
  const exe = join(stage, win ? "Infrawrench.exe" : "Infrawrench");
  copyFileSync(binary, exe);
  copyFileSync(cli, join(resources, "cli", cliName));
  chmodSync(exe, 0o755);
  chmodSync(join(resources, "cli", cliName), 0o755);
  for (const file of notices) copyFileSync(file, join(resources, basename(file)));
  return exe;
}

const exe = mac ? macBundle(binary, cli, notices) : unpacked();
checkLauncher(exe, version);
if (release) {
  if (mac) {
    // The hosted runner also needs space for both notarized images.
    if (process.env.GITHUB_ACTIONS === "true" && target === join(out, "target"))
      execFileSync("cargo", ["clean", "--release", "--target-dir", target], {
        cwd: source,
        stdio: "inherit",
      });
    macRelease(artifacts);
  } else {
    const { installers } = await import("./desktop/installers.mjs");
    installers(stage, artifacts);
  }
  for (const file of readdirSync(join(cliBuild, "release")))
    copyFileSync(join(cliBuild, "release", file), join(artifacts, file));
}
