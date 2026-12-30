#!/usr/bin/env node
// The website rewrites the bare 'url' and 'path' fields into versioned,
// same-origin downloads. Electron 2.x clients need both keys.
import { inflateRawSync } from "node:zlib";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { version } from "./prepare.mjs";

export function feeds(v) {
  return {
    "latest-mac.yml": ["arm64", "x64"].flatMap((cpu) =>
      ["zip", "dmg"].map((ext) => `Infrawrench-${cpu}.${ext}`),
    ),
    "latest.yml": ["x64", "arm64"].map((cpu) => `Infrawrench-setup-windows-${cpu}.exe`),
    "latest-linux.yml": ["Infrawrench-x86_64.AppImage", `Infrawrench_${v}_amd64.deb`],
    "latest-linux-arm64.yml": ["Infrawrench-arm64.AppImage", `Infrawrench_${v}_arm64.deb`],
  };
}

export const cliFiles = (v) => [
  ...["darwin", "linux", "windows"].flatMap((os) =>
    ["arm64", "x64"].map(
      (cpu) => `infrawrench-cli-${os}-${cpu}.${os === "windows" ? "zip" : "tar.gz"}`,
    ),
  ),
  ...["amd64", "arm64"].map((cpu) => `infrawrench-cli_${v}_${cpu}.deb`),
];

export async function hash(file, algorithm, encoding) {
  const h = createHash(algorithm);
  const { size } = await stat(file);
  if (!size) throw new Error(`Empty asset ${file}`);
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest(encoding);
}

export function metadata(v, files, date) {
  const lines = [`version: ${v}`, "files:"];
  for (const f of files) {
    lines.push(`  - url: ${f.name}`, `    sha512: ${f.sha512}`, `    size: ${f.size}`);
    if (f.blockMapSize) lines.push(`    blockMapSize: ${f.blockMapSize}`);
  }
  lines.push(`path: ${files[0].name}`, `sha512: ${files[0].sha512}`, `releaseDate: '${date}'`, "");
  return lines.join("\n");
}

export async function writeMetadata(folder, v = version, date = new Date().toISOString()) {
  const generated = new Map();
  if (!(await stat(join(folder, `Infrawrench_${v}_amd64.snap`))).size)
    throw new Error("Missing snap");
  for (const [feed, names] of Object.entries(feeds(v))) {
    const files = [];
    for (const name of names) {
      const file = join(folder, name);
      const { size } = await stat(file);
      const sha512 = await hash(file, "sha512", "base64");
      let blockMapSize;
      if (name.endsWith(".AppImage")) {
        const fh = await open(file);
        try {
          const bytes = Buffer.alloc(4);
          if (size < 5 || (await fh.read(bytes, 0, 4, size - 4)).bytesRead !== 4)
            throw new Error(`Truncated AppImage ${name}`);
          const len = bytes.readUInt32BE(0);
          if (!len || len >= Math.min(size - 4, 32 * 1024 * 1024))
            throw new Error(`Invalid block map length in ${name}`);
          const compressed = Buffer.alloc(len);
          if ((await fh.read(compressed, 0, len, size - len - 4)).bytesRead !== len)
            throw new Error(`Missing block map in ${name}`);
          const map = JSON.parse(inflateRawSync(compressed, { maxOutputLength: 64 * 1024 * 1024 }));
          if (!Array.isArray(map.files) || map.files.length === 0)
            throw new Error(`Empty block map in ${name}`);
          blockMapSize = len;
        } finally {
          await fh.close();
        }
      }
      files.push({ name, size, sha512, blockMapSize });
    }
    generated.set(feed, metadata(v, files, date));
  }
  const sums = [];
  for (const name of cliFiles(v))
    sums.push(`${await hash(join(folder, name), "sha256", "hex")}  ${name}\n`);
  generated.set("infrawrench-cli-SHA256SUMS", sums.join(""));
  for (const [name, data] of generated) await writeFile(join(folder, name), data);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error("Pass the folder with all six builds");
  await writeMetadata(resolve(process.argv[2]));
}
