/**
 * Reading a stream ahead of its reader, so that what produces it and what
 * consumes it can each start without the other: the chat's container
 * (`./sandbox-do.ts`) reads the commit's archive while the container starts.
 */

/**
 * Archive bytes read ahead while the container starts. Building the archive
 * and starting the container each take seconds, and `tar` asks for the first
 * byte only once the container is up: read ahead, the two overlap. Objects
 * of a class can share an isolate's 128 MB, so this is a share of it, and
 * an archive past it waits for `tar`.
 */
export const READ_AHEAD_BYTES = 32 * 1024 * 1024;

/**
 * `source`, read ahead of whoever reads the stream returned, at most
 * `limit` bytes. Reading starts at once.
 */
export function readAhead(
  source: ReadableStream<Uint8Array>,
  limit: number,
): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  const queue: Uint8Array[] = [];
  let queued = 0;
  let done = false;
  let failure: { readonly error: unknown } | null = null;
  let wakeReader: (() => void) | null = null;
  let wakeSource: (() => void) | null = null;
  const wake = (which: "reader" | "source"): void => {
    const resume = which === "reader" ? wakeReader : wakeSource;
    if (which === "reader") wakeReader = null;
    else wakeSource = null;
    resume?.();
  };
  void (async () => {
    try {
      for (;;) {
        while (queued >= limit && !done) await new Promise<void>((r) => (wakeSource = r));
        if (done) return;
        const next = await reader.read();
        if (next.done) break;
        queue.push(next.value);
        queued += next.value.byteLength;
        wake("reader");
      }
    } catch (error) {
      failure = { error };
    }
    done = true;
    wake("reader");
  })();
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        while (queue.length === 0 && !done) await new Promise<void>((r) => (wakeReader = r));
        const chunk = queue.shift();
        if (chunk) {
          queued -= chunk.byteLength;
          wake("source");
          controller.enqueue(chunk);
        } else if (failure) controller.error(failure.error);
        else controller.close();
      },
      async cancel(reason) {
        done = true;
        queue.length = 0;
        wake("source");
        await reader.cancel(reason);
      },
      // No queue of its own: what is held ahead is `queue`, and `limit` is all of it.
    },
    { highWaterMark: 0 },
  );
}
