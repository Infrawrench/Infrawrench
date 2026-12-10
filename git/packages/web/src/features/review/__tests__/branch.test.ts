import { describe, expect, it } from "vitest";
import type {
  BranchPageState,
  DiffFile,
  Instruction,
  ReviewFinding,
  TraceEntry,
} from "@infrawrench/git-contract";
import {
  branchNameFor,
  defaultSelection,
  diffFrom,
  diffNotice,
  groupFindings,
  instructionFor,
  isLive,
  isThreadActive,
  isThreadFailed,
  lineKey,
  mergeLiveAgent,
  needsNow,
  openBySeverity,
  pickPreviews,
  placeOnDiff,
  previewSlidesOf,
  previewSource,
  prunedNotice,
  seenOn,
  showsFindings,
  sortFindings,
  staticCheckLabel,
  threadFailureReason,
  withLiveAgent,
} from "../branch";

const state = (fields: Partial<BranchPageState>): BranchPageState =>
  ({
    state: "waiting",
    latestVersion: 3,
    workingOnVersion: null,
    viewerReviewedVersion: 2,
    unreviewedVersions: 1,
    agent: null,
    openInstructions: 0,
    pendingTraceEntries: 0,
    deploySteps: { total: 0, done: 0 },
    findings: { found: 0, open: 0, fixed: 0, dismissed: 0, mustFixOpen: 0, needsPerson: 0 },
    checks: null,
    reviewRun: null,
    canMerge: false,
    openBlockers: 0,
    settings: { reviewAgentsEnabled: true, mustFixBlocksMerge: true },
    ...fields,
  }) as BranchPageState;

const file = (path: string, lines: Array<["add" | "context" | "delete", number]>): DiffFile =>
  ({
    path,
    hunks: [
      {
        lines: lines.map(([type, n]) => ({
          type,
          oldLine: type === "add" ? null : n,
          newLine: type === "delete" ? null : n,
          content: "",
        })),
      },
    ],
  }) as unknown as DiffFile;

const entry = (id: string, version: number, anchors: TraceEntry["anchors"]): TraceEntry =>
  ({ id, kind: "step", body: id, anchors, evidence: null, version }) as unknown as TraceEntry;

const finding = (fields: Partial<ReviewFinding>): ReviewFinding =>
  ({
    id: "f",
    severity: "should_fix",
    status: "open",
    path: "a.tf",
    side: "RIGHT",
    startLine: 2,
    endLine: 2,
    commitOid: "head",
    version: 1,
    lastSeenVersion: 3,
    ...fields,
  }) as ReviewFinding;

describe("what a branch opens on", () => {
  it("is the newest version, against the one last reviewed when there is something newer", () => {
    expect(defaultSelection({ latest: 3, viewerReviewed: 2 })).toEqual({
      version: 3,
      mode: "since",
    });
    expect(defaultSelection({ latest: 3, viewerReviewed: 3 })).toEqual({
      version: 3,
      mode: "whole",
    });
    expect(defaultSelection({ latest: 3, viewerReviewed: null })).toEqual({
      version: 3,
      mode: "whole",
    });
    expect(defaultSelection({ latest: null, viewerReviewed: null }).version).toBeNull();
  });

  it("asks the API for the diff a mode means", () => {
    expect([diffFrom("whole"), diffFrom("step"), diffFrom("since")]).toEqual([
      "base",
      "previous",
      "reviewed",
    ]);
  });
});

describe("what a branch needs now", () => {
  it("says it in one line", () => {
    expect(needsNow(state({ state: "agent_working", workingOnVersion: 4 })).text).toBe(
      "The agent is working on v4",
    );
    expect(
      needsNow(
        state({
          state: "must_fix_open",
          findings: { found: 3, open: 2, fixed: 1, dismissed: 0, mustFixOpen: 2, needsPerson: 2 },
        }),
      ),
    ).toEqual({ tone: "danger", text: "2 must-fix findings to settle" });
    expect(needsNow(state({ state: "needs_your_review" })).text).toBe(
      "1 version since you last looked",
    );
    expect(needsNow(state({ state: "needs_your_review", viewerReviewedVersion: null })).text).toBe(
      "Needs your review",
    );
    expect(needsNow(state({ state: "blocked", openBlockers: 2 }))).toEqual({
      tone: "warning",
      text: "Waiting on 2 open threads",
    });
    expect(needsNow(state({ state: "ready_to_merge" })).tone).toBe("success");
  });

  it("keeps asking while an agent or a review is at work, and stops otherwise", () => {
    expect(isLive(undefined)).toBe(false);
    expect(isLive(state({}))).toBe(false);
    expect(isLive(state({ state: "agent_working" }))).toBe(true);
    expect(isLive(state({ openInstructions: 1 }))).toBe(true);
    expect(isLive(state({ reviewRun: "running" }))).toBe(true);
    expect(isLive(state({ reviewRun: "done" }))).toBe(false);
  });

  it("detects failed T3 Code model invocations and overlays live thread refs", () => {
    const baseAgent = {
      kind: "t3" as const,
      displayName: "T3 Code",
      externalRefs: {
        threadId: "t-1",
        modelProviderId: "claudeAgent",
        modelId: "claude-opus-5-5",
        modelName: "Claude Opus 5.5",
        reasoningLevel: "high",
        sendError: "The environment did not answer",
      },
      t3EnvironmentId: "t3env_studio",
      connectedBy: null,
      createdAt: "2026-11-20T00:00:00Z",
      updatedAt: "2026-11-20T00:00:00Z",
    };
    const liveFailed = {
      ...baseAgent,
      externalRefs: {
        threadId: "t-1",
        modelProviderId: "claudeAgent",
        modelId: "claude-opus-5-5",
        modelName: "Claude Opus 5.5",
        reasoningLevel: "high",
        threadStatus: "failed",
        threadError: "Usage limit exceeded",
      },
    };
    const merged = mergeLiveAgent(baseAgent, liveFailed);
    expect(isThreadFailed(merged)).toBe(true);
    expect(isThreadActive(merged)).toBe(false);
    expect(threadFailureReason(merged)).toBe("Usage limit exceeded");
    // Keeps base-only refs like sendError intact.
    expect(merged?.externalRefs["sendError"]).toBe("The environment did not answer");

    expect(
      needsNow(
        withLiveAgent(
          state({ state: "agent_working", workingOnVersion: 2, agent: baseAgent }),
          liveFailed,
        ),
      ),
    ).toEqual({ tone: "danger", text: "Model invocation failed" });
    expect(
      needsNow(withLiveAgent(state({ state: "waiting", agent: baseAgent }), liveFailed)),
    ).toEqual({ tone: "danger", text: "Model invocation failed" });
    // Merged and closed branches stay merged/closed.
    expect(
      needsNow(withLiveAgent(state({ state: "merged", agent: baseAgent }), liveFailed)),
    ).toEqual({ tone: "neutral", text: "Merged" });

    // An out-of-band model switch in T3 Code drops stale modelName/reasoningLevel.
    const switchedInT3 = mergeLiveAgent(baseAgent, {
      ...baseAgent,
      externalRefs: {
        threadId: "t-1",
        modelProviderId: "codex",
        modelId: "gpt-6-astra",
        threadStatus: "running",
      },
    });
    expect(isThreadActive(switchedInT3)).toBe(true);
    expect(isLive(state({ agent: switchedInT3 }))).toBe(true);
    expect(switchedInT3?.externalRefs["modelId"]).toBe("gpt-6-astra");
    expect(switchedInT3?.externalRefs["modelName"]).toBeUndefined();
    expect(switchedInT3?.externalRefs["reasoningLevel"]).toBeUndefined();
  });
});

describe("a diff between versions", () => {
  it("says plainly when it is not exact, and when a rebase was left out", () => {
    const base = { kind: "interdiff" as const, from: 1, to: 3 };
    expect(diffNotice({ ...base, rebased: true, exact: false })).toContain(
      "compares the two as they were pushed",
    );
    expect(diffNotice({ ...base, rebased: true, exact: true })).toContain("rebased between v1");
    expect(diffNotice({ ...base, rebased: false, exact: true })).toBeNull();
    expect(
      diffNotice({ kind: "whole", from: null, to: 3, rebased: false, exact: true }),
    ).toBeNull();
  });
});

describe("placing a trace and findings on a diff", () => {
  const files = [
    file("a.tf", [
      ["context", 1],
      ["add", 2],
      ["add", 3],
      ["context", 4],
    ]),
  ];
  const options = { oldSide: true, version: 2, headOid: "head" };

  it("puts an entry above the first line of its range the diff shows", () => {
    const placed = placeOnDiff(
      files,
      [entry("in", 2, [{ path: "a.tf", startLine: 3, endLine: 9 }])],
      [],
      options,
    );
    expect(placed.traceAt.get(lineKey("a.tf", "RIGHT", 3))?.map((item) => item.id)).toEqual(["in"]);
  });

  it("names an older version's entry above the file unless its lines are added here", () => {
    const placed = placeOnDiff(
      files,
      [
        entry("added", 1, [{ path: "a.tf", startLine: 2 }]),
        entry("moved", 1, [{ path: "a.tf", startLine: 4 }]),
        entry("whole-file", 2, [{ path: "a.tf" }]),
        entry("elsewhere", 2, [{ path: "b.tf", startLine: 1 }]),
        entry("general", 2, []),
      ],
      [],
      options,
    );
    expect([...placed.traceAt.keys()]).toEqual([lineKey("a.tf", "RIGHT", 2)]);
    expect(placed.traceOfFile.get("a.tf")?.map((item) => item.id)).toEqual(["moved", "whole-file"]);
    expect(placed.traces.map((item) => item.id)).toEqual(["elsewhere", "general"]);
  });

  it("puts a finding under its last line, and off the diff when its commit is another", () => {
    const placed = placeOnDiff(
      files,
      [],
      [
        finding({ id: "here", startLine: 1, endLine: 2 }),
        finding({ id: "context-of-older", commitOid: "older", startLine: 4, endLine: 4 }),
        finding({ id: "about-it-all", path: null }),
      ],
      options,
    );
    expect(placed.findingAt.get(lineKey("a.tf", "RIGHT", 2))?.map((item) => item.id)).toEqual([
      "here",
    ]);
    expect(placed.findingOfFile.get("a.tf")?.map((item) => item.id)).toEqual(["context-of-older"]);
    expect(placed.findings.map((item) => item.id)).toEqual(["about-it-all"]);
  });
});

describe("findings", () => {
  it("are seen on the versions between the first and the last that had them", () => {
    const item = finding({ version: 2, lastSeenVersion: 3 });
    expect([1, 2, 3, 4].map((version) => seenOn(item, version))).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });

  it("sort open first and gravest first, and count the open ones by severity", () => {
    const list = [
      finding({ id: "fixed", status: "fixed", severity: "must_fix" }),
      finding({ id: "note", severity: "note" }),
      finding({ id: "must", severity: "must_fix" }),
      finding({ id: "dismissed", status: "dismissed" }),
    ];
    expect(sortFindings(list).map((item) => item.id)).toEqual([
      "must",
      "note",
      "dismissed",
      "fixed",
    ]);
    expect(openBySeverity(list)).toBe("1 must fix, 1 note");
  });
});

describe("findings by source", () => {
  it("keeps static checks, review agents and CI apart, in that order, each sorted", () => {
    const groups = groupFindings([
      finding({ id: "agent-note", reviewerKind: "general", severity: "note" }),
      finding({ id: "ci", reviewerKind: "ci:lint/eslint" }),
      finding({ id: "static-fixed", reviewerKind: "static:crypto", status: "fixed" }),
      finding({ id: "agent-must", reviewerKind: "security", severity: "must_fix" }),
      finding({ id: "static-open", reviewerKind: "static:crypto" }),
      finding({ id: "own", reviewerKind: "licenses", severity: "note" }),
    ]);
    expect(groups.map((group) => [group.label, group.findings.map((item) => item.id)])).toEqual([
      ["Static checks", ["static-open", "static-fixed"]],
      ["Review agents", ["agent-must", "agent-note", "own"]],
      ["CI", ["ci"]],
    ]);
  });

  it("leaves out a source with nothing", () => {
    expect(
      groupFindings([finding({ reviewerKind: "static:crypto" })]).map((group) => group.source),
    ).toEqual(["static"]);
    expect(groupFindings([])).toEqual([]);
  });

  it("labels a static finding with its check, never a model", () => {
    expect(staticCheckLabel("static:crypto")).toBe("Cryptography");
    // A check a newer server runs is named as it is.
    expect(staticCheckLabel("static:licenses")).toBe("licenses");
    expect(staticCheckLabel("general")).toBeNull();
    expect(staticCheckLabel("ci:lint/eslint")).toBeNull();
  });
});

describe("instructions", () => {
  const sent = (fields: Partial<Instruction>): Instruction =>
    ({
      id: "i",
      status: "queued",
      findingId: null,
      reviewCommentId: null,
      ...fields,
    }) as Instruction;

  it("finds what a finding or a thread was sent as, leaving out what was withdrawn", () => {
    const list = [
      sent({ id: "old", findingId: "f1", status: "dismissed" }),
      sent({ id: "new", findingId: "f1", status: "answered" }),
      sent({ id: "thread", reviewCommentId: "c2" }),
    ];
    expect(instructionFor(list, { findingId: "f1" })?.id).toBe("new");
    expect(instructionFor(list, { commentIds: ["c1", "c2"] })?.id).toBe("thread");
    expect(instructionFor(list, { findingId: "f2" })).toBeNull();
  });
});

describe("a branch name from an ask", () => {
  it("is the first line's words, cut at a word", () => {
    expect(branchNameFor("Keep two weeks of backups\n\nAurora refuses 0.")).toBe(
      "work/keep-two-weeks-of-backups",
    );
    expect(
      branchNameFor("Peer each environment's VPC with shared services so the cluster reaches it"),
    ).toBe("work/peer-each-environment-s-vpc-with-shared");
    expect(branchNameFor("   ")).toBe("");
  });
});

describe("whether the page lists findings", () => {
  it("does whenever there is a finding or a run, whatever the repository's setting", () => {
    const off = { agentsEnabled: false, findings: 0, run: null };
    expect(showsFindings(off)).toBe(false);
    expect(showsFindings({ ...off, findings: 2 })).toBe(true);
    expect(showsFindings({ ...off, run: "done" })).toBe(true);
    // On, the empty list says nothing was found.
    expect(showsFindings({ ...off, agentsEnabled: true })).toBe(true);
  });
});

describe("a pruned version's diff", () => {
  it("says what cannot be shown and why", () => {
    expect(prunedNotice({ version: 1, mode: "whole", merged: true })).toBe(
      "The change at v1 cannot be shown: its commits were removed 30 days after the branch was merged. What was recorded and found on it is kept.",
    );
    expect(prunedNotice({ version: 3, mode: "step", merged: false })).toBe(
      "What v3 changed since an earlier version cannot be shown: its commits were removed 30 days after the branch was deleted. What was recorded and found on it is kept.",
    );
  });
});

describe("which previews a version shows", () => {
  const REPO = "repo_1";
  const image = (n: number) => `/-/uploads/${REPO}/${String(n).padStart(32, "0")}.png`;
  const video = (n: number) => `/-/uploads/${REPO}/${String(n).padStart(32, "0")}.webm`;
  const page = (n: number) => `/-/previews/${REPO}/${String(n).padStart(32, "0")}.html`;
  const media = (url: string, kind: "image" | "video" | "html" = "image") => ({
    kind,
    url,
    alt: `alt of ${url}`,
    caption: null,
  });
  const preview = (
    id: string,
    version: number | null,
    at: string,
    shown: ReadonlyArray<ReturnType<typeof media>>,
  ): TraceEntry =>
    ({
      id,
      kind: "preview",
      body: id,
      anchors: [],
      evidence: null,
      media: shown,
      version,
      createdAt: `2026-12-0${at}T00:00:00.000Z`,
    }) as unknown as TraceEntry;
  const urls = (pick: ReturnType<typeof pickPreviews>) =>
    pick.slides.map((slide) => slide.media.url);

  const v1 = preview("v1", 1, "1", [media(image(1))]);
  const v3a = preview("v3a", 3, "3", [media(image(31)), media(video(32), "video")]);
  const v3b = preview("v3b", 3, "4", [media(page(33), "html")]);
  const pending = preview("pending", null, "5", [media(image(9))]);

  it("is what is not pushed yet on the newest version, and before any version", () => {
    const pick = pickPreviews([v1, v3a, pending], 4, 4);
    expect(urls(pick)).toEqual([image(9)]);
    expect(pick).toMatchObject({ version: null, older: false });
    expect(previewSource(pick)).toBe("Not pushed yet");
    expect(urls(pickPreviews([pending], null, null))).toEqual([image(9)]);
    // No version picked reads as the newest.
    expect(urls(pickPreviews([v3a, pending], null, 3))).toEqual([image(9)]);
  });

  it("is the picked version's own, oldest entry first, when nothing waits", () => {
    // Listed newest first: the order is the entries' own, not the list's.
    const pick = pickPreviews([v3b, v1, v3a], 3, 3);
    expect(urls(pick)).toEqual([image(31), video(32), page(33)]);
    expect(pick.slides.map((slide) => slide.entry.id)).toEqual(["v3a", "v3a", "v3b"]);
    expect(pick).toMatchObject({ version: 3, older: false });
    expect(previewSource(pick)).toBe("v3");
  });

  it("is the newest earlier version's when the picked one has none, and says so", () => {
    const pick = pickPreviews([v1, v3a, pending], 2, 4);
    expect(urls(pick)).toEqual([image(1)]);
    expect(pick).toMatchObject({ version: 1, older: true });
    expect(previewSource(pick)).toBe("from v1");
    // What waits belongs to the next version, never to an older one.
    expect(urls(pickPreviews([v3a, pending], 3, 4))).toEqual([image(31), video(32)]);
  });

  it("is nothing when no version at or before the picked one has any", () => {
    const none = { slides: [], version: null, older: false };
    expect(pickPreviews([v3a], 2, 3)).toEqual(none);
    expect(pickPreviews([], 3, 3)).toEqual(none);
    expect(pickPreviews([v3a], null, null)).toEqual(none);
    // An entry of another kind shows nothing, whatever it carries.
    expect(pickPreviews([{ ...v3a, kind: "note" } as TraceEntry], 3, 3)).toEqual(none);
  });

  it("draws only files a preview may name, as the kind the path says", () => {
    const entry = preview("mixed", 1, "1", [
      // Called an image, and a stored document: it is framed as one, sandboxed.
      media(page(1), "image"),
      // Called a document, and an uploaded picture: never a frame's address.
      media(image(2), "html"),
      media("https://example.com/page.html", "html"),
      media("//example.com/page.html", "html"),
      media("/acme/infra/raw/main/index.html", "html"),
      media(`${page(3)}?run=1`, "html"),
      media(`/-/previews/${REPO}/../../api/session`, "html"),
      media("javascript:alert(1)", "html"),
      media("data:text/html,<script>alert(1)</script>", "html"),
      media(`/-/uploads/${REPO}/${"0".repeat(32)}.svg`),
    ]);
    expect(previewSlidesOf(entry).map((slide) => [slide.media.kind, slide.media.url])).toEqual([
      ["html", page(1)],
      ["image", image(2)],
    ]);
    // A version whose entries show nothing drawable has no preview: an older one's is shown.
    const hostile = preview("hostile", 2, "2", [media("https://example.com/page.html", "html")]);
    expect(pickPreviews([v1, hostile], 2, 2)).toMatchObject({ version: 1, older: true });
  });
});
