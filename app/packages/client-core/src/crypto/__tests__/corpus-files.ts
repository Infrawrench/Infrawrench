import { base64ToBytes } from "../sha256";

/**
 * The corpus, loaded through the test runner's own module graph rather than
 * `node:fs`: client-core has no Node types and should not grow them for its
 * tests. Vite inlines every fixture as a string when the suite is collected.
 */
declare global {
  interface ImportMeta {
    glob(
      pattern: string,
      options: { query: "?raw"; import: "default"; eager: true },
    ): Record<string, unknown>;
  }
}

const files = import.meta.glob("./corpus/**/*.txt", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

export interface CorpusFixture {
  /** The path the scanner is given: the fixture's name without `pos.`/`neg.` and `.txt`. */
  path: string;
  content: string;
}

/** `corpus/rules/<ruleId>/<kind>.<file name>.txt`, as the files the scanner would see. */
export function ruleFixtures(ruleId: string, kind: "pos" | "neg"): CorpusFixture[] {
  const prefix = `./corpus/rules/${ruleId}/${kind}.`;
  return Object.keys(files)
    .filter((key) => key.startsWith(prefix))
    .sort()
    .map((key) => ({ path: key.slice(prefix.length, -".txt".length), content: files[key]! }));
}

/** Every directory under `corpus/rules/`. */
export function ruleFixtureDirectories(): string[] {
  const names = new Set<string>();
  for (const key of Object.keys(files)) {
    const m = /^\.\/corpus\/rules\/([^/]+)\//.exec(key);
    if (m) names.add(m[1]!);
  }
  return [...names].sort();
}

/** A file under `corpus/keys/`, by its name without `.txt`. */
export function keyText(name: string): string {
  const content = files[`./corpus/keys/${name}.txt`];
  if (content === undefined) throw new Error(`No corpus key ${name}`);
  return content;
}

/** The DER of a PEM file under `corpus/keys/`. */
export function keyDer(name: string): Uint8Array {
  return base64ToBytes(
    keyText(name)
      .split("\n")
      .filter((line) => !line.startsWith("-----"))
      .join(""),
  );
}

/** A binary fixture, kept as base64 text (`<name>.b64.txt`) so the corpus is text only. */
export function keyBytes(name: string): Uint8Array {
  return base64ToBytes(keyText(`${name}.b64`));
}
