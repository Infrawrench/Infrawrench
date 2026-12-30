import { expect, it } from "vitest";
import { languageKey, hasLanguageMeasurement } from "../src/repo/language-key";

it("requests one new language measurement for pre-Pog repositories, even at an unchanged tip", () => {
  const head = "a".repeat(40);
  expect(hasLanguageMeasurement(null)).toBe(false);
  expect(hasLanguageMeasurement(head)).toBe(false);
  expect(hasLanguageMeasurement(languageKey(head))).toBe(true);
  expect(languageKey("b".repeat(40))).not.toBe(languageKey(head));
});
