// Compile before loading signing credentials. Both Mac targets can be built
// on Apple Silicon and then packaged and tested on their respective CPUs.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { out, prepare, root, version } from "./prepare.mjs";
import { windowsResource } from "./windows.mjs";

export const compiled = join(out, "compiled");
export const cliRoot = join(root, "app/packages/cli");
export const cliBuild = join(cliRoot, "out/cli");
const standalone = ["infrawrench.cjs", "THIRD_PARTY_LICENSES.txt"];
const mac = process.platform === "darwin";
const win = process.platform === "win32";
const binary = join(compiled, win ? "Infrawrench.exe" : "Infrawrench");

export function cargoTarget(platform, host, arch) {
  if (host === arch && ["x64", "arm64"].includes(arch)) return "";
  if (platform === "darwin" && host === "arm64" && arch === "x64") {
    return "x86_64-apple-darwin";
  }
  throw new Error(`Unsupported desktop target ${platform} ${arch} on ${host}`);
}

function identity(arch, release) {
  return {
    version,
    platform: process.platform,
    arch,
    release,
    revision: process.env.GITHUB_SHA || "local",
    compiler: process.env.POG_REVISION || "local",
  };
}

export async function compile(arch, release) {
  const triple = cargoTarget(process.platform, process.arch, arch);
  rmSync(compiled, { recursive: true, force: true });
  mkdirSync(compiled, { recursive: true });
  const { buildCli, generateCli } = await import("../../../app/packages/cli/scripts/build-cli.mjs");
  if (release) {
    // The standalone JS bundle is portable. Its executable will be made
    // with the target runner's Node, independently of the desktop CLI.
    await buildCli();
    mkdirSync(join(compiled, "standalone"));
    for (const file of standalone)
      copyFileSync(join(cliBuild, file), join(compiled, "standalone", file));
  } else {
    generateCli();
  }

  const source = prepare();
  const { buildParser } = await import("../../../app/packages/cli/scripts/build-parser.mjs");
  const parserNotices = await buildParser(join(source, "cli"));
  const target = resolve(process.env.CARGO_TARGET_DIR ?? join(out, "target"));
  const build = [
    "rustc",
    "--release",
    "--locked",
    "--jobs",
    process.env.JOBS || "4",
    "--config",
    "profile.release.package.pog_gpui_app.opt-level='z'",
    "--config",
    "profile.release.package.pog_gpui_app.codegen-units=32",
    ...(mac
      ? [
          "--config",
          `target.'cfg(target_os = "macos")'.rustflags=["-Cforce-unwind-tables=no", "-Cllvm-args=-emit-compact-unwind-non-canonical"]`,
        ]
      : []),
    "--manifest-path",
    "Cargo.toml",
    ...(triple ? ["--target", triple] : []),
    "--bin",
    "pog_gpui_app",
    "--",
    // Skip local ThinLTO only for the large generated crate.
    "-Clto=off",
    ...(win ? [`-Clink-arg=${windowsResource(source)}`] : []),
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

  copyFileSync(join(target, triple, "release", win ? "pog_gpui_app.exe" : "pog_gpui_app"), binary);
  if (mac) execFileSync("strip", [binary]);
  // The final ELF can still contain .symtab from static native libraries.
  if (portableLinux) execFileSync("strip", ["--strip-unneeded", binary]);
  for (const path of [
    join(source, "ghostty-LICENSE.txt"),
    parserNotices,
    ...(portableLinux ? [join(target, "OpenSSL-LICENSE.txt")] : []),
  ])
    copyFileSync(path, join(compiled, basename(path)));
  // Write this last so an interrupted compile cannot be packaged.
  writeFileSync(join(compiled, "build.json"), JSON.stringify(identity(arch, release)));
}

export function checkBuild(info, release) {
  const expected = identity(process.arch, release);
  for (const [key, value] of Object.entries(expected)) {
    if (info[key] !== value) throw new Error(`Compiled desktop ${key} does not match this job`);
  }
}

export function packageInputs(release) {
  checkBuild(JSON.parse(readFileSync(join(compiled, "build.json"), "utf8")), release);
  if (mac) {
    const cpu = execFileSync("lipo", ["-archs", binary], { encoding: "utf8" }).trim();
    if (cpu !== (process.arch === "x64" ? "x86_64" : "arm64"))
      throw new Error(`Unexpected Mac executable architecture ${cpu}`);
  }
  if (release) {
    mkdirSync(cliBuild, { recursive: true });
    for (const file of standalone)
      copyFileSync(join(compiled, "standalone", file), join(cliBuild, file));
  }
  const notices = [
    join(root, "LICENSE"),
    join(compiled, "ghostty-LICENSE.txt"),
    join(compiled, "THIRD_PARTY_LICENSES.txt"),
    ...(process.platform === "linux" && release ? [join(compiled, "OpenSSL-LICENSE.txt")] : []),
  ];
  return { binary, notices };
}
