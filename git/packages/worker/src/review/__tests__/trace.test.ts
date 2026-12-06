import { describe, expect, it } from "vitest";
import { MASK } from "../masking";
import {
  TRACE_LIMITS,
  byteLength,
  excerpt,
  prepareAgent,
  prepareTraceEntries,
  traceRefusalMessage,
} from "../trace";

/** Assembled here so no line of this file is a token's shape. */
const token = `ghp_${"aB3dE6gH9jK2mN5pQ8rS1tU4vW7xY0z".repeat(2).slice(0, 36)}`;

describe("excerpt", () => {
  it("keeps what fits", () => {
    expect(excerpt("short", 100, 10)).toBe("short");
  });

  it("keeps the start and the end and says what is gone", () => {
    const text = `START${"x".repeat(10_000)}END`;
    const cut = excerpt(text, 1024, 256);
    expect(byteLength(cut)).toBeLessThanOrEqual(1024);
    expect(cut.startsWith("START")).toBe(true);
    expect(cut.endsWith("END")).toBe(true);
    const omitted = Number(/\[\.\.\. (\d+) bytes left out \.\.\.\]/.exec(cut)![1]);
    // What is kept and what is said to be gone add up to what was given.
    const [head, tail] = cut.split(/\n\[\.\.\. \d+ bytes left out \.\.\.\]\n/) as [string, string];
    expect(byteLength(head) + byteLength(tail) + omitted).toBe(byteLength(text));
  });

  it("never cuts inside a character", () => {
    const text = "é".repeat(5000) + "日本語".repeat(2000) + "🙂".repeat(1000);
    for (const [limit, head] of [
      [1001, 301],
      [1002, 302],
      [1003, 303],
      [2048, 511],
    ] as const) {
      const cut = excerpt(text, limit, head);
      expect(cut).not.toContain("�");
      expect(byteLength(cut)).toBeLessThanOrEqual(limit);
    }
  });
});

describe("prepareTraceEntries", () => {
  it("masks every string an entry carries", () => {
    const prepared = prepareTraceEntries([
      {
        kind: "evidence",
        body: `pushed with ${token}`,
        anchors: [{ path: `secrets/${token}.txt`, startLine: 3 }],
        evidence: {
          command: `gh auth login --with-token ${token}`,
          exitCode: 1,
          output: `Authorization: Bearer ${token}`,
          ciRunId: "run-1",
          url: `https://${token}@example.test/x`,
        },
      },
    ]);
    expect(Array.isArray(prepared)).toBe(true);
    expect(JSON.stringify(prepared)).not.toContain(token);
    expect(prepared).toEqual([
      {
        kind: "evidence",
        body: `pushed with ${MASK}`,
        anchors: [{ path: `secrets/${MASK}.txt`, startLine: 3, endLine: null }],
        needsCode: true,
        evidence: {
          command: `gh auth login --with-token ${MASK}`,
          exitCode: 1,
          output: `Authorization: Bearer ${MASK}`,
          ciRunId: "run-1",
          url: `https://${MASK}@example.test/x`,
        },
        media: [],
      },
    ]);
  });

  it("masks before it cuts, so a secret at the cut does not survive in part", () => {
    // The token straddles where the head of the excerpt ends.
    const output = `${"x".repeat(TRACE_LIMITS.outputHeadBytes - 10)}${token}${"y".repeat(40_000)}`;
    const prepared = prepareTraceEntries([{ kind: "evidence", body: "b", evidence: { output } }]);
    if (!Array.isArray(prepared)) throw new Error("refused");
    const kept = prepared[0]!.evidence!.output!;
    expect(byteLength(kept)).toBeLessThanOrEqual(TRACE_LIMITS.outputBytes);
    expect(kept).not.toContain(token.slice(0, 12));
    expect(kept).not.toContain(token.slice(-12));
  });

  it("holds a command to its limit", () => {
    const prepared = prepareTraceEntries([
      { kind: "evidence", body: "b", evidence: { command: "echo ".repeat(2000) } },
    ]);
    if (!Array.isArray(prepared)) throw new Error("refused");
    expect(byteLength(prepared[0]!.evidence!.command!)).toBeLessThanOrEqual(
      TRACE_LIMITS.commandBytes,
    );
  });

  it("refuses a body past its limit, by bytes, naming the entry", () => {
    const fits = "a".repeat(TRACE_LIMITS.bodyBytes);
    expect(Array.isArray(prepareTraceEntries([{ kind: "note", body: fits }]))).toBe(true);
    expect(
      prepareTraceEntries([
        { kind: "note", body: "ok" },
        { kind: "note", body: "é".repeat(TRACE_LIMITS.bodyBytes / 2 + 1) },
      ]),
    ).toEqual({ reason: "body_too_large", index: 1 });
  });

  it("defaults what an entry left out", () => {
    expect(prepareTraceEntries([{ kind: "step", body: "did it", evidence: null }])).toEqual([
      { kind: "step", body: "did it", anchors: [], needsCode: false, evidence: null, media: [] },
    ]);
    expect(prepareTraceEntries([{ kind: "evidence", body: "ran", evidence: {} }])).toEqual([
      {
        kind: "evidence",
        body: "ran",
        anchors: [],
        needsCode: false,
        evidence: { command: null, exitCode: null, output: null, ciRunId: null, url: null },
        media: [],
      },
    ]);
  });

  it("keeps what a preview shows, with its words masked and cut", () => {
    const shot = { kind: "image" as const, url: "/-/uploads/r/a.png" };
    const prepared = prepareTraceEntries([
      {
        kind: "preview",
        body: "The settings page.",
        media: [
          { ...shot, alt: `  The page, signed in with ${token}  `, caption: `Before ${token}` },
          { kind: "html", url: "/-/previews/r/b.html", alt: "é".repeat(2000), caption: "  " },
          { kind: "video", url: "/-/uploads/r/c.mp4", alt: "Saving", caption: null },
        ],
      },
    ]);
    if (!Array.isArray(prepared)) throw new Error("refused");
    const [first, second, third] = prepared[0]!.media;
    expect(JSON.stringify(prepared)).not.toContain(token);
    expect(first).toEqual({
      ...shot,
      alt: `The page, signed in with ${MASK}`,
      caption: `Before ${MASK}`,
    });
    // Cut on a character, and a caption of nothing is no caption.
    expect(byteLength(second!.alt)).toBeLessThanOrEqual(TRACE_LIMITS.altBytes);
    expect(second!.alt).toMatch(/^é+$/);
    expect(second).toMatchObject({ kind: "html", url: "/-/previews/r/b.html", caption: null });
    expect(third).toEqual({
      kind: "video",
      url: "/-/uploads/r/c.mp4",
      alt: "Saving",
      caption: null,
    });
  });

  it("refuses a preview with nothing to show, media anywhere else, and too many", () => {
    const piece = { kind: "image" as const, url: "/-/uploads/r/a.png", alt: "The page" };
    expect(prepareTraceEntries([{ kind: "preview", body: "b" }])).toEqual({
      reason: "preview_without_media",
      index: 0,
    });
    expect(
      prepareTraceEntries([
        { kind: "note", body: "ok" },
        { kind: "step", body: "b", media: [piece] },
      ]),
    ).toEqual({ reason: "media_misplaced", index: 1 });
    const many = Array.from({ length: TRACE_LIMITS.mediaPerEntry + 1 }, () => piece);
    expect(prepareTraceEntries([{ kind: "preview", body: "b", media: many }])).toMatchObject({
      reason: "too_many_media",
    });
    expect(
      Array.isArray(prepareTraceEntries([{ kind: "preview", body: "b", media: many.slice(1) }])),
    ).toBe(true);
    for (const reason of [
      "body_too_large",
      "preview_without_media",
      "media_misplaced",
      "too_many_media",
    ] as const) {
      expect(traceRefusalMessage({ reason, index: 2 })).toMatch(/^Entry 3 /);
    }
  });

  it("says whether the reader needs the code: from the anchors, unless the writer said", () => {
    const flags = (entries: Parameters<typeof prepareTraceEntries>[0]) => {
      const prepared = prepareTraceEntries(entries);
      if (!Array.isArray(prepared)) throw new Error("refused");
      return prepared.map((entry) => entry.needsCode);
    };
    const line = [{ path: "src/a.ts", startLine: 4, endLine: 9 }];
    const file = [{ path: "src/a.ts" }];
    // Left out: true with a line, false with a file alone or nothing.
    expect(
      flags([
        { kind: "step", body: "b", anchors: line },
        { kind: "step", body: "b", anchors: file },
        { kind: "step", body: "b" },
        { kind: "step", body: "b", anchors: [...file, ...line] },
      ]),
    ).toEqual([true, false, false, true]);
    // Said false: kept, even with lines.
    expect(flags([{ kind: "decision", body: "b", anchors: line, needsCode: false }])).toEqual([
      false,
    ]);
    // Said true: kept with a file, and not with nothing to show.
    expect(
      flags([
        { kind: "step", body: "b", anchors: file, needsCode: true },
        { kind: "step", body: "b", needsCode: true },
        { kind: "step", body: "b", anchors: [], needsCode: true },
      ]),
    ).toEqual([true, false, false]);
  });
});

describe("prepareAgent", () => {
  it("masks what an agent calls itself", () => {
    expect(prepareAgent(undefined)).toBeNull();
    expect(prepareAgent({ kind: "mcp", name: "Codex" })).toEqual({
      kind: "mcp",
      name: "Codex",
      sessionRef: null,
    });
    expect(
      JSON.stringify(prepareAgent({ kind: "mcp", name: token, sessionRef: token })),
    ).not.toContain(token);
  });
});
