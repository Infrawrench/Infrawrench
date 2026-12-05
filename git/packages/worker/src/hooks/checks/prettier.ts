/**
 * Prettier, the npm package at a pinned version (`sources.ts` `PRETTIER`),
 * run as JavaScript in an isolate: is each file what Prettier would write?
 *
 * Configuration is read from the pushed commit's root, as `prettier
 * --check` run there would find it: `package.json`'s `prettier` key, then
 * `.prettierrc` (JSON, or YAML of plain `key: value` lines),
 * `.prettierrc.json`, `.prettierrc.yaml` and `.prettierrc.yml`, with
 * `overrides`. Files under the root's `.gitignore` and `.prettierignore`
 * are left out, as Prettier 3 leaves them. A configuration that is code
 * (`prettier.config.js`) or that loads plugins cannot be honoured in a push,
 * so the check says so and does not run, rather than fail every file.
 */
import { ignoreMatcher, pathMatcher } from "../patterns";
import { PRETTIER, prettierFiles } from "../sources";
import { runTool } from "./isolate";
import type { HookRunner } from "./types";

const CONFIG_FILES = [".prettierrc", ".prettierrc.json", ".prettierrc.yaml", ".prettierrc.yml"];
const CODE_CONFIGS = [
  ".prettierrc.js",
  ".prettierrc.cjs",
  ".prettierrc.mjs",
  ".prettierrc.ts",
  ".prettierrc.json5",
  ".prettierrc.toml",
  "prettier.config.js",
  "prettier.config.cjs",
  "prettier.config.mjs",
  "prettier.config.ts",
];

const decoder = new TextDecoder();

type Options = Record<string, unknown>;

interface Override {
  readonly files: readonly string[];
  readonly excludeFiles: readonly string[];
  readonly options: Options;
}

export interface PrettierConfig {
  readonly options: Options;
  readonly overrides: readonly Override[];
}

/** `key: value` lines, the YAML a `.prettierrc` usually is. Null for anything more. */
export const flatYaml = (text: string): Options | null => {
  const out: Options = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, "").trimEnd();
    if (line.trim() === "" || line.trim().startsWith("#") || line === "---") continue;
    const match = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (!match || match[2] === "") return null;
    const value = match[2]!;
    if (value === "true" || value === "false") out[match[1]!] = value === "true";
    else if (/^-?\d+(\.\d+)?$/.test(value)) out[match[1]!] = Number(value);
    else if (/^(["']).*\1$/.test(value)) out[match[1]!] = value.slice(1, -1);
    else if (/^[\w./-]+$/.test(value)) out[match[1]!] = value;
    else return null;
  }
  return out;
};

const strings = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : Array.isArray(value)
      ? value.filter((v): v is string => typeof v === "string")
      : [];

/** What the root's files configure, or why a push cannot honour it. */
export function readPrettierConfig(
  rootFile: (name: string) => Uint8Array | null,
): { readonly config: PrettierConfig } | { readonly unsupported: string } {
  for (const name of CODE_CONFIGS) {
    if (rootFile(name))
      return { unsupported: `${name} is code, which a push cannot run; use .prettierrc` };
  }
  let raw: unknown = null;
  const pkg = rootFile("package.json");
  if (pkg) {
    try {
      const parsed = JSON.parse(decoder.decode(pkg)) as Record<string, unknown>;
      if (typeof parsed.prettier === "string") {
        return {
          unsupported: `package.json's prettier names a shared configuration (${parsed.prettier}), which a push cannot load`,
        };
      }
      if (parsed.prettier && typeof parsed.prettier === "object") raw = parsed.prettier;
    } catch {
      // A package.json that does not parse configures nothing here; the json check says why.
    }
  }
  for (const name of CONFIG_FILES) {
    if (raw !== null) break;
    const data = rootFile(name);
    if (!data) continue;
    const text = decoder.decode(data);
    try {
      raw = JSON.parse(text);
    } catch {
      raw = name.endsWith(".json") ? undefined : flatYaml(text);
      if (raw === null || raw === undefined) {
        return { unsupported: `${name} is not JSON or plain key: value YAML` };
      }
    }
  }
  const object = (raw && typeof raw === "object" ? raw : {}) as Options;
  const { overrides, plugins, $schema: _schema, ...options } = object;
  if (strings(plugins).length > 0) {
    return { unsupported: "the configuration loads plugins, which a push cannot load" };
  }
  const list: Override[] = [];
  if (Array.isArray(overrides)) {
    for (const entry of overrides as Array<Record<string, unknown>>) {
      if (!entry || typeof entry !== "object" || typeof entry.options !== "object") continue;
      list.push({
        files: strings(entry.files),
        excludeFiles: strings(entry.excludeFiles),
        options: entry.options as Options,
      });
    }
  }
  return { config: { options, overrides: list } };
}

/** The options for one file: the configuration with every override that matches it. */
export function optionsFor(config: PrettierConfig, path: string): Options {
  let options = { ...config.options };
  for (const override of config.overrides) {
    if (pathMatcher(override.files)(path) && !pathMatcher(override.excludeFiles)(path)) {
      options = { ...options, ...override.options };
    }
  }
  return options;
}

export const prettier: HookRunner = {
  rootFiles: [...CONFIG_FILES, ...CODE_CONFIGS, "package.json", ".prettierignore", ".gitignore"],
  available: async (env) =>
    env.loader
      ? { available: true, version: PRETTIER.version }
      : { available: false, reason: "this server cannot start isolates" },
  run: async (env, { files, rootFile }) => {
    const read = readPrettierConfig(rootFile);
    if ("unsupported" in read) return { kind: "skipped", reason: read.unsupported };
    const ignored = ignoreMatcher(
      [rootFile(".gitignore"), rootFile(".prettierignore")]
        .map((data) => (data ? decoder.decode(data) : ""))
        .join("\n"),
    );
    const kept = files.filter(
      (file) => !ignored(file.path) && !file.path.includes("node_modules/"),
    );
    if (kept.length === 0) return { kind: "ran", problems: [] };
    const run = await runTool(
      env,
      { kind: "prettier", version: PRETTIER.version, files: () => prettierFiles(env.objects) },
      [],
      kept,
      {
        prettier: kept.map((file) => ({
          path: file.path,
          options: optionsFor(read.config, file.path),
        })),
      },
    );
    if (run.kind === "skipped") return run;
    return { kind: "ran", problems: run.result.problems };
  },
};
