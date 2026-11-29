/**
 * The values a secret file's plaintext gives a masker. The runner restates
 * this rule in Rust (`ci-runner/crates/iwci/src/secret_values.rs`) to mask a
 * CI job's secret files, and both read the same cases.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { maskValues, valuesOf } from "../secret-values";

interface Case {
  readonly name: string;
  readonly mode: "file" | "structured";
  readonly plaintext: string;
  readonly values: readonly string[];
}

const { cases } = JSON.parse(
  readFileSync(
    new URL(
      "../../../../../../ci-runner/crates/iwci/tests/fixtures/secret-values.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as { cases: Case[] };

describe("valuesOf", () => {
  it.each(cases.map((c) => [c.name, c] as const))("gives the shared values for %s", (_, c) => {
    expect([...valuesOf(c.mode, c.plaintext)].sort()).toEqual(c.values);
  });

  it("masks an indented JSON array item without its quotes", () => {
    const values = valuesOf("structured", '{\n  "items": [\n    "array-canary-value",\n  ]\n}\n');
    expect(maskValues("echo array-canary-value", values).text).not.toContain("array-canary-value");
  });
});
