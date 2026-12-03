import { REVIEWER_KINDS, REVIEW_POINT_INFO } from "@infrawrench/git-contract";
import { describe, expect, it, vi } from "vitest";

// The modules import the database client at load; what is under test is pure.
vi.mock("../../db/client", () => ({ db: {}, newId: () => "id" }));

const { REVIEW_POINTS, REVIEWER_EFFORT, REVIEWER_MODELS } = await import("../points");
const { systemPrompt } = await import("../prompts");
const { REVIEW_TOOLS, SHARED_REVIEW_TOOLS, reviewToolsOf, runTool, toolDefinitions } =
  await import("../tools");
const { DEFAULT_REVIEW_SETTINGS } = await import("../../db/review");
type ReviewTool = import("../tools").ReviewTool;
type ReviewerContext = import("../tools").ReviewerContext;
type PointContext = import("../points").PointContext;

const page = (body: string) =>
  ({
    found: { thread: { body, number: 7 }, pull: { repositoryId: "repo" } },
  }) as unknown as PointContext;

describe("the review points", () => {
  it("are one module for each of the contract's kinds, filed under its own kind", () => {
    expect(Object.keys(REVIEW_POINTS).sort()).toEqual([...REVIEWER_KINDS].sort());
    for (const kind of REVIEWER_KINDS) {
      const point = REVIEW_POINTS[kind];
      expect(point.kind).toBe(kind);
      expect(point.name.trim()).not.toBe("");
      expect(point.focus.startsWith("Your part: ")).toBe(true);
      expect(systemPrompt(kind).endsWith(`\n\n${point.focus}`)).toBe(true);
      expect(REVIEWER_MODELS[kind]).toBe(point.model);
      expect(REVIEWER_EFFORT[kind]).toBe(point.effort);
    }
  });

  it("are called in a run's notes what they were called before they were modules", () => {
    expect(REVIEWER_KINDS.map((kind) => REVIEW_POINTS[kind].name)).toEqual([
      "general",
      "security",
      "tests",
      "Terraform",
      "intent",
      "cryptography",
    ]);
    expect(REVIEWER_EFFORT).toEqual({
      general: "high",
      security: "high",
      tests: "medium",
      terraform: "medium",
      intent: "medium",
      crypto: "medium",
    });
  });

  it("are asked only when they have something to read", async () => {
    for (const kind of ["general", "security", "tests"] as const) {
      expect(await REVIEW_POINTS[kind].applies(page(""), false)).toBe(true);
      expect(await REVIEW_POINTS[kind].applies(page(""), true)).toBe(true);
    }
    expect(await REVIEW_POINTS.intent.applies(page("  \n"), false)).toBe(false);
    expect(await REVIEW_POINTS.intent.applies(page("Add a retry"), true)).toBe(true);
    // A fork never has a plan, and is not asked before the database is.
    expect(await REVIEW_POINTS.terraform.applies(page("Add a retry"), true)).toBe(false);
  });

  it("are on by default exactly where the contract says so", () => {
    expect([...DEFAULT_REVIEW_SETTINGS.reviewerKinds].sort()).toEqual(
      REVIEWER_KINDS.filter((kind) => REVIEW_POINT_INFO[kind].onByDefault).sort(),
    );
  });
});

describe("a reviewer's tools", () => {
  const own: ReviewTool = {
    name: "read_own",
    description: "A point's own tool.",
    inputSchema: { type: "object", properties: {} },
    run: async (cx) => `asked by ${cx.kind}`,
  };
  const context = (tools: readonly ReviewTool[]) =>
    ({ kind: "general", tools, limits: { toolResultChars: 100 } }) as unknown as ReviewerContext;

  it("are the shared set for a point with none of its own, as they were", () => {
    for (const kind of REVIEWER_KINDS) {
      const point = REVIEW_POINTS[kind];
      if (point.tools !== undefined) continue;
      expect(point.withoutShared).toBeUndefined();
      expect(toolDefinitions(reviewToolsOf(point.tools, point.withoutShared))).toEqual(
        REVIEW_TOOLS,
      );
    }
    // Only the crypto point has tools of its own.
    expect(REVIEWER_KINDS.filter((kind) => REVIEW_POINTS[kind].tools !== undefined)).toEqual([
      "crypto",
    ]);
    expect(Object.keys(REVIEW_TOOLS[0]!)).toEqual(["name", "description", "input_schema"]);
  });

  it("are the shared set and then the point's own", () => {
    const tools = reviewToolsOf([own]);
    expect(tools.map((tool) => tool.name)).toEqual([
      ...SHARED_REVIEW_TOOLS.map((tool) => tool.name),
      "read_own",
    ]);
    expect(() => reviewToolsOf([{ ...own, name: "read_diff" }])).toThrow("read_diff");
  });

  it("leave out a shared tool a point's own stands in for, and only one that exists", () => {
    const tools = reviewToolsOf([own], ["report_finding"]);
    expect(tools.map((tool) => tool.name)).toEqual([
      ...SHARED_REVIEW_TOOLS.map((tool) => tool.name).filter((name) => name !== "report_finding"),
      "read_own",
    ]);
    // A name left out can be taken by the point's own tool.
    expect(
      reviewToolsOf([{ ...own, name: "report_finding" }], ["report_finding"]).at(-1)!.run,
    ).toBe(own.run);
    expect(() => reviewToolsOf([own], ["report_findings"])).toThrow("report_findings");
  });

  it("run by name from the reviewer's own list, and refuse a name that is not on it", async () => {
    const state = { raised: 0, written: [] };
    expect(await runTool(context(reviewToolsOf([own])), state, "read_own", {})).toEqual({
      content: "asked by general",
      isError: false,
    });
    expect(await runTool(context(reviewToolsOf()), state, "read_own", {})).toEqual({
      content: "There is no tool called read_own",
      isError: true,
    });
    expect(await runTool(context(reviewToolsOf()), state, "read_file", { path: 3 })).toEqual({
      content: "`path` must be a string",
      isError: true,
    });
  });
});
