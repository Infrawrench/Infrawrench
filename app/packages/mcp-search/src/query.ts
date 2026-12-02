// The query language, in the spirit of the operators search engines grew
// in the late 90s:
//
//   github issues              free text (AI Search, hybrid)
//   "pull request"             a phrase, kept together
//   tool:create_issue          servers with a tool of that name (prefix match)
//   param:repository           servers with a tool taking that parameter
//   site:cloudflare.com        servers on that host or domain
//   transport:sse              streamable-http | sse
//   auth:no                    yes / no: whether it needs sign-in
//   is:new  is:up              first seen in the last 14 days / answering now
//   -word                      leave out results mentioning it

export interface Query {
  raw: string;
  text: string;
  /** Words and phrases to highlight, lower-cased. */
  terms: string[];
  tools: string[];
  params: string[];
  sites: string[];
  transport: "streamable-http" | "sse" | null;
  auth: boolean | null;
  isNew: boolean;
  isUp: boolean;
  exclude: string[];
}

const MAX_QUERY = 300;
const MAX_PER_OPERATOR = 5;

function tokens(raw: string): string[] {
  const out: string[] = [];
  const re = /(-?[a-z]+:"[^"]*"|-?"[^"]*"|\S+)/gi;
  for (const m of raw.matchAll(re)) out.push(m[0]);
  return out;
}

const unquote = (v: string) => v.replace(/^"|"$/g, "").trim();
/** Operator values are identifiers or hostnames; nothing else gets through. */
const clean = (v: string) =>
  unquote(v)
    .replace(/[^\p{L}\p{N}_.\-/[\] ]/gu, "")
    .slice(0, 100);

export function parseQuery(input: string): Query {
  const raw = input.replace(/\s+/g, " ").trim().slice(0, MAX_QUERY);
  const q: Query = {
    raw,
    text: "",
    terms: [],
    tools: [],
    params: [],
    sites: [],
    transport: null,
    auth: null,
    isNew: false,
    isUp: false,
    exclude: [],
  };
  const text: string[] = [];
  const push = (list: string[], value: string) => {
    const v = clean(value);
    if (v && list.length < MAX_PER_OPERATOR && !list.includes(v)) list.push(v);
  };
  for (const token of tokens(raw)) {
    const op = /^([a-z]+):(.+)$/i.exec(token);
    const name = op?.[1]?.toLowerCase();
    const value = op?.[2] ?? "";
    switch (name) {
      case "tool":
        push(q.tools, value);
        continue;
      case "param":
      case "parameter":
      case "arg":
        push(q.params, value);
        continue;
      case "site":
      case "host":
        push(
          q.sites,
          value
            .toLowerCase()
            .replace(/^https?:\/\//, "")
            .replace(/\/.*$/, ""),
        );
        continue;
      case "transport": {
        const v = value.toLowerCase();
        if (v === "sse") q.transport = "sse";
        else if (v === "http" || v === "streamable-http" || v === "streamable")
          q.transport = "streamable-http";
        continue;
      }
      case "auth":
        q.auth = /^(yes|true|required|oauth|1)$/i.test(value)
          ? true
          : /^(no|false|none|0)$/i.test(value)
            ? false
            : null;
        continue;
      case "is":
        if (/^new$/i.test(value)) q.isNew = true;
        if (/^(up|online|alive)$/i.test(value)) q.isUp = true;
        continue;
      default:
        break;
    }
    if (token.startsWith("-") && token.length > 1) {
      push(q.exclude, token.slice(1).toLowerCase());
      continue;
    }
    const word = unquote(token);
    if (word) {
      text.push(token.startsWith('"') ? `"${word}"` : word);
      q.terms.push(word.toLowerCase());
    }
  }
  q.text = text.join(" ");
  for (const t of [...q.tools, ...q.params]) q.terms.push(t.toLowerCase());
  return q;
}

export const hasFilters = (q: Query) =>
  q.tools.length > 0 ||
  q.params.length > 0 ||
  q.sites.length > 0 ||
  q.transport !== null ||
  q.auth !== null ||
  q.isNew ||
  q.isUp;

export const isEmpty = (q: Query) => !q.text && !hasFilters(q);
