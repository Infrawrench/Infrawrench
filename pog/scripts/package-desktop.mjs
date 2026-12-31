#!/usr/bin/env node
// First generate @infrawrench/pog-desktop for the current platform.
// CI can run the two phases separately so retries never need to recompile.
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { cliBuild, cliRoot, compile, packageInputs } from "./desktop/compile.mjs";
import { root, out, version } from "./desktop/prepare.mjs";
import { macBundle, macRelease } from "./desktop/mac.mjs";
import { checkLauncher } from "./desktop/check-cli.mjs";

const args = process.argv.slice(2);
const release = args.includes("--release");
const compileOnly = args.includes("--compile-only");
const packageOnly = args.includes("--package-only");
if (
  (compileOnly && packageOnly) ||
  args.some((a) => !["--release", "--compile-only", "--package-only"].includes(a))
)
  throw new Error("Usage: package-desktop.mjs [--release] [--compile-only | --package-only]");
const mac = process.platform === "darwin";
const win = process.platform === "win32";
if ((!mac && !win && process.platform !== "linux") || !["arm64", "x64"].includes(process.arch))
  throw new Error("Unsupported desktop platform");

if (!packageOnly) {
  const arch = compileOnly ? process.env.DESKTOP_ARCH || process.arch : process.arch;
  await compile(arch, release);
}
if (compileOnly) process.exit(0);
const { binary, notices } = packageInputs(release);
const artifacts = join(out, "release");
rmSync(artifacts, { recursive: true, force: true });
mkdirSync(artifacts, { recursive: true });
if (release) {
  rmSync(join(cliBuild, "release"), { recursive: true, force: true });
  execFileSync(process.execPath, [join(cliRoot, "scripts/package-cli.mjs")], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, CLI_CODESIGN_IDENTITY: process.env.SIGN_IDENTITY || "-" },
  });
}
const stage = join(out, "unpacked");
function unpacked() {
  rmSync(stage, { recursive: true, force: true });
  const resources = join(stage, "resources");
  mkdirSync(resources, { recursive: true });
  const exe = join(stage, win ? "Infrawrench.exe" : "Infrawrench");
  copyFileSync(binary, exe);
  chmodSync(exe, 0o755);
  for (const file of notices) copyFileSync(file, join(resources, basename(file)));
  return exe;
}

const exe = mac ? macBundle(binary, notices) : unpacked();
checkLauncher(exe, version);
if (release) {
  if (mac) {
    await macRelease(artifacts);
  } else {
    const { installers } = await import("./desktop/installers.mjs");
    installers(stage, artifacts);
  }
  for (const file of readdirSync(join(cliBuild, "release")))
    copyFileSync(join(cliBuild, "release", file), join(artifacts, file));
}
