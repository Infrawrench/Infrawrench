import { describe, expect, it, vi } from "vitest";
import { OUTPUT_PIECE_CHARS, OUTPUT_SKIPPED, readOutput } from "../output";

const encoder = new TextEncoder();

/** A stream that gives `pieces` one after another, waiting `gapMs` between them. */
const streamOf = (pieces: ReadonlyArray<string | Uint8Array>, gapMs = 0) =>
  new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const piece of pieces) {
        if (gapMs > 0) await new Promise((resolve) => setTimeout(resolve, gapMs));
        controller.enqueue(typeof piece === "string" ? encoder.encode(piece) : piece);
      }
      controller.close();
    },
  });

describe("readOutput", () => {
  it("keeps the end of the output and counts all of it", async () => {
    const result = await readOutput(streamOf(["abc", "def", "ghi"]), 4, undefined);
    expect(result).toEqual({ output: "fghi", bytes: 9 });
  });

  it("hands the listener everything, in order, in few pieces", async () => {
    const pieces: string[] = [];
    await readOutput(streamOf(["one\n", "two\n", "three\n"]), 100, (piece) => {
      pieces.push(piece);
    });
    expect(pieces.join("")).toBe("one\ntwo\nthree\n");
    // Arriving together, they go together.
    expect(pieces).toHaveLength(1);
  });

  it("passes output on while the command is still running", async () => {
    const seen: Array<{ piece: string; finished: boolean }> = [];
    let finished = false;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encoder.encode("first\n"));
        await new Promise((resolve) => setTimeout(resolve, 600));
        controller.enqueue(encoder.encode("second\n"));
        finished = true;
        controller.close();
      },
    });
    await readOutput(stream, 100, (piece) => {
      seen.push({ piece, finished });
    });
    expect(seen).toEqual([
      { piece: "first\n", finished: false },
      { piece: "second\n", finished: true },
    ]);
  });

  it("sends only the latest of a flood, saying lines were skipped", async () => {
    const pieces: string[] = [];
    const flood = "x".repeat(OUTPUT_PIECE_CHARS * 3);
    const result = await readOutput(streamOf([flood, "end\n"]), 10, (piece) => {
      pieces.push(piece);
    });
    expect(pieces).toHaveLength(1);
    expect(pieces[0]!.startsWith(OUTPUT_SKIPPED)).toBe(true);
    expect(pieces[0]!.endsWith("xend\n")).toBe(true);
    expect(pieces[0]!.length).toBe(OUTPUT_SKIPPED.length + OUTPUT_PIECE_CHARS);
    expect(result.bytes).toBe(flood.length + 4);
  });

  it("decodes a character split across reads", async () => {
    const bytes = encoder.encode("é✓");
    const result = await readOutput(
      streamOf([bytes.slice(0, 1), bytes.slice(1, 3), bytes.slice(3)]),
      100,
      undefined,
    );
    expect(result.output).toBe("é✓");
  });

  it("carries on when the listener fails", async () => {
    const listener = vi.fn(() => {
      throw new Error("the person went away");
    });
    const result = await readOutput(streamOf(["a", "b"], 300), 100, listener);
    expect(result.output).toBe("ab");
    expect(listener).toHaveBeenCalled();
  });
});
