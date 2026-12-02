/**
 * A command's output as the chat's container reads it: the end kept for the
 * model's answer, and what arrives passed on in bounded pieces for the
 * person to watch. Pure, so it is tested without a container.
 */

/** Receives a command's output while it runs, a piece at a time. */
export type OutputListener = (piece: string) => unknown;

/** How often output goes to a listener, at most. */
export const OUTPUT_FLUSH_MS = 250;
/** The most one piece for a listener carries: a command that floods keeps its latest. */
export const OUTPUT_PIECE_CHARS = 8_000;
/** What stands where a flood was cut, so the reader knows lines are missing. */
export const OUTPUT_SKIPPED = "\n[… output skipped …]\n";

/**
 * Reads a command's output: keeps its last `keep` characters and its size,
 * and hands what arrives to `listener` at most every {@link OUTPUT_FLUSH_MS},
 * each piece at most {@link OUTPUT_PIECE_CHARS}. A listener that fails (the
 * person went away) is ignored; the command runs on.
 */
export const readOutput = async (
  stream: ReadableStream<Uint8Array>,
  keep: number,
  listener: OutputListener | undefined,
): Promise<{ readonly output: string; readonly bytes: number }> => {
  const utf8 = new TextDecoder();
  let tail = "";
  let bytes = 0;
  let unsent = "";
  let skipped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let sending: Promise<unknown> = Promise.resolve();
  const flush = () => {
    timer = null;
    if (unsent === "" || !listener) return;
    const piece = skipped ? `${OUTPUT_SKIPPED}${unsent}` : unsent;
    unsent = "";
    skipped = false;
    // One at a time, in order.
    sending = sending.then(() => listener(piece)).catch(() => undefined);
  };
  const take = (text: string) => {
    if (text === "") return;
    tail = (tail + text).slice(-keep);
    if (!listener) return;
    unsent += text;
    if (unsent.length > OUTPUT_PIECE_CHARS) {
      unsent = unsent.slice(-OUTPUT_PIECE_CHARS);
      skipped = true;
    }
    timer ??= setTimeout(flush, OUTPUT_FLUSH_MS);
  };
  const reader = stream.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      take(utf8.decode(value, { stream: true }));
    }
    take(utf8.decode());
  } finally {
    if (timer !== null) clearTimeout(timer);
    flush();
    await sending;
  }
  return { output: tail, bytes };
};
