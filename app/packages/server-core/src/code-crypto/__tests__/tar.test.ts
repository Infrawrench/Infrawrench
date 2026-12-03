import { describe, expect, it } from "vitest";
import { TarFormatError, readTarFiles, stripArchiveRoot } from "../tar";

const encoder = new TextEncoder();

function header(name: string, size: number, type: string, prefix = ""): Uint8Array {
  const block = new Uint8Array(512);
  block.set(encoder.encode(name).subarray(0, 100), 0);
  block.set(encoder.encode(size.toString(8).padStart(11, "0")), 124);
  block[156] = type.charCodeAt(0);
  block.set(encoder.encode("ustar"), 257);
  block.set(encoder.encode(prefix).subarray(0, 155), 345);
  return block;
}

function padded(data: Uint8Array): Uint8Array {
  const out = new Uint8Array(Math.ceil(data.length / 512) * 512);
  out.set(data);
  return out;
}

function entry(name: string, content: string, type = "0", prefix = ""): Uint8Array[] {
  const data = encoder.encode(content);
  return [header(name, data.length, type, prefix), padded(data)];
}

function pax(path: string): Uint8Array[] {
  const body = ` path=${path}\n`;
  let length = body.length + 1;
  while (`${length}${body}`.length !== length) length = `${length}${body}`.length;
  return entry("PaxHeader", `${length}${body}`, "x");
}

/** The blocks as one stream, cut into chunks that ignore block boundaries. */
async function* chunks(blocks: Uint8Array[], size = 300): AsyncGenerator<Uint8Array> {
  const all = new Uint8Array(blocks.reduce((n, b) => n + b.length, 0) + 1024);
  let at = 0;
  for (const b of blocks) {
    all.set(b, at);
    at += b.length;
  }
  for (let i = 0; i < all.length; i += size) yield all.subarray(i, i + size);
}

async function read(blocks: Uint8Array[], want: (p: string, s: number) => boolean = () => true) {
  const out: { path: string; text: string }[] = [];
  for await (const file of readTarFiles(chunks(blocks), want)) {
    out.push({ path: file.path, text: new TextDecoder().decode(file.bytes) });
  }
  return out;
}

describe("readTarFiles", () => {
  it("reads regular files and skips directories, links and the global header", async () => {
    const files = await read([
      ...entry("pax_global_header", "52 comment=0123456789012345678901234567890123456789\n", "g"),
      header("repo-abc/", 0, "5"),
      ...entry("repo-abc/a.txt", "alpha"),
      header("repo-abc/link", 0, "2"),
      ...entry("b.txt", "x".repeat(700), "0", "repo-abc/src"),
    ]);
    expect(files.map((f) => f.path)).toEqual(["repo-abc/a.txt", "repo-abc/src/b.txt"]);
    expect(files[0]!.text).toBe("alpha");
    expect(files[1]!.text).toHaveLength(700);
  });

  it("takes a long path from a pax header or a GNU long name", async () => {
    const long = `repo-abc/${"d/".repeat(80)}file.ts`;
    const files = await read([
      ...pax(long),
      ...entry("truncated", "one"),
      ...entry("././@LongLink", `${long}2\0`, "L"),
      ...entry("truncated", "two"),
      ...entry("repo-abc/plain", "three"),
    ]);
    expect(files.map((f) => f.path)).toEqual([long, `${long}2`, "repo-abc/plain"]);
    expect(files.map((f) => f.text)).toEqual(["one", "two", "three"]);
  });

  it("does not buffer a file the caller refuses", async () => {
    const files = await read(
      [...entry("r/big.bin", "y".repeat(5000)), ...entry("r/small.txt", "ok")],
      (_path, size) => size < 1000,
    );
    expect(files).toEqual([{ path: "r/small.txt", text: "ok" }]);
  });

  it("refuses a size it cannot read and an archive cut short", async () => {
    const bad = header("r/a", 0, "0");
    bad.set(encoder.encode("zzzzzzzzzzz"), 124);
    await expect(read([bad])).rejects.toBeInstanceOf(TarFormatError);

    const cut = async function* () {
      yield header("r/a", 2000, "0");
      yield new Uint8Array(100);
    };
    const run = async () => {
      for await (const _ of readTarFiles(cut(), () => true)) void _;
    };
    await expect(run()).rejects.toBeInstanceOf(TarFormatError);
  });

  it("strips the archive's top-level directory", () => {
    expect(stripArchiveRoot("owner-repo-abc/src/a.ts")).toBe("src/a.ts");
    expect(stripArchiveRoot("pax_global_header")).toBe("");
  });
});
