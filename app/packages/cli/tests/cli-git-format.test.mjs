import { describe, expect, it } from "vitest";
import * as yaml from "yaml";
import { parseTree } from "jsonc-parser";
import { cleanSecretFile, importSecretKey } from "../../client-core/src/git-secret-files.ts";
import { services } from "@cli/common.ts";
import { blobMode, cleanLocally } from "@cli/secrets/format.ts";
import { unwrap, plain } from "./bindings.mjs";

// The independently shipped Ombud reader has to interpret exactly the same
// pointers and YAML/JSON skeletons as the CLI.
const host = services({ yaml, parseTree });
const raw = Buffer.alloc(32, 3);
const key = services(raw);
const keyForForge = importSecretKey(raw);
describe("forge compatibility", () => {
  it.each([
    ["config.key", Buffer.from([0, 0, 255, 123, 0, 10])],
    ["config.json", '{"a/~b": [-1.3e-9,0,"🦊\\tü",null,true,false,{"c":0}],"d": []}\n'],
    ["config.json", '{"a":1,"a":2}'],
    [
      "config.yml",
      '# comment\r\n🐙:\r\n  - api: "example\\nvalue"\r\n    key: |-\r\n      a\r\n      b\r\n',
    ],
    ["config.yaml", "a:\n  b: true\nfoo: { x: 'abc', two: [1, 2] }\n# end\n"],
    ["config.yaml", "a: &x 2\nb: *x\n"],
    ["config.yaml", "a: 1\n---\na: 2"],
    ["config.yaml", "a: [1,\n 2]\n"],
    ["config.yml", "---\n!!map {abc: 1}"],
    ["config.yaml", "#empty\n"],
    ["config.yaml", "a: {b: 2}\n", true],
    ["config.json", '{/*comment*/"name":123}'],
    ["config.json", Buffer.from([255, 34, 1, 255])],
    ["config.json", "[".repeat(260) + "12" + "]".repeat(260)],
    ["config.json", "[" + "1,".repeat(10000) + "1]"],
  ])("matches the forge for %s (case %#)", async (path, contents, whole = false) => {
    const bytes = Buffer.from(contents);
    const expected = await cleanSecretFile(await keyForForge, path, bytes, { whole });
    const actual = plain(unwrap(cleanLocally(host, key, path, services(bytes), whole)));
    const blob = Buffer.from(actual.blob, "base64");
    expect(blob).toEqual(Buffer.from(expected.blob));
    expect(blobMode(host, path, services(blob))).toBe(expected.mode);
    expect(actual.objects).toEqual(
      expected.objects.map((o) => ({ ...o, content: Buffer.from(o.content).toString("base64") })),
    );
  });
  it("refuses oversized files", () => {
    expect(cleanLocally(host, key, "file.dat", services(Buffer.alloc(1048577)), false).ok).toBe(
      false,
    );
  });
});
