import { describe, expect, it } from "vitest";
import { insertReference, referenceQueryAt, threadNumberOf } from "../thread-references";

const at = (text: string) => referenceQueryAt(text.replace("|", ""), text.indexOf("|"));

describe("referenceQueryAt", () => {
  it("reads what follows a # up to the caret", () => {
    expect(at("See #|")).toEqual({ start: 4, query: "" });
    expect(at("See #12|")).toEqual({ start: 4, query: "12" });
    expect(at("See #feat/vpc-peer|")).toEqual({ start: 4, query: "feat/vpc-peer" });
    expect(at("(#nat| and more")).toEqual({ start: 1, query: "nat" });
    expect(at("#12|")).toEqual({ start: 0, query: "12" });
  });

  it("offers nothing where a # is not a reference", () => {
    expect(at("page#1|")).toBeNull();
    expect(at("a/#b|")).toBeNull();
    expect(at("&#1|")).toBeNull();
    expect(at("## |")).toBeNull();
    expect(at("##|")).toBeNull();
    expect(at("text\n#|")).toBeNull();
    expect(at("See #12 and|")).toBeNull();
  });
});

describe("insertReference", () => {
  it("writes #12 and a space in place of what was typed", () => {
    expect(insertReference("See #nat", 4, 8, 12)).toEqual({ text: "See #12 ", cursor: 8 });
    expect(insertReference("See #nat for it", 4, 8, 12)).toEqual({
      text: "See #12 for it",
      cursor: 8,
    });
    expect(insertReference("See #na.", 4, 7, 3)).toEqual({ text: "See #3 .", cursor: 7 });
  });
});

describe("threadNumberOf", () => {
  it("reads the number a reference link carries, and nothing else", () => {
    expect(threadNumberOf({ dataThread: "12" })).toBe(12);
    expect(threadNumberOf({ "data-thread": "7" })).toBe(7);
    expect(threadNumberOf({ href: "/a" })).toBeNull();
    expect(threadNumberOf({ dataThread: "0" })).toBeNull();
    expect(threadNumberOf(undefined)).toBeNull();
  });
});
