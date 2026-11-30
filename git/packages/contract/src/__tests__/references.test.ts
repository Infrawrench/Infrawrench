import { describe, expect, it } from "vitest";
import { closingNumbers, findThreadReferences, mentionedNumbers } from "../references";

describe("thread references", () => {
  it("finds each #12 where its # is", () => {
    const text = "Closes #1524. See (#5) and #5 again";
    expect(findThreadReferences(text)).toEqual([
      { index: 7, length: 5, number: 1524 },
      { index: 19, length: 2, number: 5 },
      { index: 27, length: 2, number: 5 },
    ]);
    for (const match of findThreadReferences(text)) {
      expect(text.slice(match.index, match.index + match.length)).toBe(`#${match.number}`);
    }
  });

  it("skips what is part of a word, an address or an entity", () => {
    expect(mentionedNumbers("See #4 and (#5), not page#6, a/b#7 or &#8;")).toEqual([4, 5]);
    expect(findThreadReferences("#3 starts the text")).toEqual([
      { index: 0, length: 2, number: 3 },
    ]);
    expect(findThreadReferences("#12abc is not one")).toEqual([]);
  });

  it("caps the mentions of one text", () => {
    const text = Array.from({ length: 30 }, (_, index) => `#${index + 1}`).join(" ");
    expect(mentionedNumbers(text)).toHaveLength(20);
    expect(mentionedNumbers(text, 3)).toEqual([1, 2, 3]);
  });

  it("reads the closing keywords", () => {
    expect(closingNumbers("Fix the cache\n\nFixes #12, closes #3 and resolved: #7")).toEqual([
      12, 3, 7,
    ]);
    expect(closingNumbers("Closes #1524.")).toEqual([1524]);
    expect(closingNumbers("prefixes #12 are not fixes")).toEqual([]);
    expect(closingNumbers("See #4")).toEqual([]);
  });
});
