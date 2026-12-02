import { describe, expect, it } from "vitest";

import {
  appendZipFile,
  crc32,
  gunzip,
  gzip,
  readTar,
  readZipEntries,
  readZipEntry,
  sha256Hex,
  writeTar,
} from "../deploy-archive.js";

const text = (s: string) => new TextEncoder().encode(s);
const read = (b: Uint8Array) => new TextDecoder().decode(b);

/** A zip with no entries: only the end-of-central-directory record. */
const EMPTY_ZIP = new Uint8Array([0x50, 0x4b, 0x05, 0x06, ...new Array<number>(18).fill(0)]);

describe("tar", () => {
  it("reads back what it writes, skipping directories", () => {
    const tar = writeTar([
      { name: "opt/", mode: 0o755 },
      { name: "opt/extensions/lambda-adapter", mode: 0o755, data: text("binary") },
      { name: "./index.json", mode: 0o644, data: text("{}") },
    ]);
    expect(tar.length % 512).toBe(0);
    const files = readTar(tar);
    expect([...files.keys()]).toEqual(["opt/extensions/lambda-adapter", "index.json"]);
    expect(read(files.get("opt/extensions/lambda-adapter")!)).toBe("binary");
  });

  it("is the same bytes for the same input, so a layer's digest is stable", async () => {
    const make = () => writeTar([{ name: "a", mode: 0o644, data: text("x") }]);
    expect(await sha256Hex(make())).toBe(await sha256Hex(make()));
  });

  it("gzips and gunzips", async () => {
    expect(read(await gunzip(await gzip(text("hello"))))).toBe("hello");
  });
});

describe("zip", () => {
  it("computes the standard CRC-32", () => {
    expect(crc32(text("123456789"))).toBe(0xcbf43926);
  });

  it("appends a stored, executable file and reads it back", async () => {
    const once = appendZipFile(EMPTY_ZIP, "run.sh", text("#!/bin/sh\n"), 0o755);
    const twice = appendZipFile(once, "iw-run.sh", text("exec node server.js\n"), 0o755);
    const entries = readZipEntries(twice);
    expect(entries.map((e) => e.name)).toEqual(["run.sh", "iw-run.sh"]);
    expect(read(await readZipEntry(twice, entries[0]!))).toBe("#!/bin/sh\n");
    expect(read(await readZipEntry(twice, entries[1]!))).toBe("exec node server.js\n");
    expect(() => appendZipFile(twice, "run.sh", text(""), 0o755)).toThrow("already has run.sh");
  });

  it("refuses something that is not a zip", () => {
    expect(() => readZipEntries(text("not a zip at all, honestly, it is not"))).toThrow(
      "not a zip archive",
    );
  });
});
