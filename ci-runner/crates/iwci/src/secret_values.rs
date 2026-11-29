//! The values of a secret file worth masking: the forge's `valuesOf`
//! (`git/packages/worker/src/review/secret-values.ts`), restated so a job
//! that reads a secret file is masked exactly as the forge masks what an
//! agent writes. The two share their test cases
//! (`tests/fixtures/secret-values.json`), generated from the forge's
//! function; a change to the rule changes both and regenerates them.
//!
//! The forge's rule is a JavaScript regular expression, which this crate
//! has no engine for, so it is matched here by hand with the same
//! semantics: JavaScript's `\s` and `String.prototype.trim` (Unicode
//! spaces and line terminators, with U+FEFF and without U+0085), `.` not
//! crossing a line terminator, lines split at `\n` and `\r\n`, lengths in
//! UTF-16 code units, and alternatives tried in the order a backtracking
//! engine tries them, which decides what the value is.

use std::collections::BTreeSet;

/// The shortest value masked: shorter ones match ordinary words.
pub const MIN_SECRET_VALUE: usize = 8;

/// How the forge stored a secret file, which decides what of it is a
/// value: `file` is secret as a whole, `structured` is a file whose keys
/// and layout were kept visible (YAML, JSON, `.env`, `.tfvars`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SecretFileMode {
    File,
    Structured,
}

/// Every value worth masking in one secret file's plaintext, each at least
/// [`MIN_SECRET_VALUE`] UTF-16 code units once trimmed: the whole file (in
/// `file` mode), each line, the value of each `key: value` or `KEY=value`
/// line with and without its quotes, and in `structured` mode each other
/// line without a leading `- ` or its quotes.
pub fn values_of(mode: SecretFileMode, plaintext: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let mut add = |value: &str| {
        let trimmed = js_trim(value);
        if trimmed.encode_utf16().count() >= MIN_SECRET_VALUE {
            out.insert(trimmed.to_string());
        }
    };
    if mode == SecretFileMode::File {
        add(plaintext);
    }
    for line in js_lines(plaintext) {
        add(line);
        if let Some(value) = assigned_value(line) {
            add(&value);
            add(strip_quotes(&value, false));
        } else if mode == SecretFileMode::Structured {
            // Trimmed first, so an indented array item loses its quotes too.
            let item = js_trim(line);
            let item = strip_dash(item);
            add(strip_quotes(item, true));
        }
    }
    out
}

/// JavaScript's `\s`: its white space and line terminators.
fn js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

/// What JavaScript's `.` does not match.
fn js_line_terminator(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

/// `String.prototype.trim`.
fn js_trim(s: &str) -> &str {
    s.trim_matches(js_space)
}

/// `split(/\r?\n/)`: a `\r` goes with the `\n` after it, and only then.
fn js_lines(s: &str) -> Vec<&str> {
    let mut lines: Vec<&str> = s.split('\n').collect();
    let last = lines.len() - 1;
    for line in &mut lines[..last] {
        *line = line.strip_suffix('\r').unwrap_or(line);
    }
    lines
}

/// `replace(/^["']|["']$/g, "")`, or with `trailing_comma`
/// `replace(/^["']|["'],?$/g, "")`: one quote off the start, then one off
/// the end (with the comma after it).
fn strip_quotes(s: &str, trailing_comma: bool) -> &str {
    let quote = |c: char| c == '"' || c == '\'';
    let s = s.strip_prefix(quote).unwrap_or(s);
    if trailing_comma
        && let Some(rest) = s.strip_suffix(',')
        && let Some(rest) = rest.strip_suffix(quote)
    {
        return rest;
    }
    s.strip_suffix(quote).unwrap_or(s)
}

/// `replace(/^-\s+/, "")`.
fn strip_dash(s: &str) -> &str {
    match s.strip_prefix('-') {
        Some(rest) if rest.starts_with(js_space) => rest.trim_start_matches(js_space),
        _ => s,
    }
}

/// The capture of
/// `/^\s*(?:-\s+)?(?:export\s+)?(?:"[^"]*"|'[^']*'|[^:=#\s][^:=#]*?)\s*[:=]\s*(.+?)\s*,?\s*$/`
/// on `line`, or `None` when it does not match. Each loop below is one
/// choice the expression makes, in the order a backtracking engine tries
/// them: greedy ones longest first, lazy ones shortest first, an optional
/// group taken before it is skipped, alternatives left to right. The match
/// is anchored at both ends and has no other capture, so the first way
/// that reaches the end is the one JavaScript reports.
fn assigned_value(line: &str) -> Option<String> {
    let c: Vec<char> = line.chars().collect();
    let n = c.len();
    // The end of a run of `\s` starting at `i`.
    let spaces = |i: usize| {
        let mut j = i;
        while j < n && js_space(c[j]) {
            j += 1;
        }
        j
    };
    // Where `\s*,?\s*$` can match from `q`.
    let tail = |q: usize| {
        let i = spaces(q);
        let i = if i < n && c[i] == ',' {
            spaces(i + 1)
        } else {
            i
        };
        i == n
    };
    // `\s+` after `at`, greedy: where it may end, longest first.
    let some_spaces = |at: usize| -> Vec<usize> {
        let end = spaces(at);
        (at + 1..=end).rev().collect()
    };
    // `(?:<prefix>\s+)?` at `i`: taken (longest first), then skipped.
    let optional = |i: usize, prefix: &str| -> Vec<usize> {
        let p: Vec<char> = prefix.chars().collect();
        let mut out = Vec::new();
        if c.len() >= i + p.len() && c[i..i + p.len()] == p[..] {
            out = some_spaces(i + p.len());
        }
        out.push(i);
        out
    };
    // The key's alternatives at `i`: where each may end, in order.
    let key = |i: usize| -> Vec<usize> {
        let mut out = Vec::new();
        for quote in ['"', '\''] {
            if i < n
                && c[i] == quote
                && let Some(close) = c[i + 1..].iter().position(|&x| x == quote)
            {
                out.push(i + 1 + close + 1);
            }
        }
        let plain = |x: char| !matches!(x, ':' | '=' | '#');
        if i < n && plain(c[i]) && !js_space(c[i]) {
            // `[^:=#]*?`: lazy, shortest first.
            let mut end = i + 1;
            out.push(end);
            while end < n && plain(c[end]) {
                end += 1;
                out.push(end);
            }
        }
        out
    };
    for a in (0..=spaces(0)).rev() {
        for b in optional(a, "-") {
            for d in optional(b, "export") {
                for e in key(d) {
                    for f in (e..=spaces(e)).rev() {
                        if f >= n || !matches!(c[f], ':' | '=') {
                            continue;
                        }
                        for p in (f + 1..=spaces(f + 1)).rev() {
                            // `(.+?)`: lazy, and never across a line terminator.
                            for q in p + 1..=n {
                                if js_line_terminator(c[q - 1]) {
                                    break;
                                }
                                if tail(q) {
                                    return Some(c[p..q].iter().collect());
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(serde::Deserialize)]
    struct Fixture {
        cases: Vec<Case>,
    }

    #[derive(serde::Deserialize)]
    struct Case {
        name: String,
        mode: SecretFileMode,
        plaintext: String,
        values: Vec<String>,
    }

    #[test]
    fn values_match_the_forges_for_every_shared_case() {
        let fixture: Fixture =
            serde_json::from_str(include_str!("../tests/fixtures/secret-values.json")).unwrap();
        assert!(!fixture.cases.is_empty());
        for case in fixture.cases {
            let want: BTreeSet<String> = case.values.iter().cloned().collect();
            assert_eq!(want.len(), case.values.len(), "{}: duplicates", case.name);
            assert_eq!(values_of(case.mode, &case.plaintext), want, "{}", case.name);
        }
    }

    #[test]
    fn the_expression_backtracks_as_javascripts_does() {
        let value = |line: &str| assigned_value(line);
        assert_eq!(value("a: b").as_deref(), Some("b"));
        assert_eq!(value("  - export KEY = \"v\" ,").as_deref(), Some("\"v\""));
        // Nothing after the separator but spaces: the spaces are the value.
        assert_eq!(value("a: ").as_deref(), Some(" "));
        assert_eq!(value("a:"), None);
        // A quoted key may hold the separator.
        assert_eq!(value("\"a:b\": c").as_deref(), Some("c"));
        // The first separator ends an unquoted key.
        assert_eq!(
            value("url: https://x:y@h").as_deref(),
            Some("https://x:y@h")
        );
        assert_eq!(value("# a: b"), None);
        // `-` without a space after it is part of the key.
        assert_eq!(value("-a: b").as_deref(), Some("b"));
        // A lone `\r` ends what `.` can match, and is a space at the end.
        assert_eq!(value("a: b\r").as_deref(), Some("b"));
        assert_eq!(value("a: b\rc"), None);
        assert_eq!(value("a: b,,"), Some("b,".into()));
    }

    #[test]
    fn spaces_lengths_and_quotes_are_javascripts() {
        // U+FEFF is a space to JavaScript; U+0085 is not.
        assert_eq!(js_trim("\u{FEFF} x \u{3000}"), "x");
        assert_eq!(js_trim("\u{85}x"), "\u{85}x");
        assert_eq!(js_lines("a\r\nb\rc\n\r"), ["a", "b\rc", "\r"]);
        assert_eq!(strip_quotes("'", false), "");
        assert_eq!(strip_quotes("\"\"", false), "");
        assert_eq!(strip_quotes("x\"',", true), "x\"");
        assert_eq!(strip_quotes("\",", true), ",");
        assert_eq!(strip_dash("-   x"), "x");
        assert_eq!(strip_dash("-x"), "-x");
        // Four characters outside the Basic Multilingual Plane are eight
        // UTF-16 code units, which is long enough.
        assert_eq!(
            values_of(SecretFileMode::File, "\u{1F511}\u{1F511}\u{1F511}\u{1F511}").len(),
            1
        );
    }
}
