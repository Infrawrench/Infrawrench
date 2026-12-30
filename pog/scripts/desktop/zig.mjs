// terminal-engine-vt-sys checks exactly this compiler. Extract the matching
// standalone Zig executable from its wheel, without depending on Python on
// the Windows runner or using an x64 emulator on Windows ARM.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const hashes = {
  "linux-x64": "ea6cc5d87b033cf0aedfbc8f9549a908cae6c50ac31f1698188fa48a74524b54",
  "linux-arm64": "b7c5f02fccd40f89b999ee16a1f5ddced56e6182370f8affe494bcf8a28cf07e",
  "win32-x64": "69c3dfc3aff6a297ec4017aa904782c0e450eb988982d7f675d83edce27526fb",
  "win32-arm64": "27a8da5f8eaa0e76ebbc7c2594130ed4646c1101ada2ce0aa86fe580c74154b9",
};
const expected = hashes[`${process.platform}-${process.arch}`];
if (!expected) throw new Error("No pinned Zig available for this runner");
const dest = join(process.env.RUNNER_TEMP, "zig");
mkdirSync(dest, { recursive: true });
const response = await fetch("https://pypi.org/pypi/ziglang/0.17.1/json");
if (!response.ok) throw new Error(`Package list HTTP ${response.status}`);
const file = (await response.json()).urls.find((item) => item.digests.sha256 === expected);
if (!file || new URL(file.url).origin !== "https://files.pythonhosted.org")
  throw new Error("Unexpected Zig package");
const download = await fetch(file.url);
if (!download.ok) throw new Error(`Downloading Zig failed. HTTP ${download.status}`);
const bytes = Buffer.from(await download.arrayBuffer());
if (createHash("sha256").update(bytes).digest("hex") !== expected)
  throw new Error("Zig checksum mismatch");
const archive = join(dest, "zig.zip");
writeFileSync(archive, bytes);
const win = process.platform === "win32";
if (win)
  execFileSync(join(process.env.SystemRoot, "System32", "tar.exe"), ["-xf", archive, "-C", dest]);
else execFileSync("unzip", ["-q", archive, "-d", dest]);
const zig = join(dest, "ziglang", win ? "zig.exe" : "zig");
if (execFileSync(zig, ["version"], { encoding: "utf8" }).trim() !== "0.17.1")
  throw new Error("Wrong Zig version");
appendFileSync(process.env.GITHUB_ENV, `ZIG=${zig}\n`);
