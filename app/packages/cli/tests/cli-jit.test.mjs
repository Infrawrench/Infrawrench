import { describe, expect, it } from "vitest";
import { parseDurationMinutes as parse } from "@cli/commands/jit.ts";
import { unwrap } from "./bindings.mjs";
const parseDurationMinutes = (text, flag) => unwrap(parse(text, flag));
describe("infrawrench jit", () => {
  it("parses durations in minutes or hours", () => {
    expect(parseDurationMinutes("90", "--for")).toBe(90);
    expect(parseDurationMinutes("45m", "--for")).toBe(45);
    expect(parseDurationMinutes("2h", "--for")).toBe(120);
    expect(parseDurationMinutes("1.5h", "--for")).toBe(90);
    expect(() => parseDurationMinutes("soon", "--for")).toThrow(/30m or 2h/);
    expect(() => parseDurationMinutes("1.5m", "--for")).toThrow(/whole number/);
  });
});
