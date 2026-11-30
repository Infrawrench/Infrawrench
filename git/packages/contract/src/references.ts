/**
 * `#12` in a text names thread 12 of the same repository: an issue or a
 * branch's page, which share one sequence. The worker reads these rules to
 * note a mention on the thread named and to close the issues a merge closes;
 * the UI reads the same rules to draw each one as a link, so what is linked
 * is what was noted. Plain functions, no `Schema`, so the UI's first download
 * can import them.
 */

/**
 * `#12` with nothing that makes it part of a word before it: not `page#6`, not
 * the `a/b#7` of an address or the `&#8;` of an HTML entity.
 */
const REFERENCE = /(?:^|[^\w&/])#(\d{1,9})\b/g;

/** `Fixes #12`, `closes: #3`, `resolved #7`. */
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d{1,9})\b/gi;

/** The most threads one text notes a mention on. */
export const MENTION_LIMIT = 20;

/** One `#12` in a text: where its `#` is and how long it is. */
export interface ThreadReferenceMatch {
  readonly index: number;
  readonly length: number;
  readonly number: number;
}

/** Every `#12` in a text, in order, repeats included. */
export const findThreadReferences = (text: string): ThreadReferenceMatch[] => {
  const found: ThreadReferenceMatch[] = [];
  for (const match of text.matchAll(REFERENCE)) {
    const digits = match[1]!;
    const length = digits.length + 1;
    found.push({
      index: match.index + match[0].length - length,
      length,
      number: Number(digits),
    });
  }
  return found;
};

/** The threads a text mentions, as numbers, without repeats and capped. */
export const mentionedNumbers = (text: string, limit = MENTION_LIMIT): number[] => {
  const found = new Set<number>();
  for (const match of findThreadReferences(text)) {
    if (found.size >= limit) break;
    found.add(match.number);
  }
  return [...found];
};

/**
 * The issues a text closes: in a commit's message when it reaches the
 * default branch, in a branch page's description when the page merges into
 * it. Without repeats and capped.
 */
export const closingNumbers = (text: string, limit = MENTION_LIMIT): number[] => {
  const found = new Set<number>();
  for (const match of text.matchAll(CLOSING)) {
    if (found.size >= limit) break;
    found.add(Number(match[1]));
  }
  return [...found];
};
