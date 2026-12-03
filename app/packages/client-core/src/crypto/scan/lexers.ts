import { CRYPTO_LEXER_FAMILY, type CryptoLanguage } from "./languages";

/**
 * Lexers for the cryptography scanner: for every character of a file, is it
 * code, part of a string, or part of a comment?
 *
 * Not parsers, on purpose, in the manner of server-core's `github-issues/hcl.ts`:
 * one pass per language family marks each character, and the rules then
 * match text with regular expressions and ask this map where a match
 * starts. That is all the scanner needs to keep its two promises:
 *
 * - **Commented-out code never matches.** Comment characters are blanked
 *   before any rule runs (`maskComments`).
 * - **A call inside a string or a doc string is not a call**, but an
 *   algorithm name inside a string is still read: a rule's match has to
 *   *start* in code, and may run on into the string that names the algorithm
 *   (`generateKeyPairSync("rsa")`, `Signature.getInstance("SHA256withECDSA")`).
 *
 * What a family does not model is listed where it matters. The failures are
 * all on the quiet side (a mis-lexed regular expression literal or an odd
 * quote can hide the rest of one line), never a match inside a comment.
 */

export const CODE = 0;
export const STRING = 1;
export const COMMENT = 2;

/** One byte per UTF-16 code unit of the source: `CODE`, `STRING` or `COMMENT`. */
export type CryptoLexKinds = Uint8Array;

interface CLikeOptions {
  /** `#` starts a line comment (PHP), except `#[`, an attribute. */
  hashComments?: boolean;
  /** Backtick strings: JavaScript templates and Go raw strings, both multi-line. */
  backtick?: boolean;
  /** `"""` strings (Java text blocks, Kotlin, Swift, C# raw strings). */
  tripleQuote?: boolean;
  /** Block comments nest (Rust, Swift, Kotlin). */
  nestedComments?: boolean;
  /** `'a` is a lifetime and `r#"…"#` a raw string (Rust). */
  rust?: boolean;
  /** `@"…"` strings span lines and escape a quote by doubling it (C#). */
  verbatim?: boolean;
}

const C_LIKE_OPTIONS: Partial<Record<CryptoLanguage, CLikeOptions>> = {
  js: { backtick: true },
  go: { backtick: true },
  gomod: {},
  java: { tripleQuote: true },
  kotlin: { tripleQuote: true, nestedComments: true },
  swift: { tripleQuote: true, nestedComments: true },
  rust: { nestedComments: true, rust: true },
  csharp: { tripleQuote: true, verbatim: true },
  php: { hashComments: true },
  c: {},
  cpp: {},
};

const NEWLINE = 10;
const BACKSLASH = 92;
const DOUBLE = 34;
const SINGLE = 39;
const BACKTICK = 96;
const SLASH = 47;
const STAR = 42;
const HASH = 35;

function fill(kinds: Uint8Array, from: number, to: number, kind: number): void {
  kinds.fill(kind, from, Math.min(to, kinds.length));
}

/** The offset of the line end at or after `from` (the newline itself, or the text's end). */
function lineEnd(text: string, from: number): number {
  const at = text.indexOf("\n", from);
  return at === -1 ? text.length : at;
}

/**
 * The offset just past a quoted string opened at `open`. `multiline` strings
 * end only at their quote; others also end at the line's end, so one stray
 * quote cannot swallow the rest of a file.
 */
function stringEnd(text: string, open: number, quote: number, multiline: boolean): number {
  const n = text.length;
  let i = open + 1;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === BACKSLASH) {
      i += 2;
      continue;
    }
    if (c === quote) return i + 1;
    if (c === NEWLINE && !multiline) return i;
    i++;
  }
  return n;
}

function isWordChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

/**
 * C-like languages: `//` and block comments, quoted strings.
 *
 * Not modelled: JavaScript regular expression literals (one holding `//` or
 * an unpaired quote hides the rest of its line) and code inside a template
 * literal's `${…}`, which reads as string.
 */
function lexCLike(text: string, options: CLikeOptions): Uint8Array {
  const n = text.length;
  const kinds = new Uint8Array(n);
  let i = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    const next = i + 1 < n ? text.charCodeAt(i + 1) : 0;
    if (c === SLASH && next === SLASH) {
      const end = lineEnd(text, i);
      fill(kinds, i, end, COMMENT);
      i = end;
      continue;
    }
    if (c === SLASH && next === STAR) {
      let end = i + 2;
      let depth = 1;
      while (end < n && depth > 0) {
        const a = text.charCodeAt(end);
        const b = end + 1 < n ? text.charCodeAt(end + 1) : 0;
        if (a === STAR && b === SLASH) {
          depth--;
          end += 2;
        } else if (options.nestedComments && a === SLASH && b === STAR) {
          depth++;
          end += 2;
        } else {
          end++;
        }
      }
      fill(kinds, i, end, COMMENT);
      i = end;
      continue;
    }
    if (c === HASH && options.hashComments && next !== 91) {
      const end = lineEnd(text, i);
      fill(kinds, i, end, COMMENT);
      i = end;
      continue;
    }
    if (c === DOUBLE) {
      let end: number;
      if (options.tripleQuote && next === DOUBLE && text.charCodeAt(i + 2) === DOUBLE) {
        const close = text.indexOf('"""', i + 3);
        end = close === -1 ? n : close + 3;
      } else if (options.verbatim && i > 0 && text.charCodeAt(i - 1) === 64) {
        end = i + 1;
        while (end < n) {
          if (text.charCodeAt(end) === DOUBLE) {
            if (text.charCodeAt(end + 1) === DOUBLE) {
              end += 2;
              continue;
            }
            end++;
            break;
          }
          end++;
        }
      } else {
        end = stringEnd(text, i, DOUBLE, false);
      }
      fill(kinds, i, end, STRING);
      i = end;
      continue;
    }
    if (c === SINGLE) {
      if (options.rust) {
        // A character literal closes within a few characters; a lifetime never closes.
        const close = next === BACKSLASH ? text.indexOf("'", i + 3) : i + 2;
        if (close !== -1 && close - i <= 12 && text.charCodeAt(close) === SINGLE) {
          fill(kinds, i, close + 1, STRING);
          i = close + 1;
        } else {
          i++;
        }
        continue;
      }
      const end = stringEnd(text, i, SINGLE, false);
      fill(kinds, i, end, STRING);
      i = end;
      continue;
    }
    if (c === BACKTICK && options.backtick) {
      const end = stringEnd(text, i, BACKTICK, true);
      fill(kinds, i, end, STRING);
      i = end;
      continue;
    }
    if (
      options.rust &&
      c === 114 /* r */ &&
      (next === DOUBLE || next === HASH) &&
      (i === 0 || !isWordChar(text.charCodeAt(i - 1)))
    ) {
      let hashes = 0;
      while (text.charCodeAt(i + 1 + hashes) === HASH) hashes++;
      if (text.charCodeAt(i + 1 + hashes) === DOUBLE) {
        const closer = `"${"#".repeat(hashes)}`;
        const close = text.indexOf(closer, i + 2 + hashes);
        const end = close === -1 ? n : close + closer.length;
        fill(kinds, i, end, STRING);
        i = end;
        continue;
      }
    }
    i++;
  }
  return kinds;
}

/** Python: `#` comments, quoted and triple-quoted strings. A doc string is a string. */
function lexPython(text: string): Uint8Array {
  const n = text.length;
  const kinds = new Uint8Array(n);
  let i = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === HASH) {
      const end = lineEnd(text, i);
      fill(kinds, i, end, COMMENT);
      i = end;
      continue;
    }
    if (c === DOUBLE || c === SINGLE) {
      let end: number;
      if (text.charCodeAt(i + 1) === c && text.charCodeAt(i + 2) === c) {
        const quote = c === DOUBLE ? '"""' : "'''";
        let close = text.indexOf(quote, i + 3);
        // A backslash before the closing quotes escapes the first of them.
        while (close !== -1 && text.charCodeAt(close - 1) === BACKSLASH) {
          close = text.indexOf(quote, close + 1);
        }
        end = close === -1 ? n : close + 3;
      } else {
        end = stringEnd(text, i, c, false);
      }
      fill(kinds, i, end, STRING);
      i = end;
      continue;
    }
    i++;
  }
  return kinds;
}

/** Whether a `#` at `i` starts a comment: at the start of a line or after whitespace. */
function hashStartsComment(text: string, i: number): boolean {
  if (i === 0) return true;
  const before = text.charCodeAt(i - 1);
  return before === NEWLINE || before === 32 || before === 9 || before === 13 || before === 59;
}

/**
 * Ruby: `#` comments, `=begin`/`=end` blocks, quoted strings. Not modelled:
 * heredocs, `%w[]` and regular expression literals, all of which read as
 * code.
 */
function lexRuby(text: string): Uint8Array {
  const n = text.length;
  const kinds = new Uint8Array(n);
  let i = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === HASH) {
      const end = lineEnd(text, i);
      fill(kinds, i, end, COMMENT);
      i = end;
      continue;
    }
    if (
      c === 61 /* = */ &&
      (i === 0 || text.charCodeAt(i - 1) === NEWLINE) &&
      text.startsWith("=begin", i)
    ) {
      const close = text.indexOf("\n=end", i);
      const end = close === -1 ? n : lineEnd(text, close + 1);
      fill(kinds, i, end, COMMENT);
      i = end;
      continue;
    }
    if (c === DOUBLE || c === SINGLE) {
      const end = stringEnd(text, i, c, false);
      fill(kinds, i, end, STRING);
      i = end;
      continue;
    }
    i++;
  }
  return kinds;
}

/**
 * Shell, Dockerfiles and Makefiles: `#` comments where a word may start,
 * single-quoted strings (raw, multi-line) and double-quoted strings
 * (escaped, multi-line). Heredoc bodies read as code, which is what they
 * usually are.
 */
function lexShell(text: string): Uint8Array {
  const n = text.length;
  const kinds = new Uint8Array(n);
  let i = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === BACKSLASH) {
      i += 2;
      continue;
    }
    if (c === HASH && hashStartsComment(text, i)) {
      const end = lineEnd(text, i);
      fill(kinds, i, end, COMMENT);
      i = end;
      continue;
    }
    if (c === SINGLE) {
      const close = text.indexOf("'", i + 1);
      const end = close === -1 ? n : close + 1;
      fill(kinds, i, end, STRING);
      i = end;
      continue;
    }
    if (c === DOUBLE) {
      const end = stringEnd(text, i, DOUBLE, true);
      fill(kinds, i, end, STRING);
      i = end;
      continue;
    }
    i++;
  }
  return kinds;
}

/**
 * HCL: `#`, `//` and block comments, quoted strings with `${…}`
 * interpolation, heredocs. The same scan as `github-issues/hcl.ts`.
 */
function lexHcl(text: string): Uint8Array {
  const n = text.length;
  const kinds = new Uint8Array(n);
  let i = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    const next = i + 1 < n ? text.charCodeAt(i + 1) : 0;
    if (c === HASH || (c === SLASH && next === SLASH)) {
      const end = lineEnd(text, i);
      fill(kinds, i, end, COMMENT);
      i = end;
      continue;
    }
    if (c === SLASH && next === STAR) {
      const close = text.indexOf("*/", i + 2);
      const end = close === -1 ? n : close + 2;
      fill(kinds, i, end, COMMENT);
      i = end;
      continue;
    }
    if (c === 60 /* < */ && next === 60) {
      const m = /^<<-?([A-Za-z_][A-Za-z0-9_]*)[ \t]*\r?\n/.exec(text.slice(i, i + 80));
      if (m) {
        const id = m[1]!;
        // Heredoc ids are identifiers, so the pattern needs no escaping.
        const close = new RegExp(`^[ \\t]*${id}[ \\t]*$`, "m").exec(text.slice(i + m[0].length));
        const end = close ? i + m[0].length + close.index + close[0].length : n;
        fill(kinds, i, end, STRING);
        i = end;
        continue;
      }
    }
    if (c === DOUBLE) {
      let end = i + 1;
      let interpolation = 0;
      while (end < n) {
        const s = text.charCodeAt(end);
        if (s === BACKSLASH) {
          end += 2;
          continue;
        }
        if (interpolation === 0 && s === DOUBLE) {
          end++;
          break;
        }
        if (s === 36 /* $ */ && text.charCodeAt(end + 1) === 123) {
          interpolation++;
          end += 2;
          continue;
        }
        if (interpolation > 0 && s === 125) interpolation--;
        if (s === NEWLINE && interpolation === 0) break;
        end++;
      }
      fill(kinds, i, end, STRING);
      i = end;
      continue;
    }
    i++;
  }
  return kinds;
}

/**
 * YAML, TOML, `key value` configuration and key files: `#` comments where a
 * word may start, single-line quoted strings. `semicolon` also reads a `;`
 * that opens a line as a comment (INI).
 */
function lexHashComment(text: string, semicolon: boolean): Uint8Array {
  const n = text.length;
  const kinds = new Uint8Array(n);
  let i = 0;
  let lineHasContent = false;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === NEWLINE) {
      lineHasContent = false;
      i++;
      continue;
    }
    if ((c === HASH && hashStartsComment(text, i)) || (semicolon && c === 59 && !lineHasContent)) {
      const end = lineEnd(text, i);
      fill(kinds, i, end, COMMENT);
      i = end;
      continue;
    }
    if (c === DOUBLE || c === SINGLE) {
      const end = stringEnd(text, i, c, false);
      fill(kinds, i, end, STRING);
      i = end;
      lineHasContent = true;
      continue;
    }
    if (c !== 32 && c !== 9 && c !== 13) lineHasContent = true;
    i++;
  }
  return kinds;
}

/** XML: `<!-- -->` comments. Everything else is code. */
function lexXml(text: string): Uint8Array {
  const kinds = new Uint8Array(text.length);
  let i = text.indexOf("<!--");
  while (i !== -1) {
    const close = text.indexOf("-->", i + 4);
    const end = close === -1 ? text.length : close + 3;
    fill(kinds, i, end, COMMENT);
    i = text.indexOf("<!--", end);
  }
  return kinds;
}

/** Mark every character of `text` as code, string or comment for its language. */
export function lexSource(text: string, language: CryptoLanguage): CryptoLexKinds {
  switch (CRYPTO_LEXER_FAMILY[language]) {
    case "c-like":
      return lexCLike(text, C_LIKE_OPTIONS[language] ?? {});
    case "python":
      return lexPython(text);
    case "ruby":
      return lexRuby(text);
    case "shell":
      return lexShell(text);
    case "hcl":
      return lexHcl(text);
    case "hash-comment":
      return lexHashComment(text, language === "config");
    case "xml":
      return lexXml(text);
    case "plain":
      return new Uint8Array(text.length);
  }
}

/**
 * `text` with every comment character replaced by a space. Newlines stay, so
 * offsets, lines and columns are those of the original. For the shell family
 * a backslash before a newline is blanked too, with the newline, so a
 * command continued across lines reads as one.
 */
export function maskComments(
  text: string,
  kinds: CryptoLexKinds,
  joinContinuations = false,
): string {
  const n = text.length;
  const parts: string[] = [];
  let i = 0;
  while (i < n) {
    if (kinds[i] !== COMMENT) {
      let end = i + 1;
      while (end < n && kinds[end] !== COMMENT) end++;
      parts.push(text.slice(i, end));
      i = end;
      continue;
    }
    let end = i + 1;
    while (end < n && kinds[end] === COMMENT) end++;
    parts.push(text.slice(i, end).replace(/[^\n]/g, " "));
    i = end;
  }
  const masked = parts.join("");
  return joinContinuations ? masked.replace(/\\\r?\n/g, (m) => " ".repeat(m.length)) : masked;
}

/** Offsets of each line's first character, for turning an offset into a line and column. */
export function lineStarts(text: string): number[] {
  const starts = [0];
  let at = text.indexOf("\n");
  while (at !== -1) {
    starts.push(at + 1);
    at = text.indexOf("\n", at + 1);
  }
  return starts;
}

/** The 1-based line and column of `offset`. */
export function positionAt(
  starts: readonly number[],
  offset: number,
): { line: number; column: number } {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid]! <= offset) low = mid;
    else high = mid - 1;
  }
  return { line: low + 1, column: offset - starts[low]! + 1 };
}
