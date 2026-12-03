import { describe, expect, it } from "vitest";
import {
  CRYPTO_ALGORITHMS,
  CRYPTO_CURVES,
  CRYPTO_EXCLUDED_DIRECTORIES,
  CRYPTO_LIBRARIES,
  CRYPTO_LOCKFILES,
  CRYPTO_RULES,
  CRYPTO_SCAN_RULE_IDS,
  FAMILY_PATTERNS,
  SCANNER_VERSION,
  sha256Hex,
} from "..";

/**
 * `SCANNER_VERSION` keys every cache of scan results, so it has to move
 * whenever the same input could scan differently. This pins a digest of the
 * data that decides results (the rules, the classifier's tables, the library
 * list, the path lists) to the version: change any of it and this fails
 * until the version is bumped and the digest below updated with it.
 *
 * Lexer and parser *code* is not in the digest. A change there needs the
 * same bump, by hand.
 */
const PINNED = {
  version: "1",
  digest: "f548119cff9d0a2f4c46be7c03eab6dfb82ee0be42e3c354913dc769a7ba2764",
};

function tablesDigest(): string {
  const pattern = (re: RegExp | undefined) => (re ? `/${re.source}/${re.flags}` : null);
  return sha256Hex(
    JSON.stringify({
      rules: CRYPTO_RULES.map((rule) => ({
        ...rule,
        imports: rule.imports.map(pattern),
        pattern: pattern(rule.pattern),
        paths: pattern(rule.paths),
        // Titles are prose: rewording one changes no result.
        title: undefined,
      })),
      ruleIds: CRYPTO_SCAN_RULE_IDS,
      algorithms: CRYPTO_ALGORITHMS.map((entry) => ({ ...entry, note: undefined })),
      curves: CRYPTO_CURVES,
      families: FAMILY_PATTERNS.map((family) => ({
        entry: family.entry,
        flat: pattern(family.flat),
        word: pattern(family.word),
      })),
      libraries: CRYPTO_LIBRARIES,
      excluded: [...CRYPTO_EXCLUDED_DIRECTORIES].sort(),
      lockfiles: [...CRYPTO_LOCKFILES].sort(),
    }),
  );
}

describe("SCANNER_VERSION", () => {
  it("is bumped whenever the tables that decide results change", () => {
    expect(
      { version: SCANNER_VERSION, digest: tablesDigest() },
      "The rules or classifier tables changed. Bump SCANNER_VERSION in scan/version.ts and update PINNED here.",
    ).toEqual(PINNED);
  });
});
