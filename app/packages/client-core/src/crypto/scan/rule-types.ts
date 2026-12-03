import type { CryptoConfidence } from "../asset";
import type { CryptoListOrder, CryptoUsage } from "../classify";
import type { CryptoLanguage } from "./languages";

/**
 * One static rule, as data.
 *
 * A rule fires where its `pattern` matches in a file of one of its
 * `languages`, provided one of its `imports` is also in the file. The import
 * is what keeps false positives down: `rsa.GenerateKey(` means Go's
 * `crypto/rsa` only in a file that imports it. Both are matched against the
 * file with its comments blanked, and the pattern's match has to start in
 * code unless `anchor` says otherwise, so commented-out code and doc strings
 * never fire a rule while an algorithm named in a string argument is read.
 *
 * Patterns are written to stay linear on hostile input: every gap is a
 * bounded character class (`[^)]{0,200}`), never an open-ended `.*`, and
 * every pattern starts with a literal. The forge scans other people's files
 * with them.
 */
export interface CryptoRule {
  /** `language.library.what`. Stable: it is part of `cryptoAssetKey`. */
  readonly id: string;
  /** What the rule found, in a few words, for a finding's title. */
  readonly title: string;
  readonly languages: readonly CryptoLanguage[];
  /**
   * The import or package reference the file must hold; any one is enough.
   * Empty only with `builtin`.
   */
  readonly imports: readonly RegExp[];
  /**
   * The API is part of the language or of the file's own format (PHP's
   * `openssl_*`, a shell command, an `sshd_config` keyword), so there is no
   * import to ask for.
   */
  readonly builtin?: true;
  readonly pattern: RegExp;
  /**
   * The algorithm's name for the classifier: a literal, or `$1` for a
   * capture group of `pattern`. With `list`, the group holds the whole list.
   */
  readonly algorithm: string;
  /** Used when `algorithm` names a group the match did not capture. */
  readonly fallbackAlgorithm?: string;
  /** Captured text (lowercased) to an algorithm name, for vocabularies the classifier does not speak. */
  readonly algorithmMap?: Readonly<Record<string, string>>;
  /** Key size in bits: `$n` for a capture group. Left out when the group is absent. */
  readonly keySize?: string;
  /** Curve name: a literal or `$n`. Left out when the group is absent. */
  readonly curve?: string;
  readonly usage: CryptoUsage;
  readonly confidence: CryptoConfidence;
  /**
   * Where a match may start. `code` (the default): in code only. `any`: in
   * code or in a string, for rules whose whole match is a string (a JOSE
   * `alg` value) or that read shell, where a command is often quoted.
   */
  readonly anchor?: "code" | "any";
  /** A signing key trusted for years, which raises a signature to priority 2. */
  readonly lifetime?: "long";
  /** The captured text is a preference list, classified as one asset. */
  readonly list?: {
    readonly kind: "tls-groups" | "ssh-algorithms";
    readonly order: CryptoListOrder;
  };
  /** Drop a match whose algorithm nothing recognises, for keywords other formats share. */
  readonly skipUnrecognised?: true;
  /** Only files whose path matches. */
  readonly paths?: RegExp;
}

/** Shorthand for the rule files: `confirmed` unless said otherwise. */
export function rule(
  id: string,
  title: string,
  languages: readonly CryptoLanguage[],
  imports: readonly RegExp[],
  pattern: RegExp,
  algorithm: string,
  usage: CryptoUsage,
  extra: Partial<
    Omit<CryptoRule, "id" | "title" | "languages" | "imports" | "pattern" | "algorithm" | "usage">
  > = {},
): CryptoRule {
  return {
    id,
    title,
    languages,
    imports,
    pattern,
    algorithm,
    usage,
    confidence: "confirmed",
    ...extra,
  };
}
