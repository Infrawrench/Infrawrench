import { describe, expect, it } from "vitest";
import {
  UPLOAD_ACCEPT,
  UPLOAD_LIMITS,
  UPLOAD_TYPES,
  UPLOAD_UNSUPPORTED,
  inspectUpload,
  parseUploadFilePath,
  uploadAltText,
  uploadFilePath,
  uploadLimit,
  uploadMarkdown,
  uploadPath,
  uploadTypeOfExtension,
} from "../index";

const bytes = (...parts: readonly (string | readonly number[])[]): Uint8Array => {
  const out: number[] = [];
  for (const part of parts) {
    if (typeof part === "string") for (const char of part) out.push(char.charCodeAt(0));
    else out.push(...part);
  }
  return new Uint8Array(out);
};

/** An `ftyp` box of `size` bytes with these brands, padded to `size`. */
const ftyp = (major: string, compatible: readonly string[] = []): Uint8Array => {
  const size = 16 + 4 * compatible.length;
  return bytes([0, 0, 0, size], "ftyp", major, [0, 0, 0, 0], ...compatible, [0, 0, 0, 8], "free");
};

describe("inspectUpload", () => {
  it.each([
    ["PNG", bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), "image/png"],
    ["JPEG", bytes([0xff, 0xd8, 0xff, 0xe0]), "image/jpeg"],
    ["GIF89a", bytes("GIF89a", [1, 0]), "image/gif"],
    ["GIF87a", bytes("GIF87a"), "image/gif"],
    ["WebP", bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 "), "image/webp"],
    ["AVIF", ftyp("avif", ["mif1", "miaf"]), "image/avif"],
    ["MP4", ftyp("isom", ["isom", "iso2", "avc1", "mp41"]), "video/mp4"],
    ["MP4 by a compatible brand", ftyp("XAVC", ["mp42"]), "video/mp4"],
    ["QuickTime", ftyp("qt  ", ["qt  "]), "video/quicktime"],
    [
      "WebM",
      bytes([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x84], "webm"),
      "video/webm",
    ],
  ])("reads %s from its bytes", (_name, head, type) => {
    const inspected = inspectUpload(head);
    expect(inspected).toEqual({
      ok: true,
      type,
      kind: UPLOAD_TYPES[type as keyof typeof UPLOAD_TYPES].kind,
    });
  });

  it.each([
    ["an empty file", bytes()],
    ["an SVG", bytes('<svg xmlns="http://www.w3.org/2000/svg">')],
    ["HTML", bytes("<!doctype html><script>alert(1)</script>")],
    ["a PDF", bytes("%PDF-1.7")],
    ["HEIC", ftyp("heic", ["mif1", "heic"])],
    ["Matroska that is not WebM", bytes([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x82, 0x88], "matroska")],
    ["a truncated PNG signature", bytes([0x89, 0x50, 0x4e, 0x47])],
    ["a RIFF that is not WebP", bytes("RIFF", [0, 0, 0, 0], "WAVEfmt ")],
  ])("refuses %s", (_name, head) => {
    expect(inspectUpload(head)).toEqual({ ok: false, problem: UPLOAD_UNSUPPORTED });
  });

  it("does not read brands past the ftyp box", () => {
    // The box holds only `XAVC`; the `isom` after it belongs to the next box.
    const head = bytes([0, 0, 0, 16], "ftyp", "XAVC", [0, 0, 0, 0], "isom");
    expect(inspectUpload(head).ok).toBe(false);
  });
});

describe("limits", () => {
  it("gives a video more room than an image", () => {
    expect(uploadLimit("image")).toBe(UPLOAD_LIMITS.imageBytes);
    expect(uploadLimit("video")).toBe(UPLOAD_LIMITS.videoBytes);
    expect(UPLOAD_LIMITS.videoBytes).toBeLessThan(100_000_000);
  });

  it("offers every type it accepts", () => {
    expect(UPLOAD_ACCEPT.split(",").sort()).toEqual(Object.keys(UPLOAD_TYPES).sort());
  });

  it("maps every extension back to its type", () => {
    for (const [type, { extension }] of Object.entries(UPLOAD_TYPES)) {
      expect(uploadTypeOfExtension(extension)).toBe(type);
    }
    expect(uploadTypeOfExtension("svg")).toBeNull();
  });
});

describe("paths", () => {
  const name = `${"ab".repeat(16)}.png`;
  const id = "3f2c1a9e-0000-4000-8000-000000000001";

  it("uploads to the repository's path", () => {
    expect(uploadPath("acme", "infra")).toBe("/acme/infra/uploads");
    expect(uploadPath("a b", "c/d")).toBe("/a%20b/c%2Fd/uploads");
  });

  it("round-trips a served file's path", () => {
    const path = uploadFilePath(id, name);
    expect(path).toBe(`/-/uploads/${id}/${name}`);
    expect(parseUploadFilePath(path)).toEqual({ repositoryId: id, name, extension: "png" });
    expect(parseUploadFilePath(uploadFilePath(id, `${"0".repeat(32)}.mov`))?.extension).toBe("mov");
  });

  it.each([
    `/-/uploads/${id}/${name}/more`,
    `/-/uploads/${id}/../${name}`,
    `/-/uploads/${id}%2F..%2Frepos/${name}`,
    `/-/uploads/${id}/${name.replace(".png", ".svg")}`,
    `/-/uploads/${id}/${name.replace(".png", ".html")}`,
    `/-/uploads/${id}/${name.toUpperCase()}`,
    `/-/uploads//${name}`,
    `/-/uploads/${id}/short.png`,
    `/-/avatar/${id}/${name}`,
  ])("refuses %s", (path) => {
    expect(parseUploadFilePath(path)).toBeNull();
  });
});

describe("uploadMarkdown", () => {
  it("uses the file's name as alt text", () => {
    expect(uploadMarkdown("/-/uploads/r/x.png", "image", "Login screen.png")).toBe(
      "![Login screen](/-/uploads/r/x.png)",
    );
  });

  it("says what the file is when the name gives nothing", () => {
    expect(uploadMarkdown("/p.png", "image", null)).toBe("![Image](/p.png)");
    expect(uploadMarkdown("/p.mp4", "video", "[]")).toBe("![Video](/p.mp4)");
  });

  it("keeps a name from ending the Markdown early", () => {
    expect(uploadAltText("a](javascript:alert(1)) ![b\n\nc.gif")).toBe(
      "a(javascript:alert(1)) b c",
    );
    expect(uploadAltText("x".repeat(500)).length).toBe(UPLOAD_LIMITS.altLength);
  });
});
