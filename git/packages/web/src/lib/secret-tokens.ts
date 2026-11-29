/**
 * The values of a structured secret file's skeleton. A committed YAML or
 * JSON secret file keeps its keys and comments and has each scalar value
 * replaced by a double-quoted token, `"iwsecret:1:<64 hex>"` (client-core's
 * `git-secret-files.ts`). The site draws each token as a masked chip; the
 * text itself is never changed, only how it is shown. A revealed file can
 * still hold tokens (values the store does not have), so the same rule
 * applies to plaintext.
 */

const TOKEN = /"iwsecret:1:[0-9a-f]{64}"/g;
const ANY_TOKEN = /"iwsecret:1:[0-9a-f]{64}"/;

/** What a token is written as where the site cannot draw a chip (the branch page's diff). */
export const SECRET_MASK = '"••••••"';

export interface SecretPart {
  readonly text: string;
  /** The part is one token, quotes included. */
  readonly secret: boolean;
}

export const hasSecretTokens = (text: string): boolean => ANY_TOKEN.test(text);

/** Where each token is in `text`, as `[start, end)`. */
export function secretRanges(text: string): Array<readonly [number, number]> {
  const ranges: Array<readonly [number, number]> = [];
  for (const match of text.matchAll(TOKEN)) {
    ranges.push([match.index, match.index + match[0].length]);
  }
  return ranges;
}

/** `text` as runs of ordinary text and single tokens. */
export function splitSecretTokens(text: string): SecretPart[] {
  const parts: SecretPart[] = [];
  let last = 0;
  for (const [start, end] of secretRanges(text)) {
    if (start > last) parts.push({ text: text.slice(last, start), secret: false });
    parts.push({ text: text.slice(start, end), secret: true });
    last = end;
  }
  if (last < text.length || parts.length === 0) {
    parts.push({ text: text.slice(last), secret: false });
  }
  return parts;
}

/** `text` with every token written as {@link SECRET_MASK}. */
export const maskSecretTokens = (text: string): string =>
  hasSecretTokens(text) ? text.replace(TOKEN, SECRET_MASK) : text;

export type MaskedPiece<T> =
  { readonly kind: "text"; readonly token: T } | { readonly kind: "secret"; readonly at: number };

/**
 * A highlighted line's tokens with each secret token cut out and put in as
 * one `secret` piece, wherever the highlighter split it (a string's quotes
 * are often tokens of their own). What is left of a token keeps its colour.
 */
export function maskTokenized<T extends { readonly content: string }>(
  tokens: ReadonlyArray<T>,
): Array<MaskedPiece<T>> {
  const ranges = secretRanges(tokens.map((token) => token.content).join(""));
  if (ranges.length === 0) return tokens.map((token) => ({ kind: "text", token }));
  const pieces: Array<MaskedPiece<T>> = [];
  let offset = 0;
  let next = 0;
  for (const token of tokens) {
    const start = offset;
    const end = offset + token.content.length;
    offset = end;
    let cursor = start;
    while (cursor < end) {
      const range = ranges[next];
      if (range === undefined || range[0] >= end) {
        pieces.push({
          kind: "text",
          token: { ...token, content: token.content.slice(cursor - start) },
        });
        break;
      }
      if (range[0] > cursor) {
        pieces.push({
          kind: "text",
          token: { ...token, content: token.content.slice(cursor - start, range[0] - start) },
        });
        cursor = range[0];
      }
      // Inside a token: the chip goes where it starts, and nothing of it is drawn.
      if (cursor === range[0]) pieces.push({ kind: "secret", at: range[0] });
      if (range[1] <= end) {
        cursor = range[1];
        next++;
      } else {
        cursor = end;
      }
    }
  }
  return pieces;
}
