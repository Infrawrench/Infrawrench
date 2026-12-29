#!/usr/bin/env node
// Makes the macOS app, dist/desktop/Infrawrench Pog.app. It is one native
// program, so it needs neither Bun nor this folder afterwards.
//
//   pog workspace build . --filter @infrawrench/pog-desktop --target rust --platform macos --force
//   node pog/scripts/package-desktop.mjs
//
// With SIGN_IDENTITY set to a Developer ID, it also makes the two files of a
// release that the app updates itself from: the zip and latest-ship-mac.yml.
// With APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD and APPLE_TEAM_ID as well, Apple
// notarizes it first.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const NAME = "Infrawrench Pog";
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const made = join(root, "dist/infrawrench__pog-desktop");
const out = join(root, "dist/desktop");
const source = join(out, "source");
const contents = join(out, `${NAME}.app`, "Contents");
if (!existsSync(join(made, "main.rs")))
  throw new Error("Build @infrawrench/pog-desktop for macOS first");

const run = (program, args, options = {}) =>
  execFileSync(program, args, { stdio: ["ignore", "inherit", "inherit"], ...options });

rmSync(join(out, `${NAME}.app`), { recursive: true, force: true });
rmSync(source, { recursive: true, force: true });
mkdirSync(join(contents, "MacOS"), { recursive: true });
mkdirSync(join(contents, "Resources"), { recursive: true });

// The sidebar can install the standalone command even when launched from
// Finder. Keep the bundle and its licence notices under the code signature.
const cli = join(root, "dist/cli");
run(process.execPath, [join(root, "../app/packages/cli/scripts/build-cli.mjs"), "--out", cli]);
for (const file of ["infrawrench.cjs", "THIRD_PARTY_LICENSES.txt"]) {
  cpSync(join(cli, file), join(contents, "Resources/cli", file));
}

// Building from a copy leaves what `pog` wrote as it was. With its times kept,
// a second run has nothing to build.
cpSync(made, source, { recursive: true, preserveTimestamps: true });
// The exact libraries of the last build. A release takes those and no others,
// and a build on somebody's own machine may change them.
const lock = join(root, "apps/desktop/Cargo.lock");
if (existsSync(lock)) cpSync(lock, join(source, "Cargo.lock"));

const target = process.env.CARGO_TARGET_DIR ?? join(out, "target");
// Panics find their way out through these tables. LLVM writes Rust's in a
// long format unless told otherwise, and macOS has a compact one: 7 MB less.
const COMPACT_UNWIND = `target.'cfg(target_os = "macos")'.rustflags=["-Cforce-unwind-tables=no", "-Cllvm-args=-emit-compact-unwind-non-canonical"]`;
// Optimised for size, the app's own code is smaller and no slower than at level
// 1. Level 3 would make it far larger. Fewer JOBS need less memory.
run(
  "cargo",
  [
    "build",
    "--release",
    ...(process.env.CI ? ["--locked"] : []),
    "--jobs",
    process.env.JOBS ?? "6",
    "--config",
    "profile.release.package.pog_gpui_app.opt-level='s'",
    "--config",
    "profile.release.package.pog_gpui_app.codegen-units=64",
    "--config",
    COMPACT_UNWIND,
    "--manifest-path",
    join(source, "Cargo.toml"),
  ],
  {
    cwd: source,
    env: {
      ...process.env,
      CARGO_TARGET_DIR: target,
      CARGO_PROFILE_RELEASE_OPT_LEVEL: "2",
      CARGO_PROFILE_RELEASE_STRIP: "debuginfo",
      MACOSX_DEPLOYMENT_TARGET: "13.0",
    },
  },
);
if (!process.env.CI) cpSync(join(source, "Cargo.lock"), lock);
cpSync(join(target, "release/pog_gpui_app"), join(contents, "MacOS", NAME));
// Cargo leaves the names of its functions in, which are 28 MB.
run("strip", [join(contents, "MacOS", NAME)]);

const icons = join(out, "icon.iconset");
rmSync(icons, { recursive: true, force: true });
mkdirSync(icons);
const drawn = join(root, "apps/desktop/assets/icon.png");
for (const size of [16, 32, 128, 256, 512]) {
  for (const scale of [1, 2]) {
    const pixels = String(size * scale);
    const file = join(icons, `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`);
    run("sips", ["-z", pixels, pixels, drawn, "--out", file], { stdio: "ignore" });
  }
}
run("iconutil", ["-c", "icns", icons, "-o", join(contents, "Resources/icon.icns")]);

const version = /^version = "(.+)"$/m.exec(
  readFileSync(join(root, "apps/desktop/pog.toml"), "utf8"),
)[1];
// The local test bundle leaves the production URL scheme with the installed release.
const info = {
  CFBundleName: NAME,
  CFBundleDisplayName: NAME,
  CFBundleExecutable: NAME,
  CFBundleIdentifier: "com.infrawrench.desktop.ship",
  CFBundleIconFile: "icon.icns",
  CFBundlePackageType: "APPL",
  CFBundleShortVersionString: version,
  CFBundleVersion: version,
  LSMinimumSystemVersion: "13.0",
  NSHighResolutionCapable: true,
};
writeFileSync(join(contents, "Info.plist"), JSON.stringify(info));
run("plutil", ["-convert", "xml1", join(contents, "Info.plist")]);
const app = join(out, `${NAME}.app`);
const identity = process.env.SIGN_IDENTITY;
// Signed for this Mac only, unless SIGN_IDENTITY names a certificate. Apple
// only notarizes apps with the hardened runtime and a timestamp.
const release = identity ? ["--options", "runtime", "--timestamp"] : [];
run("codesign", ["--force", ...release, "--sign", identity ?? "-", app]);
run("codesign", ["--verify", "--strict", app]);
if (identity) {
  // The same rule as in packages/providers/src/live/updates.pog, which would
  // refuse anything else.
  const ours =
    '=anchor apple generic and identifier "com.infrawrench.desktop.ship" and certificate leaf[subject.OU] = "CS54L4CF2Z" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists';
  run("codesign", ["--verify", "--deep", "--strict", "-R", ours, app]);
  const zip = `Infrawrench-Pog-${process.arch === "arm64" ? "arm64" : "x86_64"}.zip`;
  const pack = () => {
    rmSync(join(out, zip), { force: true });
    run("ditto", ["-c", "-k", "--keepParent", app, join(out, zip)]);
  };
  pack();
  const { APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID } = process.env;
  if (APPLE_ID && APPLE_APP_SPECIFIC_PASSWORD && APPLE_TEAM_ID) {
    const account = ["--apple-id", APPLE_ID, "--team-id", APPLE_TEAM_ID];
    const secret = ["--password", APPLE_APP_SPECIFIC_PASSWORD];
    try {
      run("xcrun", ["notarytool", "submit", join(out, zip), "--wait", ...account, ...secret]);
    } catch {
      // The error itself would repeat the password.
      throw new Error("Apple didn't notarize the app");
    }
    // Stapling fails when Apple turned it down. The zip is made again to hold
    // the ticket, so that the app opens without asking Apple.
    run("xcrun", ["stapler", "staple", app]);
    pack();
  }
  const sha512 = createHash("sha512")
    .update(readFileSync(join(out, zip)))
    .digest("base64");
  writeFileSync(
    join(out, "latest-ship-mac.yml"),
    `version: ${version}\nfiles:\n  - url: ${zip}\n    sha512: ${sha512}\n`,
  );
}
console.log(`Made ${relative(process.cwd(), app)}`);
