/**
 * Sentence-buffered streaming transform for Waitbox LLM output.
 *
 * Buffers arbitrary token/character deltas from upstream LLM SSE streams and
 * flushes complete sentences (and paragraph/code-block line breaks) while
 * avoiding false splits on decimal numbers (`$1.42`), URLs (`https://...`),
 * file names (`opencode.db`), and common abbreviations (`e.g.`, `i.e.`).
 *
 * Optionally composes with {@link SecretMasker} so every emitted sentence is
 * redacted before leaving the Control Plane.
 */
import { type SecretMasker } from "./masker";

export interface SentenceChunk {
  readonly index: number;
  readonly sentence: string;
  readonly final: boolean;
}

export interface SentenceBufferOptions {
  /** Optional secret masker applied to every flushed sentence. */
  readonly masker?: SecretMasker;
  /** Safety cap: force-flush if a single run-on segment exceeds this many chars without punctuation. */
  readonly maxBufferChars?: number;
}

const ABBREVIATIONS = new Set([
  "e.g.",
  "i.e.",
  "etc.",
  "vs.",
  "mr.",
  "mrs.",
  "ms.",
  "dr.",
  "prof.",
  "inc.",
  "ltd.",
  "sr.",
  "jr.",
  "v.",
  "no.",
]);

function isAbbreviationBoundary(text: string, punctuationIndex: number): boolean {
  let start = punctuationIndex;
  while (start > 0 && !/\s/.test(text[start - 1]!)) {
    start--;
  }
  const token = text
    .slice(start, punctuationIndex + 1)
    .toLowerCase()
    .replace(/^["'`(\[{]+/, "");
  if (ABBREVIATIONS.has(token)) return true;
  // Single-letter initial like "A." or version prefix "v1."
  if (/^[a-z]\.$/.test(token)) return true;
  return false;
}

function isInsideUrlOrIdentifier(text: string, punctuationIndex: number): boolean {
  const prev = punctuationIndex > 0 ? text[punctuationIndex - 1]! : "";
  const next = punctuationIndex + 1 < text.length ? text[punctuationIndex + 1]! : "";
  // Decimal number or version like 1.42 or 2.5
  if (/\d/.test(prev) && /\d/.test(next)) return true;
  // Followed by non-whitespace/non-closing-quote -> domain/filename/path like waitbox.io or src/a.ts
  if (next !== "" && !/[\s"'`)\]}]/.test(next)) return true;
  return false;
}

/**
 * Finds the end index (exclusive) of the next complete sentence in `buffer`,
 * or `-1` if no complete sentence boundary is available yet.
 */
function findNextSentenceEnd(buffer: string, maxBufferChars: number): number {
  let inCodeFence = false;

  for (let i = 0; i < buffer.length; i++) {
    // Track triple-backtick code fences so code blocks flush cleanly on newlines.
    if (buffer.startsWith("```", i)) {
      inCodeFence = !inCodeFence;
      i += 2;
      continue;
    }

    const ch = buffer[i]!;

    // Paragraph break (`\n\n`) always terminates the current sentence/block.
    if (ch === "\n" && buffer[i + 1] === "\n") {
      return i + 2;
    }

    // Inside a code fence, flush on each line break once we have non-empty content.
    if (inCodeFence && ch === "\n" && i > 0) {
      return i + 1;
    }

    if (ch === "." || ch === "!" || ch === "?") {
      // Consume consecutive terminal punctuation (e.g., `...` or `?!`).
      let end = i;
      while (
        end + 1 < buffer.length &&
        (buffer[end + 1] === "." || buffer[end + 1] === "!" || buffer[end + 1] === "?")
      ) {
        end++;
      }
      // Consume optional closing quotes/brackets immediately following punctuation.
      let closeEnd = end;
      while (closeEnd + 1 < buffer.length && /["'`)\]}]/.test(buffer[closeEnd + 1]!)) {
        closeEnd++;
      }

      const after = buffer[closeEnd + 1];
      // Require whitespace or newline after the boundary so we know the token ended.
      if (after === undefined) {
        i = closeEnd;
        continue;
      }
      if (!/\s/.test(after)) {
        i = closeEnd;
        continue;
      }
      if (
        ch === "." &&
        end === i &&
        (isInsideUrlOrIdentifier(buffer, i) || isAbbreviationBoundary(buffer, i))
      ) {
        i = closeEnd;
        continue;
      }

      // Include the single trailing space/newline delimiter so concatenation reproduces exact text.
      return closeEnd + 2;
    }
  }

  // Guard against unbounded memory on punctuation-free streams (e.g., huge logs or CSV).
  if (buffer.length >= maxBufferChars) {
    const splitAt = buffer.lastIndexOf("\n", maxBufferChars);
    if (splitAt > 0) return splitAt + 1;
    const spaceAt = buffer.lastIndexOf(" ", maxBufferChars);
    if (spaceAt > 0) return spaceAt + 1;
    return maxBufferChars;
  }

  return -1;
}

export interface SentenceStreamBuffer {
  /** Feeds a token/text delta and returns 0..N completed sentences. */
  push(delta: string): SentenceChunk[];
  /** Flushes any trailing partial sentence at stream completion. */
  flush(): SentenceChunk[];
}

export function createSentenceStreamBuffer(
  options: SentenceBufferOptions = {},
): SentenceStreamBuffer {
  const maxBufferChars = Math.max(128, options.maxBufferChars ?? 4096);
  const masker = options.masker;
  let buffer = "";
  let nextIndex = 0;

  const emit = (raw: string, final: boolean): SentenceChunk | null => {
    const cleaned = masker ? masker.mask(raw) : raw;
    if (cleaned.length === 0) return null;
    return { index: nextIndex++, sentence: cleaned, final };
  };

  return {
    push(delta: string): SentenceChunk[] {
      if (!delta) return [];
      buffer += delta;
      const out: SentenceChunk[] = [];
      for (;;) {
        const end = findNextSentenceEnd(buffer, maxBufferChars);
        if (end <= 0) break;
        const segment = buffer.slice(0, end);
        buffer = buffer.slice(end);
        const chunk = emit(segment, false);
        if (chunk) out.push(chunk);
      }
      return out;
    },
    flush(): SentenceChunk[] {
      const remaining = buffer;
      buffer = "";
      if (!remaining) return [];
      const chunk = emit(remaining, true);
      return chunk ? [chunk] : [];
    },
  };
}

/**
 * Web Standards `TransformStream` that turns a stream of raw LLM text deltas
 * into a stream of sentence-buffered {@link SentenceChunk} objects.
 */
export function createSentenceTransformStream(
  options: SentenceBufferOptions = {},
): TransformStream<string, SentenceChunk> {
  const sentenceBuffer = createSentenceStreamBuffer(options);
  return new TransformStream<string, SentenceChunk>({
    transform(chunk, controller) {
      for (const sentence of sentenceBuffer.push(chunk)) {
        controller.enqueue(sentence);
      }
    },
    flush(controller) {
      for (const sentence of sentenceBuffer.flush()) {
        controller.enqueue(sentence);
      }
    },
  });
}
