/** The `.gitattributes` matcher against the real `git check-attr`. */
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import {
  attributeDirsOf,
  attributesOf,
  parseAttributes,
  wildmatchRegExp,
} from "../src/tree/attributes";
import { cleanupTempDirs, describeGit, tempDir } from "./helpers";

afterAll(() => cleanupTempDirs());

const FILES: Record<string, string> = {
  ".gitattributes": [
    "# secrets",
    "*.yaml filter=iwsecret diff=iwsecret merge=iwsecret",
    "config/**/*.json filter=iwsecret",
    "/root-only.txt filter=iwsecret",
    "keys/ filter=iwsecret",
    "secrets/* filter=iwsecret",
    "!negated.yaml -filter",
    '"with space.env" filter=iwsecret',
    "[attr]secret filter=iwsecret diff=iwsecret",
    "*.pem secret",
    "public.yaml -filter",
    "*.bin binary",
    "**/deep/*.key filter=iwsecret iwsecret=whole",
    "[ab]?.cfg filter=iwsecret",
    "*.[ch] text",
    "logs/**/x.log filter=iwsecret",
    "",
  ].join("\n"),
  "sub/.gitattributes":
    "*.yaml -filter\nlocal.txt filter=iwsecret\n[attr]ignored filter=iwsecret\n*.ign ignored\n",
  "sub/inner/.gitattributes": "*.yaml filter=other\nback.yaml !filter\n",
};

const PATHS = [
  "a.yaml",
  "dir/b.yaml",
  "public.yaml",
  "dir/public.yaml",
  "config/x.json",
  "config/a/b/c.json",
  "other/config/x.json",
  "root-only.txt",
  "dir/root-only.txt",
  "keys/id_rsa",
  "secrets/one",
  "secrets/two/three",
  "negated.yaml",
  "with space.env",
  "cert.pem",
  "a/b/cert.pem",
  "blob.bin",
  "deep/x.key",
  "a/deep/x.key",
  "a/b/deep/x.key",
  "a1.cfg",
  "c1.cfg",
  "ab1.cfg",
  "x.c",
  "logs/x.log",
  "logs/a/b/x.log",
  "sub/s.yaml",
  "sub/local.txt",
  "sub/thing.ign",
  "sub/inner/i.yaml",
  "sub/inner/back.yaml",
  "README.md",
];

describeGit("gitattributes like git check-attr", () => {
  it("answers filter, diff, merge, text and iwsecret as git does", () => {
    const dir = tempDir("attrs");
    spawnSync("git", ["init", "-q", dir]);
    for (const [path, text] of Object.entries(FILES)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    const out = spawnSync(
      "git",
      ["check-attr", "filter", "diff", "merge", "text", "iwsecret", "--", ...PATHS],
      {
        cwd: dir,
        env: {
          PATH: process.env.PATH,
          HOME: "/nonexistent",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
        },
      },
    ).stdout.toString();
    const files = Object.entries(FILES).map(([path, text]) => {
      const fileDir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      return parseAttributes(fileDir, text, { root: fileDir === "" });
    });
    const ours: string[] = [];
    for (const path of PATHS) {
      const attrs = attributesOf(path, files);
      for (const name of ["filter", "diff", "merge", "text", "iwsecret"]) {
        const value = attrs.get(name);
        const shown =
          value === undefined
            ? "unspecified"
            : value === true
              ? "set"
              : value === false
                ? "unset"
                : value;
        ours.push(`${path}: ${name}: ${shown}`);
      }
    }
    const theirs = out
      .trim()
      .split("\n")
      .map((line) => line.replace(/^"(.*)"(: )/, "$1$2"));
    expect(ours).toEqual(theirs);
  });
});

it("lists the directories whose .gitattributes count", () => {
  expect(attributeDirsOf("a/b/c.yaml")).toEqual(["", "a", "a/b"]);
  expect(attributeDirsOf("c.yaml")).toEqual([""]);
});

it("matches as wildmatch does with WM_PATHNAME", () => {
  expect(wildmatchRegExp("a/**/b").test("a/b")).toBe(true);
  expect(wildmatchRegExp("a/**/b").test("a/x/y/b")).toBe(true);
  expect(wildmatchRegExp("a/*").test("a/x/y")).toBe(false);
  expect(wildmatchRegExp("[!a]").test("/")).toBe(false);
  expect(wildmatchRegExp("a[").test("a[")).toBe(false);
});
