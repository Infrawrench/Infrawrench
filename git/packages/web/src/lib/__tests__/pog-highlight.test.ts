import { describe, expect, it } from "vitest";
import {
  countedLanguageOf,
  languageColor,
  languageNamed,
} from "@infrawrench/git-contract/languages";
import { highlight, languageOfFence, languageOfPath } from "../highlight";

describe("Pog source", () => {
  it("shares the Pog language between repositories, file views, diffs and Markdown", () => {
    expect(languageNamed("pog")?.name).toBe("Pog");
    expect(languageColor("Pog")).toBe("#9758e4");
    for (const path of ["src/app.pog", "a/Widget.POG", "index.test.pog"]) {
      expect(languageOfPath(path)).toBe("pog");
      expect(countedLanguageOf(path)).toBe("Pog");
    }
    expect(languageOfFence("Pog linenos")).toBe("pog");
    expect(languageOfPath("pog.toml")).toBe("toml");
    expect(countedLanguageOf("pog.toml")).toBeNull();
  });

  it("colors both themes without changing the source text", async () => {
    const source = [
      "// a Pog component",
      '[cfg(target = "rust")]',
      "export func Greeting(name: string) {",
      "  label := `Hi ${name}`",
      "  count := 4_000",
      "  return <button onClick={() => { spawn notify(count) }}>{label}</button>",
      "}",
    ];
    const lines = await highlight(source.join("\n"), "pog");
    expect(lines).not.toBeNull();
    expect(lines!.map((line) => line.map((t) => t.content).join(""))).toEqual(source);
    for (const theme of ["light", "dark"] as const) {
      const color = (i: number, word: string) =>
        lines![i]!.find((t) => t.content.includes(word))?.[theme];
      for (const [i, token] of [
        [0, "//"],
        [2, "Greeting"],
        [2, "func"],
        [4, "4_000"],
        [5, "button"],
        [5, "spawn"],
      ] as const)
        expect(color(i, token)).toMatch(/^#/);
      expect(color(2, "func")).not.toBe(color(2, "Greeting"));
      expect(color(2, "func")).not.toBe(color(0, "//"));
      expect(color(5, "button")).not.toBe(color(5, "spawn"));
      expect(color(3, "Hi")).not.toBe(color(3, "name"));
    }
  });
});
