/**
 * A repository's front page asks for what it shows as soon as its route
 * matches: the repository and the listing together, then the README (with
 * no history walk), the header's commit and the per-entry commits.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TreeListing } from "@infrawrench/git-contract";
import { setTransport, type ApiCall } from "../../../api/client";
import { queryClient } from "../../../api/queries";
import { warmCodePage, warmRepository, warmRepositoryHome } from "../warm";

vi.mock("../../../components/MarkdownBody", () => ({ default: () => null }));

const repo = { owner: "acme", repo: "infra" };
const COMMIT = "a".repeat(40);

const listing = (overrides: Partial<TreeListing> = {}): TreeListing =>
  ({
    ref: { name: "main", kind: "branch", fullName: "refs/heads/main", commitOid: COMMIT },
    path: "",
    entries: [],
    readmePath: "README.md",
    lastCommit: null,
    commitCount: null,
    lastCommitsComplete: false,
    ...overrides,
  }) as TreeListing;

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

afterEach(() => queryClient.clear());

describe("warming a repository's front page", () => {
  it("asks for the repository and the default branch's listing at once", async () => {
    const { calls, names } = recorder();
    warmRepository(repo);
    warmRepositoryHome(repo);
    await settle();
    // Neither waits for the other: the listing names no ref, so it needs no repository first.
    expect(names()).toEqual(["repositories.get", "contents.tree"]);
    expect(calls[1]?.request).toEqual({
      params: repo,
      query: { path: "", lastCommits: "cached" },
    });
  });

  it("asks for the README without its history, beside the header's commit and the entries'", async () => {
    const { calls, names, answer } = recorder();
    warmRepositoryHome(repo);
    await settle();
    answer("contents.tree", listing());
    await settle();
    expect(names()).toEqual([
      "contents.tree",
      "contents.latestCommit",
      "contents.treeLastCommits",
      "contents.blob",
    ]);
    expect(calls.find((call) => call.endpoint === "blob")?.request).toEqual({
      params: repo,
      query: { ref: COMMIT, path: "README.md", lastCommit: "cached" },
    });
  });

  it("asks for no README, no entries' commits and no latestCommit when the listing has them", async () => {
    const { names, answer } = recorder();
    warmRepositoryHome(repo);
    await settle();
    answer(
      "contents.tree",
      listing({
        readmePath: null,
        lastCommitsComplete: true,
        lastCommit: { oid: COMMIT } as TreeListing["lastCommit"],
        commitCount: 42,
      }),
    );
    await settle();
    expect(names()).toEqual(["contents.tree"]);
  });

  it("asks for a repository already in the cache no more", async () => {
    queryClient.setQueryData(["repositories", "get", { params: repo }], { name: "infra" });
    const { names } = recorder();
    warmRepository(repo);
    await settle();
    expect(names()).toEqual([]);
  });
});

describe("warming a folder's or a file's page", () => {
  const refs = {
    branches: [{ name: "main" }, { name: "feature/vpc" }],
    tags: [{ name: "v1.0" }],
  };

  it("asks for the refs beside the repository, then the file the address names", async () => {
    const { calls, names, answer } = recorder();
    warmRepository(repo);
    warmCodePage(repo, "blob", "feature/vpc/modules/network/main.tf");
    await settle();
    expect(names()).toEqual(["repositories.get", "contents.listRefs"]);
    answer("contents.listRefs", refs);
    await settle();
    expect(calls.at(-1)).toMatchObject({
      group: "contents",
      endpoint: "blob",
      request: {
        params: repo,
        query: { ref: "feature/vpc", path: "modules/network/main.tf", lastCommit: "cached" },
      },
    });
  });

  it("asks for a folder's listing at the ref the address names", async () => {
    const { calls, answer } = recorder();
    warmCodePage(repo, "tree", "v1.0/modules");
    await settle();
    answer("contents.listRefs", refs);
    await settle();
    expect(calls.at(-1)).toMatchObject({
      endpoint: "tree",
      request: { query: { ref: "v1.0", path: "modules", lastCommits: "cached" } },
    });
  });

  it("leaves an address with no ref to the page, which needs the repository for it", async () => {
    const { names } = recorder();
    warmCodePage(repo, "tree", "");
    await settle();
    expect(names()).toEqual([]);
  });
});
