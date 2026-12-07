// @vitest-environment node
import { CHAT_MESSAGE_MAX_CHARS, type ChatTurnEvent } from "@infrawrench/git-contract";
import { describe, expect, it } from "vitest";
import { MESSAGE_MAX_CHARS, lineSplitter, parseTurnEvent, readTurnStream } from "../turn";

/** A stream that hands out `bytes` cut at each of `cuts`. */
function streamOf(bytes: Uint8Array, cuts: ReadonlyArray<number>): ReadableStream<Uint8Array> {
  const pieces: Uint8Array[] = [];
  let start = 0;
  for (const cut of [...cuts, bytes.length]) {
    pieces.push(bytes.slice(start, cut));
    start = cut;
  }
  return new ReadableStream({
    pull(controller) {
      const next = pieces.shift();
      if (next === undefined) controller.close();
      else controller.enqueue(next);
    },
  });
}

const events: ChatTurnEvent[] = [
  { type: "text", delta: "Grüße, " },
  { type: "text", delta: "the VPC is in `modules/network` ✓" },
  {
    type: "tool",
    id: "toolu_1",
    name: "read_file",
    title: "Read a file",
    input: '{"path":"main.tf"}',
    acts: false,
  },
  { type: "tool_result", id: "toolu_1", state: "ok", summary: "resource" },
  { type: "done", status: "idle", costMicros: 1200 },
];

const ndjson = new TextEncoder().encode(
  events.map((event) => `${JSON.stringify(event)}\n`).join(""),
);

async function read(stream: ReadableStream<Uint8Array>): Promise<ChatTurnEvent[]> {
  const seen: ChatTurnEvent[] = [];
  await readTurnStream(stream, (event) => seen.push(event));
  return seen;
}

describe("reading a turn", () => {
  it("reads every event whole, wherever the network cut the bytes", async () => {
    // Every single cut point, including inside a line and inside a multi-byte character.
    for (let cut = 1; cut < ndjson.length; cut += 1) {
      expect(await read(streamOf(ndjson, [cut]))).toEqual(events);
    }
  });

  it("reads a stream that arrives a byte at a time", async () => {
    const cuts = Array.from({ length: ndjson.length - 1 }, (_, index) => index + 1);
    expect(await read(streamOf(ndjson, cuts))).toEqual(events);
  });

  it("reads a last line with no newline after it", async () => {
    const text = new TextEncoder().encode(
      '{"type":"text","delta":"a"}\n{"type":"error","message":"x"}',
    );
    expect(await read(streamOf(text, [5, 30]))).toEqual([
      { type: "text", delta: "a" },
      { type: "error", message: "x" },
    ]);
  });

  it("skips blank lines, lines that are not JSON and events it does not know", () => {
    expect(parseTurnEvent("")).toBeNull();
    expect(parseTurnEvent("   ")).toBeNull();
    expect(parseTurnEvent("{not json")).toBeNull();
    expect(parseTurnEvent('{"type":"thinking","text":"..."}')).toBeNull();
    expect(parseTurnEvent("42")).toBeNull();
    expect(parseTurnEvent('{"type":"tool_output","id":"t1","chunk":"ok\\n"}')).toEqual({
      type: "tool_output",
      id: "t1",
      chunk: "ok\n",
    });
    expect(parseTurnEvent('{"type":"container","running":true}')).toEqual({
      type: "container",
      running: true,
    });
    expect(parseTurnEvent('{"type":"autonomy","autonomy":"ask","reason":"Over"}')).toEqual({
      type: "autonomy",
      autonomy: "ask",
      reason: "Over",
    });
  });

  it("splits text into lines as the pieces complete them", () => {
    const lines = lineSplitter();
    expect(lines.push("a")).toEqual([]);
    expect(lines.push("b\nc")).toEqual(["ab"]);
    expect(lines.push("\n\nd")).toEqual(["c", ""]);
    expect(lines.end()).toEqual(["d"]);
    expect(lines.end()).toEqual([]);
  });
});

it("takes a message as long as the contract does", () => {
  expect(MESSAGE_MAX_CHARS).toBe(CHAT_MESSAGE_MAX_CHARS);
});
