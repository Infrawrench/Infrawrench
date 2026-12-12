import { describe, expect, it } from "vitest";
import type { GithubRepositoryChoice } from "@infrawrench/git-contract";
import { matchRepositories } from "../BulkGithubSync";

const choice = (
  owner: string,
  name: string,
  extra: Partial<GithubRepositoryChoice> = {},
): GithubRepositoryChoice => ({
  installationId: 1,
  id: owner.length * 100 + name.length,
  owner,
  name,
  private: true,
  defaultBranch: "main",
  admin: true,
  linked: false,
  ...extra,
});

describe("matchRepositories", () => {
  it("matches exact owner/name when source is provided", () => {
    const matches = matchRepositories(
      [
        { name: "api", visibility: "private" },
        { name: "web", visibility: "public" },
      ],
      [choice("acme", "api"), choice("other", "api"), choice("acme", "web", { linked: true })],
      "acme",
    );
    expect(matches[0]?.github?.owner).toBe("acme");
    expect(matches[1]?.github?.linked).toBe(true);
  });

  it("matches uniquely by name when source is blank and leaves ambiguous names unmatched", () => {
    const matches = matchRepositories(
      [
        { name: "unique-repo", visibility: "private" },
        { name: "common", visibility: "private" },
      ],
      [choice("acme", "unique-repo"), choice("acme", "common"), choice("other", "common")],
      "",
    );
    expect(matches[0]?.github?.owner).toBe("acme");
    expect(matches[1]?.github).toBeNull();
  });
});
