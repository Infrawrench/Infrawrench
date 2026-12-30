import { describe, expect, it } from "vitest";
import { pdfFileName, binarySize as formatBytes } from "@cli/files.ts";
describe("CLI PDF file names", () => {
  it.each([
    ["Monthly spend", "monthly-spend"],
    ["Platform · Costs (EU)", "platform-costs-eu"],
    ["Café Ops", "cafe-ops"],
    ["   ", ""],
    ["a".repeat(120), "a".repeat(80)],
    ["日本語", ""],
  ])("builds a portable file name for %j", (name, slug) => {
    for (const fallback of ["infrawrench-export", "dashboard"])
      expect(pdfFileName(name, fallback)).toBe((slug || fallback) + ".pdf");
  });
});
describe("cli formatBytes", () => {
  it("scales to the largest whole unit", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toMatch(/^512 B$/);
    expect(formatBytes(48_000)).toMatch(/KB$/);
  });
});
