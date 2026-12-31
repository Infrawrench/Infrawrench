// Bundle the CLI for npm and for Node single executables. Inline the SQLite WASM.
import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Provider SDKs belong on the server.
export const FORBIDDEN_INPUTS = [
  /[\\/]app[\\/]packages[\\/](?:server-core|client-core|api-contract)[\\/]/,
  /[\\/]infrawrench__pog-(?:providers|api)[\\/]/,
  /[\\/]node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?@kubernetes[\\/]/,
  /[\\/]node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?@aws-sdk[\\/]/,
  /[\\/]node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?ssh2[\\/]/,
];

function parseArgs(argv) {
  const options = { out: resolve(root, "out/cli") };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") options.out = resolve(argv[++i]);
    else throw new Error(`build-cli: unknown argument ${argv[i]}`);
  }
  return options;
}

/**
 * The licence of every npm package the bundle inlines, for the archives, the
 * .deb and the npm package: the bundle is a copy of their code.
 */
export function thirdPartyLicenses(metafile, product = "The standalone Infrawrench CLI") {
  const roots = new Map();
  for (const input of Object.keys(metafile.inputs)) {
    const match = /^(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)[\\/]/.exec(input);
    if (match) roots.set(resolve(root, match[1]), true);
  }
  const sections = [];
  for (const dir of [...roots.keys()].sort()) {
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(resolve(dir, "package.json"), "utf8"));
    } catch {
      continue;
    }
    if (typeof pkg.name !== "string" || pkg.name.startsWith("@infrawrench/")) continue;
    const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
    const text = file
      ? readFileSync(resolve(dir, file), "utf8").trim()
      : `License: ${pkg.license ?? "unknown"}`;
    sections.push(`${pkg.name}@${pkg.version}\n\n${text}`);
  }
  const unique = [...new Set(sections)];
  return `${product} includes the following packages.\n\n${unique.join(`\n\n${"-".repeat(72)}\n\n`)}\n`;
}

export function generateCli() {
  execFileSync(
    "pog",
    [
      "workspace",
      "build",
      ".",
      "--filter",
      "@infrawrench/cli",
      "--target",
      "ts",
      "--platform",
      "node",
    ],
    {
      cwd: resolve(root, "../../.."),
      stdio: "inherit",
    },
  );
}

export async function buildCli({ out = resolve(root, "out/cli") } = {}) {
  generateCli();
  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  mkdirSync(out, { recursive: true });
  const outfile = resolve(out, "infrawrench.cjs");
  const result = await build({
    absWorkingDir: root,
    entryPoints: [resolve(root, "src/entry.mjs")],
    outfile,
    bundle: true,
    alias: { "@cli": resolve(root, "../../../pog/dist/infrawrench__cli/src") },
    platform: "node",
    format: "cjs",
    target: "node22",
    // Node single executables with a V8 code cache cannot use import().
    supported: { "dynamic-import": false },
    // Names stay, so a stack trace from a bug still reads.
    minifySyntax: true,
    minifyWhitespace: true,
    legalComments: "external",
    loader: { ".wasm": "binary" },
    define: {
      __INFRAWRENCH_CLI_VERSION__: JSON.stringify(pkg.version),
    },
    banner: { js: "#!/usr/bin/env node" },
    metafile: true,
    logLevel: "warning",
    // A Node single executable can only `require` built-ins, so nothing may
    // stay external.
    external: [],
  });

  const forbidden = Object.keys(result.metafile.inputs).filter((input) =>
    FORBIDDEN_INPUTS.some((re) => re.test(resolve(root, input))),
  );
  if (forbidden.length > 0) {
    throw new Error(
      `build-cli: provider code reached the CLI bundle:\n  ${forbidden.slice(0, 20).join("\\n  ")}`,
    );
  }
  writeFileSync(resolve(out, "meta.json"), JSON.stringify(result.metafile));
  writeFileSync(resolve(out, "THIRD_PARTY_LICENSES.txt"), thirdPartyLicenses(result.metafile));
  return {
    outfile,
    version: pkg.version,
    inputs: Object.keys(result.metafile.inputs).length,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = parseArgs(process.argv.slice(2));
  const { outfile, version, inputs } = await buildCli(options);
  console.log(`build-cli: ${relative(process.cwd(), outfile)} (v${version}, ${inputs} modules)`);
}
