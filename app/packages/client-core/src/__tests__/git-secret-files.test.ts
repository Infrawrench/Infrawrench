import { parse } from "yaml";
import { describe, expect, it } from "vitest";

import {
  cleanSecretFile,
  formatSecretPointer,
  formatSecretToken,
  importSecretKey,
  inspectSecretBlob,
  parseSecretPointer,
  scanStructuredSecret,
  secretAttributesLine,
  secretFileId,
  secretValueId,
  smudgeSecretFile,
  SECRET_FILE_LIMITS,
  type SecretObject,
} from "../git-secret-files";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const bytes = (text: string): Uint8Array => encoder.encode(text);
const text = (value: Uint8Array): string => decoder.decode(value);

const KEY_BYTES = new Uint8Array(32).map((_, i) => i * 7 + 1);
const OTHER_KEY_BYTES = new Uint8Array(32).map((_, i) => 255 - i);
const CANARY = "c4nary-Zq9xW";

async function roundTrip(path: string, input: string, options: { whole?: boolean } = {}) {
  const key = await importSecretKey(KEY_BYTES);
  const cleaned = await cleanSecretFile(key, path, bytes(input), options);
  const store = new Map<string, Uint8Array>(cleaned.objects.map((o) => [o.id, o.content]));
  const smudged = smudgeSecretFile(path, cleaned.blob, (id) => store.get(id));
  return { cleaned, smudged, store };
}

// A small seeded generator, so the property tests are the same every run.
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const PIECES = [
  "a",
  "Z",
  "0",
  " ",
  "é",
  "日本",
  "🔑",
  "\\",
  '"',
  "'",
  ":",
  "#",
  "-",
  "~",
  "/",
  CANARY,
];

function randomString(rand: () => number, max = 6): string {
  let out = "";
  const n = Math.floor(rand() * max);
  for (let i = 0; i < n; i++) out += PIECES[Math.floor(rand() * PIECES.length)];
  return out;
}

function randomValue(rand: () => number, depth: number): unknown {
  const pick = rand();
  if (depth > 3 || pick < 0.45) {
    const kind = Math.floor(rand() * 5);
    if (kind === 0) return Math.floor(rand() * 100000) - 500;
    if (kind === 1) return rand() < 0.5;
    if (kind === 2) return null;
    if (kind === 3) return rand() * 1000;
    return `${CANARY}${randomString(rand)}`;
  }
  if (pick < 0.7)
    return Array.from({ length: Math.floor(rand() * 4) }, () => randomValue(rand, depth + 1));
  const object: Record<string, unknown> = {};
  const n = Math.floor(rand() * 4);
  for (let i = 0; i < n; i++)
    object[`k${i}${randomString(rand, 3).replace(/[^a-z0-9]/gi, "")}`] = randomValue(
      rand,
      depth + 1,
    );
  return object;
}

/** YAML written by hand in block style, with comments, quoting styles and block scalars. */
function randomYaml(rand: () => number, value: unknown, indent: string): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return " []\n";
    return `\n${value.map((item) => `${indent}-${randomYaml(rand, item, `${indent}  `)}`).join("")}`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.length === 0) return " {}\n";
    return `\n${entries
      .map(
        ([k, v]) =>
          `${indent}${k}:${randomYaml(rand, v, `${indent}  `)}${rand() < 0.2 ? `${indent}# note ${k}\n` : ""}`,
      )
      .join("")}`;
  }
  if (typeof value === "string") {
    const style = Math.floor(rand() * 4);
    if (style === 0) return ` ${JSON.stringify(value)}\n`;
    if (style === 1) return ` '${value.replace(/'/g, "''")}'\n`;
    if (style === 2)
      return ` |\n${indent}${value.replace(/\n/g, " ") || "x"}\n${indent}${CANARY}\n`;
    return ` >-\n${indent}${value.replace(/\n/g, " ") || "y"}\n`;
  }
  return ` ${String(value)}${rand() < 0.3 ? " # trailing" : ""}\n`;
}

const FIXED_YAML = [
  "",
  "# only a comment\n",
  "key: value\n",
  "database:\n  host: db.internal # comment stays\n  port: 5432\n  password: 'p@ss''word'\n",
  "note: |\n  line one\n  line two\n\n  after a blank\nnext: 1\n",
  "keep: |+\n  kept\n\n\nfolded: >-\n  a\n  b\nstrip: |-\n  s\n",
  'multi: plain\n  continued\n  lines\nother: "double\n  quoted"\n',
  'list:\n  - a\n  - \'b\'\n  - "c"\n  - [1, two, "3"]\n  - {x: 1, y: "z"}\n',
  "nested:\n  - name: one\n    vals:\n      - - deep\n        - deeper\n",
  'crlf:\r\n  a: 1\r\n  b: |\r\n    text\r\n    more\r\n  c: "x"\r\n',
  'unicode: "日本語 🔑"\nemoji: 🔑🔑\n\'quoted key\': v\n"k/with~chars": w\n',
  "empty:\nnull_value: ~\nexplicit: null\ntruthy: true\n",
  "---\ndoc: 1\n...\n",
  "scalar at root\n",
  "? explicit\n: value\n",
  "a:\n  - b: |\n      block in seq\n    c: d\n",
];

const FIXED_JSON = [
  "{}",
  "[]",
  '{"a": 1}',
  '{\n  "database": {\n    "host": "db.internal",\n    "port": 5432,\n    "ssl": true,\n    "ca": null\n  }\n}\n',
  '[1, -2.5e+10, "three", [true, false], {"k": "v"}]',
  '{"unicode": "\\u65e5\\u672c \\ud83d\\udd11 日本", "esc": "a\\"b\\\\c\\n"}',
  '\r\n{\r\n  "crlf": "yes",\r\n  "n": 0\r\n}\r\n',
  '"just a string"',
  "42",
  '{"a/b": {"~c": 1}}',
  '\ufeff{"bom": "kept"}',
];

describe("git secret files: pointers", () => {
  it("is exactly two lines and nothing else", async () => {
    const key = await importSecretKey(KEY_BYTES);
    const id = await secretFileId(key, bytes("hello"));
    const pointer = formatSecretPointer(id);
    expect(pointer).toBe(`infrawrench-secret 1\nid ${id}\n`);
    expect(parseSecretPointer(pointer)).toBe(id);
    expect(parseSecretPointer(bytes(pointer))).toBe(id);
    for (const near of [
      `${pointer} `,
      `${pointer}\n`,
      pointer.slice(0, -1),
      pointer.replace("\n", "\r\n"),
      pointer.toUpperCase(),
      ` ${pointer}`,
      pointer.replace(id, id.slice(1)),
      pointer.replace(id, `${id.slice(0, 63)}g`),
    ]) {
      expect(parseSecretPointer(near)).toBeNull();
      expect(parseSecretPointer(bytes(near))).toBeNull();
    }
  });

  it("names a file by an HMAC under the repository's key", async () => {
    const key = await importSecretKey(KEY_BYTES);
    const other = await importSecretKey(OTHER_KEY_BYTES);
    const a = await secretFileId(key, bytes("x"));
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await secretFileId(key, bytes("x"))).toBe(a);
    expect(await secretFileId(other, bytes("x"))).not.toBe(a);
    expect(await secretValueId(key, "", "x")).not.toBe(a);
    // The pointer is part of a value's id: the same value under two keys differs.
    expect(await secretValueId(key, "/a", '"v"')).not.toBe(await secretValueId(key, "/b", '"v"'));
    const sha = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new Uint8Array(bytes("file\0x"))),
    );
    expect(a).not.toBe([...sha].map((b) => b.toString(16).padStart(2, "0")).join(""));
  });

  it("writes the attributes line", () => {
    expect(secretAttributesLine("config/*.yaml")).toBe(
      "config/*.yaml filter=iwsecret diff=iwsecret merge=iwsecret",
    );
  });
});

describe("git secret files: structured mode", () => {
  it.each(FIXED_YAML.map((input) => [input]))("round-trips YAML %j", async (input) => {
    const { cleaned, smudged } = await roundTrip("config/app.yaml", input);
    expect(text(smudged.content)).toBe(input);
    expect(smudged.missing).toEqual([]);
    if (input.length > 0) expect(cleaned.mode).toBe("structured");
    expect(inspectSecretBlob("config/app.yaml", cleaned.blob)?.mode).toBe(
      input.length > 0 ? "structured" : "structured",
    );
  });

  it.each(FIXED_JSON.map((input) => [input]))("round-trips JSON %j", async (input) => {
    const { cleaned, smudged } = await roundTrip("secrets.json", input);
    expect(cleaned.mode).toBe("structured");
    expect(text(smudged.content)).toBe(input);
    expect(JSON.parse(text(cleaned.blob).replace(/^\ufeff/, ""))).toBeDefined();
  });

  it("keeps keys, comments and layout and replaces every value", async () => {
    const input = "database:\n  host: db.internal # comment stays\n  port: 5432\n";
    const { cleaned } = await roundTrip("a.yml", input);
    const skeleton = text(cleaned.blob);
    expect(skeleton).toMatch(
      /^database:\n {2}host: "iwsecret:1:[0-9a-f]{64}" # comment stays\n {2}port: "iwsecret:1:[0-9a-f]{64}"\n$/,
    );
    expect(parse(skeleton)).toEqual({
      database: {
        host: expect.stringMatching(/^iwsecret:1:/),
        port: expect.stringMatching(/^iwsecret:1:/),
      },
    });
    // Numbers come back as numbers.
    const { smudged } = await roundTrip("a.yml", input);
    expect(parse(text(smudged.content)).database.port).toBe(5432);
  });

  it("gives two keys with one value two tokens", async () => {
    const { cleaned } = await roundTrip("a.json", '{"a": "same", "b": "same"}');
    const ids = inspectSecretBlob("a.json", cleaned.blob)?.ids ?? [];
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("is deterministic under one key", async () => {
    for (const input of [...FIXED_YAML, ...FIXED_JSON]) {
      const path =
        input.trimStart().startsWith("{") || input.startsWith("\ufeff") ? "x.json" : "x.yaml";
      const a = await roundTrip(path, input);
      const b = await roundTrip(path, input);
      expect(text(a.cleaned.blob)).toBe(text(b.cleaned.blob));
      expect(a.cleaned.objects.map((o) => o.id)).toEqual(b.cleaned.objects.map((o) => o.id));
    }
  });

  it("passes a skeleton through unchanged, and keeps tokens when a key is added", async () => {
    const key = await importSecretKey(KEY_BYTES);
    const first = await cleanSecretFile(key, "c.yaml", bytes("a: secret-one\n"));
    const again = await cleanSecretFile(key, "c.yaml", first.blob);
    expect(text(again.blob)).toBe(text(first.blob));
    expect(again.objects).toEqual([]);
    // Someone who cannot read the file adds a key to the skeleton they have.
    const edited = `${text(first.blob)}b: added-by-writer\n`;
    const second = await cleanSecretFile(key, "c.yaml", bytes(edited));
    expect(second.objects.map((o) => text(o.content))).toEqual(["added-by-writer"]);
    const store = new Map<string, Uint8Array>(
      [...first.objects, ...second.objects].map((o: SecretObject) => [o.id, o.content]),
    );
    expect(text(smudgeSecretFile("c.yaml", second.blob, (id) => store.get(id)).content)).toBe(
      "a: secret-one\nb: added-by-writer\n",
    );
  });

  it("leaves no value of the input in a skeleton", async () => {
    const rand = prng(1234);
    for (let i = 0; i < 300; i++) {
      const value = { root: randomValue(rand, 0), canary: CANARY };
      for (const [path, input] of [
        ["gen.json", JSON.stringify(value, null, rand() < 0.5 ? 2 : undefined)],
        ["gen.yaml", randomYaml(rand, value, "").replace(/^\n/, "")],
      ] as const) {
        const crlf = rand() < 0.25 ? input.replace(/\n/g, "\r\n") : input;
        const { cleaned, smudged } = await roundTrip(path, crlf);
        const skeleton = text(cleaned.blob);
        expect(text(smudged.content)).toBe(crlf);
        if (cleaned.mode === "structured") {
          expect(skeleton).not.toContain(CANARY);
          expect(skeleton).not.toContain("🔑");
          expect(skeleton).not.toContain("日本");
        } else {
          expect(parseSecretPointer(cleaned.blob)).not.toBeNull();
        }
      }
    }
  });

  it("keeps the parsed structure, with every value a token", async () => {
    const rand = prng(99);
    for (let i = 0; i < 200; i++) {
      const value = { root: randomValue(rand, 0) };
      const input = randomYaml(rand, value, "").replace(/^\n/, "");
      const { cleaned } = await roundTrip("s.yaml", input);
      expect(cleaned.mode).toBe("structured");
      const original = parse(input);
      const skeleton = parse(text(cleaned.blob));
      const shape = (v: unknown): unknown =>
        Array.isArray(v)
          ? v.map(shape)
          : v !== null && typeof v === "object"
            ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x)]))
            : "value";
      expect(shape(skeleton)).toEqual(shape(original));
    }
  });
});

describe("git secret files: whole-file mode and its fallbacks", () => {
  const FALLBACKS: [string, string][] = [
    ["anchor and alias", "a: &x 1\nb: *x\n"],
    ["tag", "a: !!str 1\n"],
    ["custom tag", "a: !secret v\n"],
    ["several documents", "a: 1\n---\nb: 2\n"],
    ["merge key", "base: {a: 1}\nchild:\n  <<: {b: 2}\n"],
    ["flow collection over lines", "a: [1,\n  2]\n"],
    ["flow map over lines", "a: {x: 1,\n  y: 2}\n"],
    ["parse error", "a: [unclosed\n"],
    ["duplicate keys", "a: 1\na: 2\n"],
    ["directive", "%YAML 1.2\n---\na: 1\n"],
    ["complex key", "? [a, b]\n: v\n"],
    ["tab indentation error", "a:\n\tb: 1\n"],
  ];

  it.each(FALLBACKS)("stores YAML whole: %s", async (_name, input) => {
    const { cleaned, smudged } = await roundTrip("f.yaml", input);
    expect(cleaned.mode).toBe("file");
    expect(parseSecretPointer(cleaned.blob)).not.toBeNull();
    expect(text(smudged.content)).toBe(input);
  });

  it.each([
    ["trailing comma", '{"a": 1,}'],
    ["comment", '{"a": 1 // c\n}'],
    ["single quotes", "{'a': 1}"],
    ["leading zero", '{"a": 01}'],
    ["two values", "1 2"],
    ["control character", '{"a": "x\ty"}'],
    ["empty", ""],
    ["NaN", '{"a": NaN}'],
    ["bad escape", '{"a": "\\x41"}'],
    ["too deep", `${"[".repeat(300)}${"]".repeat(300)}`],
  ])("stores JSON whole: %s", async (_name, input) => {
    const { cleaned, smudged } = await roundTrip("f.json", input);
    expect(cleaned.mode).toBe("file");
    expect(text(smudged.content)).toBe(input);
  });

  it("stores whole when asked, whatever the type, and anything that is not YAML or JSON", async () => {
    expect((await roundTrip("a.yaml", "a: 1\n", { whole: true })).cleaned.mode).toBe("file");
    expect((await roundTrip("a.env", "A=1\n")).cleaned.mode).toBe("file");
    expect((await roundTrip("key.pem", "")).cleaned.mode).toBe("file");
  });

  it("stores invalid UTF-8 whole", async () => {
    const key = await importSecretKey(KEY_BYTES);
    const content = new Uint8Array([0x61, 0x3a, 0x20, 0xff, 0xfe, 0x0a]);
    const cleaned = await cleanSecretFile(key, "bin.yaml", content);
    expect(cleaned.mode).toBe("file");
    const store = new Map(cleaned.objects.map((o) => [o.id, o.content]));
    expect(smudgeSecretFile("bin.yaml", cleaned.blob, (id) => store.get(id)).content).toEqual(
      content,
    );
  });

  it("stores a file with too many values whole and refuses one too large", async () => {
    const many = `{${Array.from({ length: SECRET_FILE_LIMITS.maxValues + 1 }, (_, i) => `"k${i}":${i}`).join(",")}}`;
    expect((await roundTrip("many.json", many)).cleaned.mode).toBe("file");
    const key = await importSecretKey(KEY_BYTES);
    await expect(
      cleanSecretFile(key, "big.bin", new Uint8Array(SECRET_FILE_LIMITS.maxFileBytes + 1)),
    ).rejects.toMatchObject({ code: "too_large" });
  });

  it("passes a pointer through and smudges it only with its contents", async () => {
    const key = await importSecretKey(KEY_BYTES);
    const cleaned = await cleanSecretFile(key, "id_rsa", bytes(`-----BEGIN KEY-----\n${CANARY}\n`));
    expect(text(cleaned.blob)).not.toContain(CANARY);
    expect((await cleanSecretFile(key, "id_rsa", cleaned.blob)).objects).toEqual([]);
    const missing = smudgeSecretFile("id_rsa", cleaned.blob, () => undefined);
    expect(missing.content).toBe(cleaned.blob);
    expect(missing.missing).toHaveLength(1);
  });
});

describe("git secret files: what the forge reads from a blob", () => {
  it("tells pointers, skeletons and plaintext apart by content", async () => {
    const key = await importSecretKey(KEY_BYTES);
    const skeleton = await cleanSecretFile(key, "a.yaml", bytes("a: 1\nb: two\n"));
    expect(inspectSecretBlob("a.yaml", skeleton.blob)).toEqual({
      mode: "structured",
      ids: skeleton.objects.map((o) => o.id),
    });
    const pointer = await cleanSecretFile(key, "a.txt", bytes("x"));
    expect(inspectSecretBlob("a.txt", pointer.blob)).toEqual({
      mode: "file",
      ids: [pointer.objects[0]!.id],
    });
    // A pointer is recognised at any path; a skeleton only at a structured one.
    expect(inspectSecretBlob("a.yaml", pointer.blob)?.mode).toBe("file");
    expect(inspectSecretBlob("a.txt", skeleton.blob)).toBeNull();
    // Plaintext, and a skeleton with one value left visible, are not secret blobs.
    expect(inspectSecretBlob("a.yaml", bytes("a: 1\n"))).toBeNull();
    expect(inspectSecretBlob("a.yaml", bytes(`${text(skeleton.blob)}c: visible\n`))).toBeNull();
    expect(
      inspectSecretBlob("a.json", bytes(`{"a": ${formatSecretToken("0".repeat(64))}}`)),
    ).toEqual({
      mode: "structured",
      ids: ["0".repeat(64)],
    });
    // A skeleton that would fall back (an anchor) is not one either.
    expect(
      inspectSecretBlob("a.yaml", bytes(`a: &x ${formatSecretToken("0".repeat(64))}\n`)),
    ).toBeNull();
  });

  it("gives spans in source order", () => {
    const spans = scanStructuredSecret("json", '{"a": [1, "b"], "c": {"d/e": null}}');
    expect(spans?.map((s) => [s.pointer, s.raw])).toEqual([
      ["/a/0", "1"],
      ["/a/1", '"b"'],
      ["/c/d~1e", "null"],
    ]);
  });
});
