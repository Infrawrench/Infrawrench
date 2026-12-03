/**
 * Which paths the scanner reads, and as what.
 *
 * Decided from the path alone, so a caller can ask before it fetches a blob.
 * Content decides only two more things, both at scan time: whether the bytes
 * are binary, and whether a file names itself generated in its first lines.
 */

export type CryptoLanguage =
  | "js"
  | "python"
  | "go"
  | "java"
  | "kotlin"
  | "rust"
  | "c"
  | "cpp"
  | "csharp"
  | "ruby"
  | "php"
  | "swift"
  | "shell"
  | "dockerfile"
  | "makefile"
  | "hcl"
  | "yaml"
  | "json"
  | "toml"
  | "xml"
  /** nginx, haproxy, OpenSSL and other `key value` or `key = value` files. */
  | "config"
  | "sshconfig"
  | "requirements"
  | "gomod"
  /** Key and certificate files, `authorized_keys`, `known_hosts`, and files with no extension. */
  | "text";

/** How a language's comments and strings are told apart. */
export type CryptoLexerFamily =
  "c-like" | "python" | "ruby" | "shell" | "hcl" | "hash-comment" | "xml" | "plain";

export const CRYPTO_LEXER_FAMILY: Record<CryptoLanguage, CryptoLexerFamily> = {
  js: "c-like",
  go: "c-like",
  java: "c-like",
  kotlin: "c-like",
  rust: "c-like",
  c: "c-like",
  cpp: "c-like",
  csharp: "c-like",
  swift: "c-like",
  php: "c-like",
  gomod: "c-like",
  python: "python",
  ruby: "ruby",
  shell: "shell",
  dockerfile: "shell",
  makefile: "shell",
  hcl: "hcl",
  yaml: "hash-comment",
  toml: "hash-comment",
  config: "hash-comment",
  sshconfig: "hash-comment",
  requirements: "hash-comment",
  text: "hash-comment",
  xml: "xml",
  json: "plain",
};

export type CryptoSkipReason =
  /** Under a dependency or build-output directory (`node_modules`, `vendor`, ...). */
  | "excluded-directory"
  | "lockfile"
  /** Named or marked as generated, or minified. */
  | "generated"
  /** Not a kind of file the scanner has rules or parsers for. */
  | "unsupported"
  | "binary"
  /** Larger than `maxFileBytes`. */
  | "too-large"
  /** Arrived after `maxFiles` files had been read. */
  | "file-cap"
  /** Arrived after `maxTotalBytes` had been read. */
  | "total-bytes-cap"
  /** Scanned, but it held more assets than `maxAssetsPerFile`; the rest were dropped. */
  | "asset-cap";

/**
 * Directories never read, wherever they sit in the path. Dependency trees
 * and build output: scanning them reports other people's code, many times
 * over. `build` and `out` are deliberately absent, since plenty of
 * repositories keep real scripts there.
 */
export const CRYPTO_EXCLUDED_DIRECTORIES: ReadonlySet<string> = new Set([
  "node_modules",
  "vendor",
  ".git",
  "bower_components",
  "jspm_packages",
  ".terraform",
  ".venv",
  "venv",
  "__pycache__",
  "site-packages",
  ".tox",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".gradle",
  "Pods",
  ".yarn",
  ".pnpm-store",
  "dist",
  "target",
]);

export const CRYPTO_LOCKFILES: ReadonlySet<string> = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "deno.lock",
  "Cargo.lock",
  "go.sum",
  "go.work.sum",
  "poetry.lock",
  "Pipfile.lock",
  "uv.lock",
  "pdm.lock",
  "composer.lock",
  "Gemfile.lock",
  "flake.lock",
  ".terraform.lock.hcl",
  "packages.lock.json",
  "gradle.lockfile",
  "Podfile.lock",
  "Package.resolved",
  "mix.lock",
  "pubspec.lock",
]);

const GENERATED_NAME =
  /(?:\.min\.(?:m?js|css)|\.bundle\.js|\.map|\.pb\.(?:go|cc|h)|_pb2(?:_grpc)?\.pyi?|\.pb\.swift|\.g\.dart|\.gen\.[a-z]+|\.generated\.[a-z]+|[._-]generated\.[a-z]+|\.designer\.cs|\.d\.(?:m|c)?ts)$|^zz_generated\./i;

const EXTENSION_LANGUAGE: Record<string, CryptoLanguage> = {
  js: "js",
  mjs: "js",
  cjs: "js",
  jsx: "js",
  ts: "js",
  mts: "js",
  cts: "js",
  tsx: "js",
  vue: "js",
  svelte: "js",
  py: "python",
  pyw: "python",
  go: "go",
  java: "java",
  gradle: "java",
  kt: "kotlin",
  kts: "kotlin",
  rs: "rust",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  cs: "csharp",
  rb: "ruby",
  rake: "ruby",
  gemspec: "ruby",
  php: "php",
  phtml: "php",
  swift: "swift",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  ksh: "shell",
  dockerfile: "dockerfile",
  mk: "makefile",
  tf: "hcl",
  hcl: "hcl",
  tfvars: "hcl",
  yml: "yaml",
  yaml: "yaml",
  json: "json",
  jsonc: "json",
  toml: "toml",
  xml: "xml",
  csproj: "xml",
  conf: "config",
  cnf: "config",
  cfg: "config",
  ini: "config",
  properties: "config",
  env: "config",
  pem: "text",
  crt: "text",
  cer: "text",
  der: "text",
  key: "text",
  pub: "text",
  csr: "text",
  p8: "text",
  pk8: "text",
};

const NAME_LANGUAGE: Record<string, CryptoLanguage> = {
  Dockerfile: "dockerfile",
  Containerfile: "dockerfile",
  Makefile: "makefile",
  makefile: "makefile",
  GNUmakefile: "makefile",
  Gemfile: "ruby",
  Rakefile: "ruby",
  Caddyfile: "config",
  "go.mod": "gomod",
  sshd_config: "sshconfig",
  ssh_config: "sshconfig",
  authorized_keys: "text",
  authorized_keys2: "text",
  known_hosts: "text",
  known_hosts2: "text",
  ssh_known_hosts: "text",
  ".env": "config",
};

/** Extensions whose content may be raw DER, which is binary and still read. */
const DER_EXTENSIONS: ReadonlySet<string> = new Set(["der", "cer", "crt", "key", "p8", "pk8"]);

export type CryptoScanPathDecision =
  { scan: true; language: CryptoLanguage } | { scan: false; reason: CryptoSkipReason };

/** A path with forward slashes and no leading `./` or `/`. */
export function normalizeScanPath(path: string): string {
  return path
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "");
}

/**
 * Whether the scanner reads this path, and as which language. Path only:
 * call it before fetching content.
 */
export function classifyScanPath(path: string): CryptoScanPathDecision {
  const segments = normalizeScanPath(path).split("/");
  const name = segments[segments.length - 1] ?? "";
  if (name === "") return { scan: false, reason: "unsupported" };
  for (let i = 0; i < segments.length - 1; i++) {
    if (CRYPTO_EXCLUDED_DIRECTORIES.has(segments[i]!)) {
      return { scan: false, reason: "excluded-directory" };
    }
  }
  if (CRYPTO_LOCKFILES.has(name)) return { scan: false, reason: "lockfile" };
  if (GENERATED_NAME.test(name)) return { scan: false, reason: "generated" };

  const parent = segments.length > 1 ? segments[segments.length - 2]! : "";
  if (parent === "sshd_config.d" || parent === "ssh_config.d") {
    return { scan: true, language: "sshconfig" };
  }
  if (name === "config" && parent === ".ssh") return { scan: true, language: "sshconfig" };

  const byName = NAME_LANGUAGE[name];
  if (byName) return { scan: true, language: byName };
  if (/^(?:Dockerfile|Containerfile)\./.test(name)) return { scan: true, language: "dockerfile" };
  if (/^\.env\./.test(name)) return { scan: true, language: "config" };
  if (/^(?:requirements|constraints)[\w.-]*\.(?:txt|in)$/.test(name)) {
    return { scan: true, language: "requirements" };
  }

  const dot = name.lastIndexOf(".");
  if (dot <= 0) {
    // No extension. A dotfile nobody named above is not read; anything else
    // may be a script or a key (`bin/deploy`, `id_rsa`), so it is, as text.
    return dot === 0 ? { scan: false, reason: "unsupported" } : { scan: true, language: "text" };
  }
  const language = EXTENSION_LANGUAGE[name.slice(dot + 1).toLowerCase()];
  return language ? { scan: true, language } : { scan: false, reason: "unsupported" };
}

/**
 * What a test file's path looks like: under a test or fixture directory
 * (`__tests__/`, `test/`, `spec/`, `testdata/`, `fixtures/`, ...) or named
 * as one (`x.test.ts`, `x_test.go`, `test_x.py`, `x_spec.rb`, `XTest.java`).
 * A test's keys and algorithms are there to be found, so the inventory's
 * readers hide them. They are still scanned: this is a filter, not a skip.
 *
 * One regular expression that means the same in JavaScript and in
 * Postgres's `~`, so the forge filters in SQL with this very string.
 */
export const CRYPTO_TEST_PATH_PATTERN =
  "(^|/)(__tests?__|tests?|Tests?|specs?|__mocks__|__fixtures__|fixtures|testdata|e2e)/" +
  "|[._-](test|spec)\\.[^/]+$" +
  "|(^|/)test_[^/]+\\.py$" +
  "|(^|/)conftest\\.py$" +
  "|[a-z0-9]Tests?\\.(java|kt|cs|swift|scala)$";

const TEST_PATH = new RegExp(CRYPTO_TEST_PATH_PATTERN);

/** Whether a path is a test file's (`CRYPTO_TEST_PATH_PATTERN`). */
export function isTestScanPath(path: string): boolean {
  return TEST_PATH.test(normalizeScanPath(path));
}

/** Whether the scanner reads this path. The reason it does not is in `classifyScanPath`. */
export function shouldScanPath(path: string): boolean {
  return classifyScanPath(path).scan;
}

/** Whether a binary file at this path may be DER the scanner can parse. */
export function mayBeDerPath(path: string): boolean {
  const name = normalizeScanPath(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 && DER_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

const SHEBANG: readonly [RegExp, CryptoLanguage][] = [
  [/\b(?:ba|z|k|da)?sh\b/, "shell"],
  [/\bpython[\d.]*\b/, "python"],
  [/\bruby\b/, "ruby"],
  [/\b(?:node|deno|bun)\b/, "js"],
  [/\bphp\b/, "php"],
];

/** The language a `#!` line names, for a file whose path names none. */
export function languageFromShebang(content: string): CryptoLanguage | undefined {
  if (!content.startsWith("#!")) return undefined;
  const end = content.indexOf("\n");
  const line = content.slice(0, end === -1 ? Math.min(content.length, 200) : Math.min(end, 200));
  for (const [pattern, language] of SHEBANG) if (pattern.test(line)) return language;
  return undefined;
}

const GENERATED_MARKER =
  /@generated\b|\bCode generated\b[^\n]{0,120}\bDO NOT EDIT\b|<auto-generated\b|\bAUTO-?GENERATED FILE\b|\bThis file (?:is|was) (?:auto-?)?generated\b/i;

/** How much of a file's start is searched for a generated marker. */
const GENERATED_HEAD = 2048;
/** A line this long is minified or machine-written. */
const MINIFIED_LINE = 20_000;

/** Whether content says it is generated, or is minified. */
export function looksGenerated(content: string): boolean {
  if (GENERATED_MARKER.test(content.slice(0, GENERATED_HEAD))) return true;
  let lineStart = 0;
  for (;;) {
    const next = content.indexOf("\n", lineStart);
    const end = next === -1 ? content.length : next;
    if (end - lineStart > MINIFIED_LINE) return true;
    if (next === -1) return false;
    lineStart = next + 1;
  }
}
