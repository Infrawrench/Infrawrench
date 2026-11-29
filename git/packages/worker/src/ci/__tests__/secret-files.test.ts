import { describe, expect, it, vi } from "vitest";
import type { JobTokenClaims } from "../../auth/job-token";
import type { SecretEvent } from "../../db/secret-readers";
import type { RepositoryWithOwner } from "../../db/repositories";
import type { RevealedSecretFile } from "../../repo/queries/secrets";
import { type CiSecretFilesDeps, ciSecretFiles, listCiSecretFiles } from "../secret-files";

const COMMIT = "c".repeat(40);
const TOKEN = "iwj_test-token.signature";
const CANARY = "pw-canary-0123456789";

const claims = (over: Partial<JobTokenClaims> = {}): JobTokenClaims => ({
  repositoryId: "repo_1",
  write: false,
  runId: "run_1",
  expiresAt: 0,
  workspaceId: null,
  ref: null,
  agentRef: null,
  secretFilesCommit: COMMIT,
  ...over,
});

const repository = {
  repository: { id: "repo_1", name: "infra" },
  owner: { id: "ns_1", slug: "acme", organizationId: "org_1" },
} as unknown as RepositoryWithOwner;

const file = (path: string, over: Partial<RevealedSecretFile> = {}): RevealedSecretFile => ({
  path,
  commitOid: COMMIT,
  blobOid: "b".repeat(40),
  mode: "structured",
  ids: ["id1"],
  purged: [],
  missing: [],
  content: new TextEncoder().encode(`password: ${CANARY}\n`),
  ...over,
});

function setup(over: Partial<CiSecretFilesDeps> = {}) {
  const recorded: SecretEvent[] = [];
  const revealSecrets = vi.fn(async (input: { paths: readonly string[] }) =>
    input.paths.map((path) => {
      if (path === "plain.txt") return file(path, { mode: null, ids: [], content: null });
      if (path === "purged.yaml") return file(path, { purged: ["id1"], content: null });
      if (path === "missing.yaml") return file(path, { missing: ["id1"] });
      if (path === "big.bin") {
        return file(path, { mode: "file", content: new Uint8Array(64 * 1024 + 1) });
      }
      return file(path);
    }),
  );
  const secretFiles = vi.fn(async () => ({
    files: [
      { path: "infra/prod.tfvars", mode: "file" as const, purged: false },
      { path: "infra/modules/x.tfvars", mode: "file" as const, purged: false },
      { path: "config/prod.yaml", mode: "structured" as const, purged: false },
    ],
    truncated: false,
  }));
  const verify = vi.fn(async (_token: string, expect: { secretFiles?: string }) =>
    expect.secretFiles === COMMIT ? claims() : null,
  );
  const lendOn = vi.fn(async (_repo: string, branch: string) =>
    branch === "main" ? { pattern: "main" } : null,
  );
  const deps: CiSecretFilesDeps = {
    verify,
    repository: async (id) => (id === "repo_1" ? repository : null),
    lendOn,
    reader: () => ({ revealSecrets, secretFiles }) as never,
    record: (events) => recorded.push(...events),
    ...over,
  };
  return { deps, recorded, revealSecrets, secretFiles, verify, lendOn };
}

const post = (body: unknown, path = "/-/ci/secret-files", token: string | null = TOKEN) =>
  new Request(`https://git.example.test${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
  });

describe("POST /-/ci/secret-files", () => {
  it("answers each file's plaintext, refuses what it cannot lend whole, and records the reveal", async () => {
    const { deps, recorded } = setup();
    const response = await ciSecretFiles(
      post({
        commit: COMMIT,
        branch: "main",
        paths: ["config/prod.yaml", "plain.txt", "purged.yaml", "missing.yaml", "big.bin"],
      }),
      deps,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const body = (await response.json()) as { files: Array<Record<string, string>> };
    expect(body.files[0]).toEqual({
      path: "config/prod.yaml",
      mode: "structured",
      content: btoa(`password: ${CANARY}\n`),
    });
    expect(body.files.slice(1).map((f) => [f["path"], typeof f["refused"]])).toEqual([
      ["plain.txt", "string"],
      ["purged.yaml", "string"],
      ["missing.yaml", "string"],
      ["big.bin", "string"],
    ]);
    // A refusal names the file and never a value.
    for (const f of body.files.slice(1)) expect(f["refused"]).not.toContain(CANARY);
    expect(recorded).toEqual([
      {
        repositoryId: "repo_1",
        userId: null,
        action: "ci",
        path: "config/prod.yaml",
        commitOid: COMMIT,
        via: "run_1",
      },
    ]);
  });

  it("reads nothing when lending is off for the branch", async () => {
    const { deps, revealSecrets, recorded } = setup();
    const response = await ciSecretFiles(
      post({ commit: COMMIT, branch: "feature/x", paths: ["config/prod.yaml"] }),
      deps,
    );
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: string }).error).toContain("Secret files settings");
    expect(revealSecrets).not.toHaveBeenCalled();
    expect(recorded).toEqual([]);
  });

  it("takes only a token for the commit it is asked about, and reads nothing without one", async () => {
    const { deps, revealSecrets, verify } = setup();
    const other = "d".repeat(40);
    expect(
      (await ciSecretFiles(post({ commit: other, branch: "main", paths: ["a"] }), deps)).status,
    ).toBe(401);
    expect(verify).toHaveBeenCalledWith(TOKEN, { secretFiles: other });
    expect(
      (
        await ciSecretFiles(
          post({ commit: COMMIT, branch: "main", paths: ["a"] }, undefined, null),
          deps,
        )
      ).status,
    ).toBe(401);
    expect(revealSecrets).not.toHaveBeenCalled();
  });

  it("refuses a body that is not one commit, one branch and 1 to 32 clean paths", async () => {
    const { deps, revealSecrets } = setup();
    for (const body of [
      { commit: "main", branch: "main", paths: ["a"] },
      { commit: COMMIT, branch: "", paths: ["a"] },
      { commit: COMMIT, branch: "main", paths: [] },
      { commit: COMMIT, branch: "main", paths: ["../etc/passwd"] },
      { commit: COMMIT, branch: "main", paths: ["/abs"] },
      { commit: COMMIT, branch: "main", paths: ["a//b"] },
      { commit: COMMIT, branch: "main", paths: ["a", "a"] },
      { commit: COMMIT, branch: "main", paths: Array.from({ length: 33 }, (_, i) => `f${i}`) },
      [],
    ]) {
      expect((await ciSecretFiles(post(body), deps)).status, JSON.stringify(body)).toBe(400);
    }
    expect(revealSecrets).not.toHaveBeenCalled();
  });

  it("answers 404 for a repository that is gone", async () => {
    const { deps } = setup({ repository: async () => null });
    const response = await ciSecretFiles(
      post({ commit: COMMIT, branch: "main", paths: ["a"] }),
      deps,
    );
    expect(response.status).toBe(404);
  });
});

describe("POST /-/ci/secret-files/list", () => {
  it("lists the secret files directly in a directory, with a plain read token", async () => {
    const { deps } = setup({
      verify: vi.fn(async (_token: string, expect: { secretFiles?: string }) =>
        expect.secretFiles === undefined ? claims({ secretFilesCommit: null }) : null,
      ),
    });
    const response = await listCiSecretFiles(
      post({ commit: COMMIT, directory: "infra" }, "/-/ci/secret-files/list"),
      deps,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      commit: COMMIT,
      files: [{ path: "infra/prod.tfvars", mode: "file" }],
      truncated: false,
    });
    expect(deps.verify).toHaveBeenCalledWith(TOKEN, {});
    const root = await listCiSecretFiles(
      post({ commit: COMMIT, directory: "" }, "/-/ci/secret-files/list"),
      deps,
    );
    expect(((await root.json()) as { files: unknown[] }).files).toEqual([]);
  });
});
