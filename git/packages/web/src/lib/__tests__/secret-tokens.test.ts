import { describe, expect, it } from "vitest";
import {
  SECRET_MASK,
  hasSecretTokens,
  maskSecretTokens,
  maskTokenized,
  splitSecretTokens,
} from "../secret-tokens";

const ID = "ab".repeat(32);
const TOKEN = `"iwsecret:1:${ID}"`;

describe("secret tokens", () => {
  it("finds each token of a skeleton line, quotes included", () => {
    expect(splitSecretTokens(`  password: ${TOKEN} # rotated`)).toEqual([
      { text: "  password: ", secret: false },
      { text: TOKEN, secret: true },
      { text: " # rotated", secret: false },
    ]);
    expect(splitSecretTokens(`[${TOKEN}, ${TOKEN}]`).filter((part) => part.secret)).toHaveLength(2);
  });

  it("leaves a line without a token as it is", () => {
    expect(splitSecretTokens("retries: 5")).toEqual([{ text: "retries: 5", secret: false }]);
    expect(splitSecretTokens("")).toEqual([{ text: "", secret: false }]);
  });

  it("matches only the token's exact form", () => {
    for (const lookalike of [
      `iwsecret:1:${ID}`, // no quotes
      `"iwsecret:1:${"AB".repeat(32)}"`, // upper case
      `"iwsecret:1:${ID.slice(2)}"`, // too short
      `"iwsecret:2:${ID}"`, // another version
    ]) {
      expect(hasSecretTokens(lookalike)).toBe(false);
    }
    expect(hasSecretTokens(`key: ${TOKEN}`)).toBe(true);
  });

  it("writes a token as the mask for a renderer that cannot draw a chip", () => {
    expect(maskSecretTokens(`  user: ${TOKEN}`)).toBe(`  user: ${SECRET_MASK}`);
    expect(maskSecretTokens(`{"a": ${TOKEN}, "b": ${TOKEN}}`)).toBe(
      `{"a": ${SECRET_MASK}, "b": ${SECRET_MASK}}`,
    );
    expect(maskSecretTokens("plain")).toBe("plain");
  });

  it("cuts a token out of highlighted tokens wherever the highlighter split it", () => {
    const token = (content: string, colour: string) => ({ content, colour });
    // A YAML string often comes as its quotes and its body, each a token of its own.
    const pieces = maskTokenized([
      token("password", "key"),
      token(": ", "plain"),
      token('"', "string"),
      token(`iwsecret:1:${ID}`, "string"),
      token('" ', "string"),
      token("# old", "comment"),
    ]);
    expect(pieces).toEqual([
      { kind: "text", token: token("password", "key") },
      { kind: "text", token: token(": ", "plain") },
      { kind: "secret", at: 10 },
      { kind: "text", token: token(" ", "string") },
      { kind: "text", token: token("# old", "comment") },
    ]);
  });

  it("keeps both sides of a token that one highlighted token holds", () => {
    const pieces = maskTokenized([{ content: `a: ${TOKEN}, b` }]);
    expect(pieces).toEqual([
      { kind: "text", token: { content: "a: " } },
      { kind: "secret", at: 3 },
      { kind: "text", token: { content: ", b" } },
    ]);
  });
});
