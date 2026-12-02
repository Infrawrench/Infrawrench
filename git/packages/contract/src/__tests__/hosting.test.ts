import { Context, Schema } from "effect";
import { HttpApi } from "effect/http-api";
import { describe, expect, it } from "vitest";
import {
  Authentication,
  BranchDeployments,
  GitApi,
  RepositoryAccess,
  RequiredAccess,
  RequiresUser,
} from "../index";

interface Found {
  readonly method: string;
  readonly path: string;
  readonly annotations: Context.Context<never>;
  readonly middleware: ReadonlySet<unknown>;
}

const find = (group: string, name: string): Found => {
  let found: Found | undefined;
  HttpApi.reflect(GitApi, {
    onGroup: () => {},
    onEndpoint: ({ group: g, endpoint, mergedAnnotations, middleware }) => {
      if (g.identifier === group && endpoint.identifier === name) {
        found = {
          method: endpoint.method,
          path: endpoint.path,
          annotations: mergedAnnotations,
          middleware,
        };
      }
    },
  });
  if (!found) throw new Error(`${group}.${name} is not in GitApi`);
  return found;
};

describe("hosting.branchDeployments", () => {
  const endpoint = find("hosting", "branchDeployments");

  it("is a read of the repository in the path, behind both gates", () => {
    expect(endpoint.method).toBe("GET");
    expect(endpoint.path).toBe("/api/repos/:owner/:repo/branches/:branch/hosting");
    expect(Context.get(endpoint.annotations, RequiredAccess)).toBe("read");
    expect(endpoint.middleware.has(RepositoryAccess)).toBe(true);
    expect(endpoint.middleware.has(Authentication)).toBe(true);
  });

  it("needs no signed-in person, like every other read of a public repository", () => {
    expect(Context.get(endpoint.annotations, RequiresUser)).toBeFalsy();
  });

  it("decodes a deployment, and an empty answer", () => {
    const decode = Schema.decodeUnknownSync(BranchDeployments);
    expect(decode({ deployments: [] })).toEqual({ deployments: [] });
    const one = {
      projectName: "Shop",
      projectSlug: "shop",
      environmentName: "feature/a",
      environmentKind: "preview",
      url: "https://shop--feature-a.example.app",
      productionBranch: "main",
      appUrl: null,
      release: {
        number: 3,
        status: "live",
        statusLabel: "Live",
        commitSha: "a".repeat(40),
        commitMessage: "Add checkout",
        createdAt: "2026-12-02T10:00:00.000Z",
        liveAt: "2026-12-02T10:02:00.000Z",
        steps: [{ step: "build", label: "Build", status: "done", message: null }],
        planSummary: "1 service changed",
        planLines: null,
      },
    };
    expect(decode({ deployments: [one] }).deployments[0]?.release?.number).toBe(3);
    expect(() =>
      decode({ deployments: [{ ...one, release: { ...one.release, status: "exploded" } }] }),
    ).toThrow();
  });
});
