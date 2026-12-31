import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { out, root, version } from "./prepare.mjs";

const run = (tool, args, options = {}) =>
  execFileSync(tool, args, { stdio: "inherit", ...options });
const bundle = "Infrawrench.app";
const app = join(out, bundle);
const contents = join(app, "Contents");
const id = "com.infrawrench.desktop";
const minimumOS = "13.0";
const signing = process.env.SIGN_IDENTITY;
const rule = `=anchor apple generic and identifier "${id}" and certificate leaf[subject.OU] = "CS54L4CF2Z" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists`;

function icon() {
  const icons = join(out, "icon.iconset");
  rmSync(icons, { recursive: true, force: true });
  mkdirSync(icons);
  const drawn = join(root, "pog/apps/desktop/assets/icon.png");
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const pixels = String(size * scale);
      const file = join(icons, `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`);
      run("sips", ["-z", pixels, pixels, drawn, "--out", file], { stdio: "ignore" });
    }
  }
  run("iconutil", ["-c", "icns", icons, "-o", join(contents, "Resources/icon.icns")]);
}

function sign(path) {
  const flags = signing ? ["--options", "runtime", "--timestamp"] : [];
  run("codesign", ["--force", ...flags, "--sign", signing || "-", path]);
}

// Squirrel.Mac calls the replacement app's helper at this exact path.
// Keep only the launch entry point, signed inside its versioned bundle.
const shipIt = "Frameworks/Squirrel.framework/Resources/ShipIt";

function macRelauncher() {
  const framework = join(contents, "Frameworks/Squirrel.framework");
  const current = join(framework, "Versions/A");
  const resources = join(current, "Resources");
  mkdirSync(resources, { recursive: true });
  run("xcrun", [
    "clang",
    "-arch",
    process.arch === "arm64" ? "arm64" : "x86_64",
    `-mmacosx-version-min=${minimumOS}`,
    "-Os",
    "-Wall",
    "-Wextra",
    "-Werror",
    join(root, "pog/scripts/desktop/mac-relaunch.c"),
    "-o",
    join(current, "Squirrel"),
  ]);
  const plist = join(resources, "Info.plist");
  writeFileSync(
    plist,
    JSON.stringify({
      CFBundleExecutable: "Squirrel",
      CFBundleIdentifier: `${id}.v2-relaunch`,
      CFBundleName: "Squirrel",
      CFBundlePackageType: "FMWK",
      CFBundleShortVersionString: version,
      CFBundleVersion: version,
      LSMinimumSystemVersion: minimumOS,
    }),
  );
  run("plutil", ["-convert", "xml1", plist]);
  symlinkSync("A", join(framework, "Versions/Current"));
  symlinkSync("Versions/Current/Squirrel", join(framework, "Squirrel"));
  symlinkSync("Versions/Current/Resources", join(framework, "Resources"));
  symlinkSync("../Squirrel", join(resources, "ShipIt"));
  sign(framework);
  const launcher = join(contents, shipIt);
  checkMacTarget(launcher);
  run("codesign", ["--verify", "--strict", launcher]);
  for (const args of [[], ["wrong", app], ["___launch___", "/System/Applications"]]) {
    const result = spawnSync(launcher, args);
    if (result.status !== 64) throw new Error("Invalid v2 relaunch request was not rejected");
  }
}

function verify() {
  run("codesign", ["--verify", "--deep", "--strict", ...(signing ? ["-R", rule] : []), app]);
}

export function macBundle(native, cli, notices) {
  rmSync(app, { recursive: true, force: true });
  for (const dir of ["Helpers", "MacOS", "Resources"])
    mkdirSync(join(contents, dir), { recursive: true });
  const exe = join(contents, "MacOS/Infrawrench");
  const helper = join(contents, "Helpers/infrawrench");
  copyFileSync(native, exe);
  copyFileSync(cli, helper);
  chmodSync(exe, 0o755);
  chmodSync(helper, 0o755);
  run("strip", [exe]);
  for (const file of notices) cpSync(file, join(contents, "Resources", file.split("/").at(-1)));
  icon();
  macRelauncher();
  const info = {
    CFBundleName: "Infrawrench",
    CFBundleDisplayName: "Infrawrench",
    CFBundleExecutable: "Infrawrench",
    CFBundleIdentifier: id,
    CFBundleIconFile: "icon.icns",
    CFBundlePackageType: "APPL",
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
    CFBundleURLTypes: [
      {
        CFBundleTypeRole: "Editor",
        CFBundleURLName: "infrawrench",
        CFBundleURLSchemes: ["infrawrench"],
      },
    ],
    LSMinimumSystemVersion: minimumOS,
    LSApplicationCategoryType: "public.app-category.developer-tools",
    NSHighResolutionCapable: true,
    NSMicrophoneUsageDescription:
      "Infrawrench uses the microphone to record clips for the speech provider you choose.",
    IWBuildChannel: "stable",
    IWCloudOrigin: "https://app.infrawrench.com",
    IWTerminalEngine: "libghostty-vt",
    IWSourceRevision:
      process.env.GITHUB_SHA ||
      execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
    IWPogRevision: process.env.POG_REVISION || "local",
  };
  const plist = join(contents, "Info.plist");
  writeFileSync(plist, JSON.stringify(info));
  run("plutil", ["-convert", "xml1", plist]);
  // Only the CLI helper gets the V8 entitlements for its architecture.
  run("codesign", [
    "--verify",
    "--strict",
    ...(signing
      ? ["-R", '=anchor apple generic and certificate leaf[subject.OU] = "CS54L4CF2Z"']
      : []),
    helper,
  ]);
  sign(app);
  verify();
  console.log(`Built ${app}`);
  return exe;
}

// The release job stores credentials in a temporary keychain profile. No
// password is passed to packaging, printed on the command line or embedded.
function notarize(file, target = file) {
  run("xcrun", [
    "notarytool",
    "submit",
    file,
    "--keychain-profile",
    process.env.NOTARY_PROFILE,
    "--wait",
    "--timeout",
    "60m",
  ]);
  run("xcrun", ["stapler", "staple", target]);
  run("xcrun", ["stapler", "validate", target]);
}

// Check the actual Mach-O targets. A lower Info.plist value cannot make
// the embedded CLI run on an older macOS release.
export function checkMacTarget(file) {
  const build = execFileSync("xcrun", ["vtool", "-show-build", file], { encoding: "utf8" });
  const target = /^\s*minos\s+([\d.]+)\s*$/m.exec(build)?.[1];
  if (!target || target.localeCompare(minimumOS, "en", { numeric: true }) > 0)
    throw new Error(`${file} must support macOS ${minimumOS}, got ${target ?? "unknown"}`);
  console.log(`${file} targets macOS ${target}`);
}

export function macRelease(release) {
  if (!signing || !process.env.NOTARY_PROFILE)
    throw new Error("A release requires signing and notarization");
  checkMacTarget(join(contents, "MacOS/Infrawrench"));
  checkMacTarget(join(contents, "Helpers/infrawrench"));
  verify();
  const stem = `Infrawrench-${process.arch}`;
  const zip = join(release, stem + ".zip");
  const dmg = join(release, stem + ".dmg");
  const pack = () => {
    rmSync(zip, { force: true });
    run("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, zip]);
  };
  pack();
  notarize(zip, app);
  verify();
  run("spctl", ["--assess", "--type", "execute", "--verbose", app]);
  pack();
  const image = join(out, "image");
  rmSync(image, { recursive: true, force: true });
  mkdirSync(image);
  run("ditto", [app, join(image, bundle)]);
  symlinkSync("/Applications", join(image, "Applications"));
  // Auto-sizing can leave too little space for the second large binary.
  // Use the apparent size (APFS clones share blocks) plus filesystem overhead.
  const kib = parseInt(execFileSync("du", ["-skA", image], { encoding: "utf8" }), 10);
  if (!Number.isSafeInteger(kib) || kib <= 0) throw new Error("Cannot size the disk image");
  run("hdiutil", [
    "create",
    "-ov",
    "-fs",
    "HFS+",
    "-size",
    `${Math.ceil(kib / 1024) + 96}m`,
    "-format",
    "UDZO",
    "-volname",
    "Infrawrench",
    "-srcfolder",
    image,
    dmg,
  ]);
  sign(dmg);
  notarize(dmg);
  run("hdiutil", ["verify", dmg]);
  const mount = join(out, "verify-image");
  mkdirSync(mount, { recursive: true });
  run("hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", mount, dmg]);
  try {
    const installed = join(mount, bundle);
    run("codesign", ["--verify", "--deep", "--strict", "-R", rule, installed]);
    for (const file of ["MacOS/Infrawrench", "Helpers/infrawrench", "Resources/icon.icns", shipIt])
      run("cmp", [join(contents, file), join(installed, "Contents", file)]);
  } finally {
    run("hdiutil", ["detach", mount]);
  }
}
