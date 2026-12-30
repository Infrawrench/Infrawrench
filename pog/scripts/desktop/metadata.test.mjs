import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";
import { version } from "./prepare.mjs";
import { cliFiles, feeds, writeMetadata } from "./metadata.mjs";

const date = "2026-12-01T12:00:00.000Z";
const mapped = deflateRawSync(
  JSON.stringify({ version: "2", files: [{ name: "file", sizes: [1], checksums: ["example"] }] }),
);
const size = Buffer.alloc(4);
size.writeUInt32BE(mapped.length);

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "desktop update "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const name of [
    ...Object.values(feeds(version)).flat(),
    ...cliFiles(version),
    `Infrawrench_${version}_amd64.snap`,
  ]) {
    const contents = name.endsWith(".AppImage")
      ? Buffer.concat([Buffer.from(name), mapped, size])
      : name;
    await writeFile(join(dir, name), contents);
  }
  return dir;
}

test("v2 filenames, checksums and legacy fields cover all platform pairs", async (t) => {
  const dir = await fixture(t);
  await writeMetadata(dir, version, date);
  assert.equal((await readdir(dir)).length, 24);
  for (const [feed, names] of Object.entries(feeds(version))) {
    const text = await readFile(join(dir, feed), "utf8");
    const lines = [`version: ${version}`, "files:"];
    for (const name of names) {
      const contents = await readFile(join(dir, name));
      const digest = createHash("sha512").update(contents).digest("base64");
      lines.push(`  - url: ${name}`, `    sha512: ${digest}`, `    size: ${contents.length}`);
      if (name.endsWith(".AppImage")) lines.push(`    blockMapSize: ${mapped.length}`);
    }
    const digest = createHash("sha512")
      .update(await readFile(join(dir, names[0])))
      .digest("base64");
    lines.push(`path: ${names[0]}`, `sha512: ${digest}`, `releaseDate: '${date}'`, "");
    assert.equal(text, lines.join("\n"));
  }
  const sums = await readFile(join(dir, "infrawrench-cli-SHA256SUMS"), "utf8");
  const expected = cliFiles(version).map(
    (name) => createHash("sha256").update(name).digest("hex") + "  " + name + "\n",
  );
  assert.equal(sums, expected.join(""));
});

test("no feeds are emitted for partial builds, empty payloads or corrupt AppImages", async (t) => {
  const dir = await fixture(t);
  const last = cliFiles(version).at(-1);
  const p = join(dir, last);
  await rm(p);
  await assert.rejects(writeMetadata(dir), { code: "ENOENT" });
  await writeFile(p, "");
  await assert.rejects(writeMetadata(dir), /Empty asset/);
  await writeFile(p, last);
  await writeFile(join(dir, "Infrawrench-x86_64.AppImage"), "truncated");
  await assert.rejects(writeMetadata(dir), /block map length/);
  assert.deepEqual(
    (await readdir(dir)).filter((name) => name.endsWith(".yml") || name.endsWith("SHA256SUMS")),
    [],
  );
});
