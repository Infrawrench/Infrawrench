/**
 * A branch's page asks for everything its address names as soon as its route
 * matches, together, rather than waiting for the page to land and mount,
 * and asks for the picked version's diff once the versions land.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { BranchVersion, BranchVersionList } from "@infrawrench/git-contract";
import { setTransport, type ApiCall } from "../../../api/client";
import { queryClient } from "../../../api/queries";
import { versionListQuery } from "../requests";
import { warmBranchPage } from "../warm";

const repo = { owner: "acme", repo: "infra" };
const TIP = "b".repeat(40);

const version = (number: number): BranchVersion =>
  ({ number, tipOid: TIP, lineage: 1 }) as unknown as BranchVersion;

const list = (overrides: Partial<BranchVersionList> = {}): BranchVersionList => ({
  branch: "feature/a",
  versions: [version(1), version(2)],
  latest: 2,
  viewerReviewed: null,
  ...overrides,
});

/** Records every call; each stays pending until `answer` settles it. */
function recorder() {
  const calls: ApiCall[] = [];
  const pending = new Map<string, (value: unknown) => void>();
  setTransport((call) => {
    calls.push(call);
    return new Promise((resolve) => pending.set(`${call.group}.${call.endpoint}`, resolve));
  });
  const names = () => calls.map((call) => `${call.group}.${call.endpoint}`);
  const answer = (name: string, value: unknown) => pending.get(name)?.(value);
  return { calls, names, answer };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const none = { tab: undefined, v: undefined, diff: undefined };

afterEach(() => queryClient.clear());

describe("warming a branch's page", () => {
  it("asks for the page, the versions and the trace together, without waiting for the page", async () => {
    const { calls, names } = recorder();
    warmBranchPage(repo, "bob/infra:feature/a", none);
    await settle();
    expect(names().sort()).toEqual(
      [
        "branches.get",
        "versions.branchState",
        // The trace, and the previews among it for the carousel.
        "traces.list",
        "traces.list",
        "findings.list",
        "instructions.list",
        "branches.listReviews",
        "branches.listThreads",
        "versions.list",
      ].sort(),
    );
    const params = { ...repo, branch: "bob/infra:feature/a" };
    expect(
      calls.find((call) => call.group === "versions" && call.endpoint === "list")?.request,
    ).toEqual({ params });
    // A trace is filed under the branch's own name, the fork's prefix left off.
    expect(calls.filter((call) => call.group === "traces").map((call) => call.request)).toEqual([
      { params: repo, query: { branch: "feature/a", limit: 100 } },
      { params: repo, query: { branch: "feature/a", kind: "preview", limit: 100 } },
    ]);
  });

  it("asks for the newest version's whole change once the versions land", async () => {
    const { calls, answer } = recorder();
    warmBranchPage(repo, "feature/a", none);
    await settle();
    answer("versions.list", list());
    await settle();
    expect(calls.find((call) => call.endpoint === "diff")?.request).toEqual({
      params: { ...repo, branch: "feature/a", version: "2" },
      query: { limit: 30, whitespace: "show", from: "base" },
    });
  });

  it("asks for what the address picks, and nothing when the reader has seen it all", async () => {
    const picked = recorder();
    warmBranchPage(repo, "feature/a", { tab: undefined, v: 1, diff: "step" });
    await settle();
    picked.answer("versions.list", list());
    await settle();
    expect(picked.calls.find((call) => call.endpoint === "diff")?.request).toEqual({
      params: { ...repo, branch: "feature/a", version: "1" },
      query: { limit: 30, whitespace: "show", from: "previous" },
    });

    queryClient.clear();
    const seen = recorder();
    warmBranchPage(repo, "feature/a", { tab: undefined, v: 2, diff: "since" });
    await settle();
    seen.answer("versions.list", list({ viewerReviewed: 2 }));
    await settle();
    expect(seen.names()).not.toContain("versions.diff");
  });

  it("asks only for the frame on the Commits and Checks tabs", async () => {
    const { names } = recorder();
    warmBranchPage(repo, "feature/a", { tab: "commits", v: undefined, diff: undefined });
    await settle();
    expect(names()).toEqual(["branches.get", "versions.branchState"]);
  });

  it("asks again for nothing the cache has, so moving between versions sends nothing", async () => {
    queryClient.setQueryData(versionListQuery(repo, "feature/a").queryKey, list());
    const { names } = recorder();
    warmBranchPage(repo, "feature/a", { tab: "checks", v: undefined, diff: undefined });
    warmBranchPage(repo, "feature/a", { tab: "checks", v: undefined, diff: undefined });
    await settle();
    expect(names()).toEqual(["branches.get", "versions.branchState"]);
  });
});
