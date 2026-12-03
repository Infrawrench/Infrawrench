/**
 * The scanner's version: **it changes whenever results for the same input
 * could change.** That means a rule added, removed or edited, a lexer or
 * parser fix, a change to the classifier's table, to which paths are read,
 * or to what `cryptoAssetKey` is made of.
 *
 * Every cache of scan results is keyed by it (the forge's per-blob results,
 * the GitHub pass), so a stale version serves old findings as if they were
 * current. `__tests__/version.test.ts` pins a digest of the rule and
 * classifier tables to this value and fails when one moves without the
 * other; a change to lexer or parser code has no such guard, so bump it by
 * hand in the same commit.
 */
export const SCANNER_VERSION = "1";
