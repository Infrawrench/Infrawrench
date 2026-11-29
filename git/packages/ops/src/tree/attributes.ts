/**
 * `.gitattributes`, as Git reads them (`gitattributes(5)`), without Git: what
 * the forge needs to know which paths of a commit are marked secret
 * (`filter=iwsecret`).
 *
 * - A line is a pattern and attributes: `attr` sets one, `-attr` unsets it,
 *   `!attr` makes it unspecified again, `attr=value` gives it a value.
 *   Blank lines and lines starting with `#` say nothing. A pattern may be
 *   C-quoted (`"with space.txt"`).
 * - A pattern without a slash (one at its end aside) matches a file's name
 *   at any depth below the `.gitattributes` it is in; one with a slash is
 *   matched against the path from that directory, with `*` and `?` stopping
 *   at slashes and `**` crossing them, as Git's wildmatch does. A pattern
 *   ending in a slash matches only directories, so no file. Negative
 *   patterns (`!pattern`) are not allowed by Git, which ignores them.
 * - A deeper `.gitattributes` overrides a shallower one, and within one file
 *   a later line overrides an earlier one, per attribute.
 * - Macros (`[attr]name attrs...`) are honoured only in the top-level file,
 *   as Git does, and `binary` is the built-in `-diff -merge -text`.
 *
 * Pure: text in, answers out. The tests compare it with `git check-attr`.
 */

/** An attribute's state: set, unset, a value, or (absent) unspecified. */
export type AttributeValue = true | false | string;

interface Assignment {
  readonly name: string;
  /** `null` is `!name`: back to unspecified. */
  readonly value: AttributeValue | null;
}

interface Rule {
  readonly matches: (path: string) => boolean;
  readonly assignments: readonly Assignment[];
}

/** A parsed `.gitattributes` and the directory it is in (`""` for the root). */
export interface AttributesFile {
  readonly dir: string;
  readonly rules: readonly Rule[];
  /** Macros it defines; only the root's count. */
  readonly macros: ReadonlyMap<string, readonly Assignment[]>;
}

const BUILTIN_MACROS = new Map<string, readonly Assignment[]>([
  [
    "binary",
    [
      { name: "diff", value: false },
      { name: "merge", value: false },
      { name: "text", value: false },
    ],
  ],
]);

const MAX_LINE = 2048;
const MAX_LINES = 10_000;

/** A C-quoted pattern (`"a\tb"`), or null when the quoting is not closed. */
function unquote(line: string): { pattern: string; rest: string } | null {
  let out = "";
  let at = 1;
  while (at < line.length) {
    const c = line[at]!;
    if (c === '"') return { pattern: out, rest: line.slice(at + 1) };
    if (c === "\\") {
      const next = line[at + 1];
      const escapes: Record<string, string> = {
        n: "\n",
        t: "\t",
        r: "\r",
        '"': '"',
        "\\": "\\",
        a: "\x07",
        b: "\b",
        f: "\f",
        v: "\v",
      };
      if (next !== undefined && escapes[next] !== undefined) {
        out += escapes[next];
        at += 2;
        continue;
      }
      const octal = /^[0-7]{3}/.exec(line.slice(at + 1));
      if (octal) {
        out += String.fromCharCode(parseInt(octal[0], 8));
        at += 4;
        continue;
      }
      return null;
    }
    out += c;
    at++;
  }
  return null;
}

function parseAssignments(words: readonly string[]): Assignment[] {
  const out: Assignment[] = [];
  for (const word of words) {
    if (word === "") continue;
    if (word.startsWith("-")) out.push({ name: word.slice(1), value: false });
    else if (word.startsWith("!")) out.push({ name: word.slice(1), value: null });
    else {
      const eq = word.indexOf("=");
      out.push(
        eq < 0
          ? { name: word, value: true }
          : { name: word.slice(0, eq), value: word.slice(eq + 1) },
      );
    }
  }
  return out.filter((assignment) => /^[A-Za-z0-9_.-][A-Za-z0-9_.-]*$/.test(assignment.name));
}

/**
 * Git's wildmatch with `WM_PATHNAME`, as a regular expression: `*` and `?`
 * never match `/`, `**` between slashes (or at either end) crosses them.
 */
export function wildmatchRegExp(pattern: string): RegExp {
  let source = "";
  let at = 0;
  while (at < pattern.length) {
    const c = pattern[at]!;
    if (c === "*") {
      if (pattern[at + 1] === "*") {
        const before = at === 0 || pattern[at - 1] === "/";
        let end = at + 2;
        while (pattern[end] === "*") end++;
        const after = end === pattern.length || pattern[end] === "/";
        if (before && after) {
          if (end === pattern.length) {
            // `x/**`: everything inside; `**` alone: everything.
            source += ".*";
            at = end;
          } else {
            // `**/` : zero or more directories.
            source += "(?:.*/)?";
            at = end + 1;
          }
          continue;
        }
        // `**` elsewhere is an ordinary `*`.
        source += "[^/]*";
        at = end;
        continue;
      }
      source += "[^/]*";
      at++;
      continue;
    }
    if (c === "?") {
      source += "[^/]";
      at++;
      continue;
    }
    if (c === "[") {
      const parsed = bracket(pattern, at);
      if (parsed) {
        source += parsed.source;
        at = parsed.end;
        continue;
      }
      // An unclosed bracket matches nothing, as in Git.
      return /(?!)/;
    }
    if (c === "\\" && at + 1 < pattern.length) {
      source += escapeRe(pattern[at + 1]!);
      at += 2;
      continue;
    }
    source += escapeRe(c);
    at++;
  }
  return new RegExp(`^${source}$`, "su");
}

const CLASSES: Record<string, string> = {
  alnum: "A-Za-z0-9",
  alpha: "A-Za-z",
  blank: " \\t",
  cntrl: "\\x00-\\x1f\\x7f",
  digit: "0-9",
  graph: "\\x21-\\x7e",
  lower: "a-z",
  print: "\\x20-\\x7e",
  punct: "!-\\/:-@\\[-`{-~",
  space: " \\t\\n\\r\\f\\v",
  upper: "A-Z",
  xdigit: "0-9A-Fa-f",
};

function bracket(pattern: string, start: number): { source: string; end: number } | null {
  let at = start + 1;
  let negate = false;
  if (pattern[at] === "!" || pattern[at] === "^") {
    negate = true;
    at++;
  }
  let body = "";
  let first = true;
  while (at < pattern.length) {
    const c = pattern[at]!;
    if (c === "]" && !first) {
      // A bracket never matches a slash under WM_PATHNAME.
      return { source: negate ? `[^/${body}]` : `(?!/)[${body}]`, end: at + 1 };
    }
    first = false;
    if (c === "[" && pattern[at + 1] === ":") {
      const close = pattern.indexOf(":]", at + 2);
      const name = close < 0 ? "" : pattern.slice(at + 2, close);
      if (close >= 0 && CLASSES[name] !== undefined) {
        body += CLASSES[name];
        at = close + 2;
        continue;
      }
      return null;
    }
    if (c === "\\") {
      const next = pattern[at + 1];
      if (next === undefined) return null;
      body += `\\${next}`;
      at += 2;
      continue;
    }
    if (pattern[at + 1] === "-" && pattern[at + 2] !== undefined && pattern[at + 2] !== "]") {
      body += `${escapeClass(c)}-${escapeClass(pattern[at + 2]!)}`;
      at += 3;
      continue;
    }
    body += escapeClass(c);
    at++;
  }
  return null;
}

const escapeRe = (c: string): string => c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const escapeClass = (c: string): string => c.replace(/[\]\\^-]/g, "\\$&");

/** Parses one `.gitattributes`. `root` says whether its macros count. */
export function parseAttributes(
  dir: string,
  text: string,
  options: { readonly root?: boolean } = {},
): AttributesFile {
  const rules: Rule[] = [];
  const macros = new Map<string, readonly Assignment[]>();
  const lines = text.split("\n").slice(0, MAX_LINES);
  for (const raw of lines) {
    const line = raw.replace(/\r$/, "").replace(/^[ \t]+/, "");
    if (line === "" || line.startsWith("#") || line.length > MAX_LINE) continue;
    let pattern: string;
    let rest: string;
    if (line.startsWith('"')) {
      const quoted = unquote(line);
      if (!quoted) continue;
      ({ pattern, rest } = quoted);
    } else {
      const space = line.search(/[ \t]/);
      pattern = space < 0 ? line : line.slice(0, space);
      rest = space < 0 ? "" : line.slice(space);
    }
    const assignments = parseAssignments(rest.split(/[ \t]+/));
    if (pattern.startsWith("[attr]")) {
      if (options.root) macros.set(pattern.slice("[attr]".length), assignments);
      continue;
    }
    if (pattern.startsWith("!") || pattern === "") continue;
    rules.push({ matches: matcherFor(pattern), assignments });
  }
  return { dir, rules, macros };
}

function matcherFor(pattern: string): (path: string) => boolean {
  // A directory-only pattern names no file.
  if (pattern.endsWith("/")) return () => false;
  const anchored = pattern.includes("/");
  const body = pattern.startsWith("/") ? pattern.slice(1) : pattern;
  const re = wildmatchRegExp(body);
  if (anchored) return (path) => re.test(path);
  return (path) => re.test(path.slice(path.lastIndexOf("/") + 1));
}

/**
 * The attributes of a file, from the `.gitattributes` along its path (any
 * order: they are sorted by depth here). `path` is from the root.
 */
export function attributesOf(
  path: string,
  files: readonly AttributesFile[],
): Map<string, AttributeValue> {
  const macros = new Map(BUILTIN_MACROS);
  const root = files.find((file) => file.dir === "");
  for (const [name, value] of root?.macros ?? []) macros.set(name, value);
  const applicable = files
    .filter((file) => file.dir === "" || path.startsWith(`${file.dir}/`))
    .sort((a, b) => depth(a.dir) - depth(b.dir));
  const out = new Map<string, AttributeValue | null>();
  const assign = (assignment: Assignment, seen: Set<string>): void => {
    const macro = macros.get(assignment.name);
    if (macro && assignment.value === true && !seen.has(assignment.name)) {
      // A macro sets itself too, then what it stands for.
      out.set(assignment.name, true);
      const next = new Set(seen).add(assignment.name);
      for (const inner of macro) assign(inner, next);
      return;
    }
    out.set(assignment.name, assignment.value);
  };
  for (const file of applicable) {
    const relative = file.dir === "" ? path : path.slice(file.dir.length + 1);
    for (const rule of file.rules) {
      if (rule.matches(relative))
        for (const assignment of rule.assignments) assign(assignment, new Set());
    }
  }
  const result = new Map<string, AttributeValue>();
  for (const [name, value] of out) if (value !== null) result.set(name, value);
  return result;
}

const depth = (dir: string): number => (dir === "" ? 0 : dir.split("/").length);

/** The directories whose `.gitattributes` can say something about `path`: the root first. */
export function attributeDirsOf(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  const dirs = [""];
  for (let i = 1; i <= parts.length; i++) dirs.push(parts.slice(0, i).join("/"));
  return dirs;
}
