import { describe, it, expect } from "vitest";
import * as dora from "@cli/commands/dora.ts";
import { json, plain, unwrap } from "./bindings.mjs";
const now = Date.parse("2026-10-12T12:00:00Z");
const window = (opts) => plain(unwrap(dora.doraWindow(json(opts), now)));
const scope = (value) => plain(unwrap(dora.parseDoraScope(value ?? "")));
describe("dora CLI flags", () => {
  it("defaults to the 30 days ending now", () => {
    expect(window({})).toEqual({
      from: "2026-09-12T12:00:00.000Z",
      to: "2026-10-12T12:00:00.000Z",
    });
  });
  it("sizes the window from --last and honours --from/--to", () => {
    expect(
      window({
        last: 14,
      }).from,
    ).toBe("2026-09-28T12:00:00.000Z");
    expect(
      window({
        from: "2026-10-01",
        to: "2026-10-08",
      }),
    ).toEqual({
      from: "2026-10-01T00:00:00.000Z",
      to: "2026-10-08T00:00:00.000Z",
    });
    expect(() =>
      window({
        from: "2026-10-08",
        to: "2026-10-01",
      }),
    ).toThrow(/before/);
    expect(() =>
      window({
        days: 400,
      }),
    ).toThrow("The range is at most 366 days");
    expect(() =>
      window({
        to: "soon",
      }),
    ).toThrow('Invalid --to "soon": use YYYY-MM-DD or an ISO timestamp');
  });
  it("parses --scope into a dimension and value", () => {
    expect(scope()).toEqual({});
    expect(scope("environment=production")).toEqual({
      dimension: "environment",
      value: "production",
    });
    expect(scope("owner=user:abc")).toEqual({
      dimension: "owner",
      value: "user:abc",
    });
    expect(scope("owner")).toEqual({
      dimension: "owner",
      value: null,
    });
    expect(() => scope("=x")).toThrow('Invalid --scope "=x": use <dimension>=<value>');
  });
});
