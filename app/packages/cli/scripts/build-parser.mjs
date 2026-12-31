// The desktop Git filter embeds the same source-range parser as the Node CLI.
// Bundle just the two parsers and their Pog adapter. QuickJS has no Node APIs.
import { writeFileSync } from "node:fs";
import { thirdPartyLicenses } from "./build-cli.mjs";
import { build } from "esbuild";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export async function buildParser(directory) {
  // The desktop build has already generated the CLI modules for this revision.
  const outfile = resolve(directory, "parser.js");
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const result = await build({
    absWorkingDir: root,
    stdin: {
      resolveDir: root,
      contents: `
        import { parseTree } from "jsonc-parser";
        import * as yaml from "yaml";
        import { inspectSource } from "../../../pog/dist/infrawrench__cli/src/secrets/parser.ts";
        globalThis.inspectSource = (path,source) => inspectSource(parseTree, yaml, path, source);
      `,
    },
    bundle: true,
    minify: true,
    platform: "browser",
    target: "es2020",
    format: "iife",
    // std/bytes constructs a decoder at module load. The parser accepts
    // strings only. Native code performs all binary decoding before this.
    banner: {
      js: "var TextDecoder = class { decode() { throw Error('Expected a string') } };",
    },
    legalComments: "none",
    outfile,
    metafile: true,
  });
  const notices = resolve(directory, "THIRD_PARTY_LICENSES.txt");
  writeFileSync(notices, thirdPartyLicenses(result.metafile, "The embedded Infrawrench CLI"));
  return notices;
}
