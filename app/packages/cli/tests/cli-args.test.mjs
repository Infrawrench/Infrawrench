import { describe, expect, it } from "vitest";
import { span } from "@cli/values.ts";
import { dayWindow } from "@cli/dates.ts";
import { feedbackRequest, isIsoDay } from "@cli/commands/anomaly_feedback.ts";
import { json, plain, unwrap, success } from "./bindings.mjs";
const parseLastDays = (s) => unwrap(span(s, false));
describe("parseLastDays", () => {
  it("converts days, weeks and months", () => {
    expect(parseLastDays("7d")).toBe(7);
    expect(parseLastDays("2w")).toBe(14);
    expect(parseLastDays("3m")).toBe(90);
  });
  it("rejects an hour span — these commands are day-granular", () => {
    expect(() => parseLastDays("6h")).toThrow(/Invalid --last/);
  });
});
describe("resolveDayWindow", () => {
  const window = (days, last) =>
    dayWindow(
      json(
        Object.fromEntries(
          Object.entries({
            days,
            last,
          }).filter(([, v]) => v != null),
        ),
      ),
      30,
      90,
    );
  it("falls back to the caller's default", () => {
    expect(window(undefined, undefined)).toEqual(success(30));
  });
  it("prefers an explicit --days over --last", () => {
    expect(window(7, 30)).toEqual(success(7));
  });
  it("converts --last", () => {
    expect(window(undefined, 14)).toEqual(success(14));
  });
  it("refuses a window the endpoint would reject, before the round trip", () => {
    const refused = window(120, undefined);
    expect(!refused.ok && refused.error.message).toMatch(/at most 90 days/);
  });
});
describe("costs --anomalies feedback flags", () => {
  const build = (options) => {
    const r = feedbackRequest(json(options));
    return r.ok ? success(plain(r.value)) : r;
  };
  it("builds a full expected verdict with a suppression", () => {
    expect(
      build({
        expected: true,
        reason: "planned_launch",
        note: "  launch week  ",
        explain: true,
        recurrence: "weekly",
        expires: "2026-12-31",
      }),
    ).toEqual(
      success({
        clear: false,
        input: {
          verdict: "expected",
          reason: "planned_launch",
          note: "launch week",
          explain: true,
          suppress: {
            recurrence: "weekly",
            expiresOn: "2026-12-31",
          },
        },
      }),
    );
  });
  it("builds a bare unexpected verdict and a clear", () => {
    expect(
      build({
        unexpected: true,
      }),
    ).toEqual(
      success({
        clear: false,
        input: {
          verdict: "unexpected",
        },
      }),
    );
    expect(
      build({
        clear: true,
      }),
    ).toEqual(
      success({
        clear: true,
      }),
    );
  });
  it.each([
    [{}, /--expected .* or --unexpected/],
    [
      {
        expected: true,
        unexpected: true,
      },
      /mutually exclusive/,
    ],
    [
      {
        clear: true,
        expected: true,
      },
      /--clear withdraws/,
    ],
    [
      {
        expected: true,
        reason: "vibes",
      },
      /--reason must be one of/,
    ],
    [
      {
        unexpected: true,
        recurrence: "weekly",
      },
      /only makes sense for an --expected/,
    ],
    [
      {
        expected: true,
        recurrence: "daily",
      },
      /--recurrence must be one of/,
    ],
    [
      {
        expected: true,
        expires: "2026-12-31",
      },
      /add --recurrence/,
    ],
    [
      {
        expected: true,
        recurrence: "one_off",
        expires: "2026-02-30",
      },
      /YYYY-MM-DD/,
    ],
    [
      {
        expected: true,
        explain: true,
      },
      /add --note/,
    ],
    [
      {
        expected: true,
        note: "x".repeat(501),
      },
      /at most 500/,
    ],
  ])("rejects %j with exit code 2", (over, message) => {
    const error = build(over).error;
    expect(error.message).toMatch(message);
    expect(error.status).toBe(2);
  });
  it("validates real calendar days", () => {
    expect(isIsoDay("2024-02-29")).toBe(true);
    expect(isIsoDay("2026-02-29")).toBe(false);
    expect(isIsoDay("2026-1-01")).toBe(false);
  });
});
