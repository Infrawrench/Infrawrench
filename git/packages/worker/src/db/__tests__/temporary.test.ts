import { describe, expect, it } from "vitest";
import {
  formatTemporaryClaimCode,
  isTemporaryUserId,
  mintTemporaryClaimCode,
  normalizeTemporaryClaimCode,
} from "../temporary";

describe("temporary account helpers", () => {
  it("mints, formats, and normalizes claim codes", () => {
    const raw = mintTemporaryClaimCode();
    expect(raw).toHaveLength(8);
    const formatted = formatTemporaryClaimCode(raw);
    expect(formatted).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(normalizeTemporaryClaimCode(formatted)).toBe(raw);
    expect(normalizeTemporaryClaimCode(formatted.toLowerCase())).toBe(raw);
    expect(normalizeTemporaryClaimCode(`  ${raw.slice(0, 4)} ${raw.slice(4)}  `)).toBe(raw);
  });

  it("rejects malformed or ambiguous claim codes", () => {
    expect(normalizeTemporaryClaimCode("short")).toBeNull();
    expect(normalizeTemporaryClaimCode("IIII-OOOO")).toBeNull();
    expect(normalizeTemporaryClaimCode("LLLL-UUUU")).toBeNull();
    expect(normalizeTemporaryClaimCode("")).toBeNull();
  });

  it("identifies synthetic temporary user ids", () => {
    expect(isTemporaryUserId("temp_git_1234")).toBe(true);
    expect(isTemporaryUserId("user_01KY8W8")).toBe(false);
  });
});
