import { describe, expect, it } from "vitest";
import { canRevealDiff, decodeSecretContent, secretDiffNotice } from "../secret-files";

const info = (
  over: Partial<{ mode: "file" | "structured"; readable: boolean; purged: boolean }>,
) => ({
  mode: "file" as const,
  readable: true,
  purged: false,
  ...over,
});

describe("secret files", () => {
  it("decodes the API's base64 as UTF-8", () => {
    const text = "PASSWORD=grüße\n";
    const bytes = new TextEncoder().encode(text);
    const base64 = btoa(String.fromCharCode(...bytes));
    expect(decodeSecretContent(base64)).toBe(text);
    expect(decodeSecretContent("")).toBe("");
  });

  it("says what a whole secret file's diff is in place of its lines", () => {
    expect(secretDiffNotice({ status: "modified", secret: info({}) })).toBe("Secret file changed");
    expect(secretDiffNotice({ status: "added", secret: info({}) })).toBe("Secret file added");
    expect(secretDiffNotice({ status: "deleted", secret: info({}) })).toBe("Secret file deleted");
    expect(secretDiffNotice({ status: "modified", secret: info({ purged: true }) })).toBe("Purged");
    // A skeleton shows its lines, and any other file is not a secret file.
    expect(secretDiffNotice({ status: "modified", secret: info({ mode: "structured" }) })).toBe(
      null,
    );
    expect(secretDiffNotice({ status: "modified", secret: null })).toBe(null);
    expect(secretDiffNotice({ status: "modified" })).toBe(null);
  });

  it("offers a reveal to a reader of a version that is kept, against a base", () => {
    expect(canRevealDiff(info({}), "a".repeat(40))).toBe(true);
    expect(canRevealDiff(info({ readable: false }), "a".repeat(40))).toBe(false);
    expect(canRevealDiff(info({ purged: true }), "a".repeat(40))).toBe(false);
    expect(canRevealDiff(info({}), null)).toBe(false);
    expect(canRevealDiff(null, "a".repeat(40))).toBe(false);
  });
});
