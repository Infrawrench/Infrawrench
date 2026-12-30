// Exercise the website's URL rewrite and v2.8.0's actual feed consumer.
// Install the old reader in a disposable directory, never in the native app.
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { rewriteUpdateFeed } from "../../../app/packages/website/src/lib/update-feed.ts";
import { version } from "./prepare.mjs";
import { hash } from "./metadata.mjs";

const [folder, tools] = process.argv.slice(2);
if (!folder || !tools) throw new Error("Pass the release directory and v2 reader directory");
const require = createRequire(resolve(tools, "package.json"));
assert.equal(require("electron-updater/package.json").version, "6.8.9");
const {
  findFile,
  parseUpdateInfo,
  resolveFiles,
} = require("electron-updater/out/providers/Provider");
const { MacUpdater } = require("electron-updater/out/MacUpdater");
const base = new URL("https://infrawrench.com/api/updates/");
const downloads = new URL(`../download/v${version}/`, base);
const feeds = new Map();
for (const name of ["latest-mac.yml", "latest.yml", "latest-linux.yml", "latest-linux-arm64.yml"]) {
  const raw = readFileSync(join(folder, name), "utf8");
  const rewritten = rewriteUpdateFeed(raw, `v${version}`);
  const parsed = parseUpdateInfo(rewritten, name, new URL(name, base));
  assert.equal(parsed.version, version);
  assert.equal(parsed.path, parsed.files[0].url);
  assert.equal(parsed.sha512, parsed.files[0].sha512);
  const files = resolveFiles(parsed, base);
  for (const { url, info } of files) {
    const file = url.pathname.split("/").at(-1);
    assert.equal(url.href, new URL(file, downloads).href);
    const path = join(folder, file);
    assert.equal(info.size, statSync(path).size);
    assert.equal(info.sha512, await hash(path, "sha512", "base64"));
    if (file.endsWith(".AppImage")) assert.ok(info.blockMapSize > 0);
  }
  feeds.set(name, files);
}

function expect(files, extension, name) {
  const result = findFile(files, extension);
  assert.equal(result.url.href, new URL(name, downloads).href);
  console.log(`${process.arch} selects ${name}`);
}

// findFile uses process.arch internally. Keep the override inside this test.
const original = Object.getOwnPropertyDescriptor(process, "arch");
try {
  for (const arch of ["x64", "arm64"]) {
    Object.defineProperty(process, "arch", { value: arch });
    const arm = arch === "arm64";
    const mac = MacUpdater.filterFilesForArch(feeds.get("latest-mac.yml"), arm);
    expect(mac, "zip", `Infrawrench-${arch}.zip`);
    expect(mac, "dmg", `Infrawrench-${arch}.dmg`);
    expect(feeds.get("latest.yml"), "exe", `Infrawrench-setup-windows-${arch}.exe`);
    const linux = feeds.get(arm ? "latest-linux-arm64.yml" : "latest-linux.yml");
    expect(linux, "AppImage", `Infrawrench-${arm ? "arm64" : "x86_64"}.AppImage`);
    expect(linux, "deb", `Infrawrench_${version}_${arm ? "arm64" : "amd64"}.deb`);
  }
  Object.defineProperty(process, "arch", { value: "x64" });
  expect(
    MacUpdater.filterFilesForArch(feeds.get("latest-mac.yml"), true),
    "zip",
    "Infrawrench-arm64.zip",
  );
} finally {
  Object.defineProperty(process, "arch", original);
}
