import { describe, expect, it } from "vitest";
import { readAhead } from "../read-ahead";

/** A source of `count` chunks of `size` bytes, counting what has been read of it. */
function source(count: number, size: number, fail = false) {
  const state = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (state.pulled === count) {
          if (fail) controller.error(new Error("source failed"));
          else controller.close();
          return;
        }
        controller.enqueue(new Uint8Array(size).fill(state.pulled++ % 256));
      },
      cancel() {
        state.cancelled = true;
      },
      // Pulled only when read, so what was pulled is what was read.
    },
    { highWaterMark: 0 },
  );
  return { stream, state };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

async function drain(stream: ReadableStream<Uint8Array>): Promise<Uint8Array[]> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) chunks.push(chunk);
  return chunks;
}

describe("readAhead", () => {
  it("reads the source before anything reads it, up to the limit", async () => {
    const { stream, state } = source(100, 1000);
    const ahead = readAhead(stream, 10_000);
    await settle();
    // Ten chunks fill the limit; the one that crosses it is the last read.
    expect(state.pulled).toBe(10);
    const chunks = await drain(ahead);
    expect(chunks).toHaveLength(100);
    expect(chunks.map((chunk) => chunk[0])).toEqual([...Array(100).keys()]);
    expect(state.pulled).toBe(100);
  });

  it("reads a source shorter than the limit to its end at once", async () => {
    const { stream, state } = source(3, 10);
    const ahead = readAhead(stream, 1_000_000);
    await settle();
    expect(state.pulled).toBe(3);
    expect((await drain(ahead)).length).toBe(3);
  });

  it("passes the source's failure on after what came before it", async () => {
    const { stream } = source(2, 10, true);
    const reader = readAhead(stream, 1_000_000).getReader();
    expect((await reader.read()).value?.length).toBe(10);
    expect((await reader.read()).value?.length).toBe(10);
    await expect(reader.read()).rejects.toThrow("source failed");
  });

  it("cancels the source when it is cancelled, and stops reading it", async () => {
    const { stream, state } = source(100, 1000);
    const ahead = readAhead(stream, 5_000);
    await settle();
    await ahead.cancel("done");
    await settle();
    expect(state.cancelled).toBe(true);
    expect(state.pulled).toBe(5);
  });
});
