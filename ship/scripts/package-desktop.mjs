#!/usr/bin/env node
// Makes the macOS app, dist/desktop/Infrawrench Ship.app. It is one native
// program, so it needs neither Bun nor this folder afterwards.
//
//   shipc build . --force && node scripts/package-desktop.mjs
//
// With SIGN_IDENTITY set to a Developer ID, it also makes the two files of a
// release that the app updates itself from: the zip and latest-ship-mac.yml.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const NAME = "Infrawrench Ship";
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const made = join(root, "dist/infrawrench__ship-desktop");
const out = join(root, "dist/desktop");
const source = join(out, "source");
const contents = join(out, `${NAME}.app`, "Contents");
if (!existsSync(join(made, "main.rs"))) throw new Error("Run `shipc build . --force` first");

const run = (program, args, options = {}) =>
  execFileSync(program, args, { stdio: ["ignore", "inherit", "inherit"], ...options });

rmSync(join(out, `${NAME}.app`), { recursive: true, force: true });
rmSync(source, { recursive: true, force: true });
mkdirSync(join(contents, "MacOS"), { recursive: true });
mkdirSync(join(contents, "Resources"), { recursive: true });

// Building from a copy leaves what `shipc` wrote as it was.
cpSync(made, source, { recursive: true });

const target = process.env.CARGO_TARGET_DIR ?? join(out, "target");
// Optimised for size, the app's own code is smaller and no slower than at level
// 1. Level 3 would make it far larger. Fewer JOBS need less memory.
run(
  "cargo",
  [
    "build",
    "--release",
    "--jobs",
    process.env.JOBS ?? "6",
    "--config",
    "profile.release.package.ship_gpui_app.opt-level='s'",
    "--config",
    "profile.release.package.ship_gpui_app.codegen-units=64",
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
cpSync(join(target, "release/ship_gpui_app"), join(contents, "MacOS", NAME));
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
  readFileSync(join(root, "apps/desktop/ship.toml"), "utf8"),
)[1];
// It leaves infrawrench:// links to the Electron app, which may be installed too.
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
  const zip = `Infrawrench-Ship-${process.arch === "arm64" ? "arm64" : "x86_64"}.zip`;
  run("ditto", ["-c", "-k", "--keepParent", app, join(out, zip)]);
  const sha512 = createHash("sha512")
    .update(readFileSync(join(out, zip)))
    .digest("base64");
  writeFileSync(
    join(out, "latest-ship-mac.yml"),
    `version: ${version}\nfiles:\n  - url: ${zip}\n    sha512: ${sha512}\n`,
  );
}
console.log(`Made ${relative(process.cwd(), app)}`);
