import { describe, expect, it } from "vitest";

import {
  ANY_GIT_JOB_TOKEN_AGENT,
  ANY_GIT_JOB_TOKEN_REF,
  ANY_GIT_JOB_TOKEN_WORKSPACE,
  GIT_JOB_TOKEN_MAX_TTL_SECONDS,
  GIT_JOB_TOKEN_PREFIX,
  isGitJobToken,
  isGitJobTokenRef,
  signGitJobToken,
  verifyGitJobToken,
  type GitJobTokenClaims,
} from "../git-job-token";

const KEY = "k".repeat(40);
const NOW = Date.UTC(2026, 10, 25, 12, 0, 0);
const SECONDS = Math.floor(NOW / 1000);

const claims = (over: Partial<GitJobTokenClaims> = {}): GitJobTokenClaims => ({
  repositoryId: "7b0e3a52-5a57-4d0f-9d0c-0a6c5e1d2f33",
  access: "read",
  runId: "run-1",
  expiresAt: SECONDS + 600,
  ...over,
});

describe("git job tokens", () => {
  it("round-trips its claims", async () => {
    const token = await signGitJobToken(KEY, claims(), NOW);
    expect(token.startsWith(GIT_JOB_TOKEN_PREFIX)).toBe(true);
    expect(isGitJobToken(token)).toBe(true);
    expect(await verifyGitJobToken(KEY, token, {}, NOW)).toEqual({ ok: true, claims: claims() });
  });

  it("is refused under another key", async () => {
    const token = await signGitJobToken(KEY, claims(), NOW);
    expect(await verifyGitJobToken("x".repeat(40), token, {}, NOW)).toEqual({
      ok: false,
      reason: "signature",
    });
  });

  it("is refused once it has expired, to the second", async () => {
    const token = await signGitJobToken(KEY, claims(), NOW);
    expect((await verifyGitJobToken(KEY, token, {}, NOW + 599_000)).ok).toBe(true);
    expect(await verifyGitJobToken(KEY, token, {}, NOW + 600_000)).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("is only good for its own repository", async () => {
    const token = await signGitJobToken(KEY, claims(), NOW);
    const own = await verifyGitJobToken(KEY, token, { repositoryId: claims().repositoryId }, NOW);
    expect(own.ok).toBe(true);
    expect(await verifyGitJobToken(KEY, token, { repositoryId: "another" }, NOW)).toEqual({
      ok: false,
      reason: "repository",
    });
  });

  it("does not write with a read token, and reads with a write one", async () => {
    const read = await signGitJobToken(KEY, claims(), NOW);
    const write = await signGitJobToken(KEY, claims({ access: "write" }), NOW);
    expect(await verifyGitJobToken(KEY, read, { access: "write" }, NOW)).toEqual({
      ok: false,
      reason: "access",
    });
    expect((await verifyGitJobToken(KEY, read, { access: "read" as const }, NOW)).ok).toBe(true);
    expect((await verifyGitJobToken(KEY, write, { access: "read" as const }, NOW)).ok).toBe(true);
    expect((await verifyGitJobToken(KEY, write, { access: "write" }, NOW)).ok).toBe(true);
  });

  it("refuses a payload changed after signing", async () => {
    const token = await signGitJobToken(KEY, claims(), NOW);
    const [, signature] = token.slice(GIT_JOB_TOKEN_PREFIX.length).split(".");
    const forged = btoa(
      JSON.stringify({ v: 1, repo: "another", access: "write", run: "run-1", exp: SECONDS + 600 }),
    )
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(
      await verifyGitJobToken(KEY, `${GIT_JOB_TOKEN_PREFIX}${forged}.${signature}`, {}, NOW),
    ).toEqual({ ok: false, reason: "signature" });
  });

  it("refuses anything that is not a token without throwing", async () => {
    for (const bad of [
      "",
      "iwj_",
      "iwj_abc",
      "iwj_.abc",
      "iwj_a.b.c",
      "iwj_!!!.???",
      "Bearer something",
      `iwj_${"a".repeat(2000)}.b`,
    ]) {
      expect(await verifyGitJobToken(KEY, bad, {}, NOW)).toEqual({
        ok: false,
        reason: "malformed",
      });
    }
  });

  it("keeps a token bound to a commit to that commit's archive", async () => {
    const commit = "c".repeat(40);
    const token = await signGitJobToken(KEY, claims({ commit }), NOW);
    expect(await verifyGitJobToken(KEY, token, { commit }, NOW)).toEqual({
      ok: true,
      claims: claims({ commit }),
    });
    // Smart HTTP and the raw route never name a commit, so they refuse it.
    expect(await verifyGitJobToken(KEY, token, {}, NOW)).toEqual({ ok: false, reason: "access" });
    expect(await verifyGitJobToken(KEY, token, { access: "read" as const }, NOW)).toEqual({
      ok: false,
      reason: "access",
    });
    expect(await verifyGitJobToken(KEY, token, { commit: "d".repeat(40) }, NOW)).toEqual({
      ok: false,
      reason: "access",
    });
    // An ordinary token still downloads an archive: it could clone the commit anyway.
    const plain = await signGitJobToken(KEY, claims(), NOW);
    expect((await verifyGitJobToken(KEY, plain, { commit }, NOW)).ok).toBe(true);
    await expect(signGitJobToken(KEY, claims({ commit: "main" }), NOW)).rejects.toThrow();
    // Never a way to write.
    const writing = await signGitJobToken(KEY, claims({ commit, access: "write" }), NOW);
    expect(await verifyGitJobToken(KEY, writing, { commit, access: "write" }, NOW)).toEqual({
      ok: false,
      reason: "access",
    });
  });

  it("keeps a token bound to a workspace to that workspace", async () => {
    const workspace = "0d0f7c1e-6f43-4a3e-8f37-5f8f3c1f1a10";
    const token = await signGitJobToken(KEY, claims({ workspace }), NOW);
    expect(await verifyGitJobToken(KEY, token, { workspace }, NOW)).toEqual({
      ok: true,
      claims: claims({ workspace }),
    });
    // A verifier that compares the claim itself gets it back, signed.
    expect(
      await verifyGitJobToken(KEY, token, { workspace: ANY_GIT_JOB_TOKEN_WORKSPACE }, NOW),
    ).toEqual({ ok: true, claims: claims({ workspace }) });
    // Smart HTTP, the raw route and the archive never name a workspace, so they refuse it.
    for (const expected of [
      {},
      { access: "read" as const },
      { repositoryId: claims().repositoryId },
      { commit: "c".repeat(40) },
      { workspace: "another-workspace" },
    ]) {
      expect(await verifyGitJobToken(KEY, token, expected, NOW)).toEqual({
        ok: false,
        reason: "access",
      });
    }
    // Writing its state is not writing the repository: nothing that pushes takes it.
    const applying = await signGitJobToken(KEY, claims({ workspace, access: "write" }), NOW);
    expect(await verifyGitJobToken(KEY, applying, { access: "write" }, NOW)).toEqual({
      ok: false,
      reason: "access",
    });
    expect((await verifyGitJobToken(KEY, applying, { workspace, access: "write" }, NOW)).ok).toBe(
      true,
    );
    // A workspace's state is reached with no other kind of token.
    const plain = await signGitJobToken(KEY, claims({ access: "write" }), NOW);
    for (const named of [workspace, ANY_GIT_JOB_TOKEN_WORKSPACE] as const) {
      expect(await verifyGitJobToken(KEY, plain, { workspace: named }, NOW)).toEqual({
        ok: false,
        reason: "access",
      });
    }
    // The claim is under the signature like the rest.
    const [payload, signature] = token.slice(GIT_JOB_TOKEN_PREFIX.length).split(".");
    const moved = btoa(
      atob(payload!.replace(/-/g, "+").replace(/_/g, "/")).replace(workspace, "another-workspace"),
    )
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(
      await verifyGitJobToken(
        KEY,
        `${GIT_JOB_TOKEN_PREFIX}${moved}.${signature}`,
        { workspace: ANY_GIT_JOB_TOKEN_WORKSPACE },
        NOW,
      ),
    ).toEqual({ ok: false, reason: "signature" });
    await expect(signGitJobToken(KEY, claims({ workspace: "" }), NOW)).rejects.toThrow();
    await expect(
      signGitJobToken(KEY, claims({ workspace, commit: "c".repeat(40) }), NOW),
    ).rejects.toThrow();
  });

  it("keeps a token bound to a branch where the push is confined to it", async () => {
    const ref = "refs/heads/work/fix-login";
    const token = await signGitJobToken(KEY, claims({ ref, access: "write" }), NOW);
    const bound = { ok: true, claims: claims({ ref, access: "write" }) };
    // Smart HTTP and the API confine the push themselves, so they name any ref.
    expect(await verifyGitJobToken(KEY, token, { ref: ANY_GIT_JOB_TOKEN_REF }, NOW)).toEqual(bound);
    expect(await verifyGitJobToken(KEY, token, { ref }, NOW)).toEqual(bound);
    expect(await verifyGitJobToken(KEY, token, { ref: "refs/heads/main" }, NOW)).toEqual({
      ok: false,
      reason: "access",
    });
    // Everything that does not enforce the branch refuses it: an archive, a
    // raw file, a workspace's state.
    const elsewhere: Array<Parameters<typeof verifyGitJobToken>[2]> = [
      {},
      { access: "read" as const },
      { commit: "c".repeat(40) },
      { workspace: ANY_GIT_JOB_TOKEN_WORKSPACE },
    ];
    for (const expected of elsewhere) {
      expect(await verifyGitJobToken(KEY, token, expected, NOW)).toEqual({
        ok: false,
        reason: "access",
      });
    }
    // A token without the claim is not refused where branch tokens are served.
    const plain = await signGitJobToken(KEY, claims({ access: "write" }), NOW);
    expect((await verifyGitJobToken(KEY, plain, { ref: ANY_GIT_JOB_TOKEN_REF }, NOW)).ok).toBe(
      true,
    );
  });

  it("refuses a branch token whose ref was changed, or that is bound to anything else too", async () => {
    const ref = "refs/heads/work/a";
    const token = await signGitJobToken(KEY, claims({ ref }), NOW);
    const [payload, signature] = token.slice(GIT_JOB_TOKEN_PREFIX.length).split(".");
    const changed = btoa(
      atob(payload!.replace(/-/g, "+").replace(/_/g, "/")).replace(ref, "refs/heads/main"),
    )
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(
      await verifyGitJobToken(
        KEY,
        `${GIT_JOB_TOKEN_PREFIX}${changed}.${signature}`,
        { ref: ANY_GIT_JOB_TOKEN_REF },
        NOW,
      ),
    ).toEqual({ ok: false, reason: "signature" });
    await expect(
      signGitJobToken(KEY, claims({ ref, commit: "c".repeat(40) }), NOW),
    ).rejects.toThrow();
    await expect(signGitJobToken(KEY, claims({ ref, workspace: "ws-1" }), NOW)).rejects.toThrow();
    for (const bad of ["main", "refs/tags/v1", "refs/heads/", "refs/heads/a..b", "refs/heads/a/"]) {
      await expect(signGitJobToken(KEY, claims({ ref: bad }), NOW), bad).rejects.toThrow();
    }
  });

  it("keeps an agent's token to where its branch's markers are served", async () => {
    const agent = "refs/heads/work/fix-login";
    const token = await signGitJobToken(KEY, claims({ agent, access: "write" }), NOW);
    const bound = { ok: true, claims: claims({ agent, access: "write" }) };
    expect(await verifyGitJobToken(KEY, token, { agent: ANY_GIT_JOB_TOKEN_AGENT }, NOW)).toEqual(
      bound,
    );
    expect(await verifyGitJobToken(KEY, token, { agent }, NOW)).toEqual(bound);
    // Another branch's markers.
    expect(await verifyGitJobToken(KEY, token, { agent: "refs/heads/main" }, NOW)).toEqual({
      ok: false,
      reason: "access",
    });
    // Git (which names any ref), an archive, a workspace and a plain check all refuse it.
    const others: Parameters<typeof verifyGitJobToken>[2][] = [
      {},
      { access: "read" as const },
      { ref: ANY_GIT_JOB_TOKEN_REF },
      { ref: agent },
      { commit: "c".repeat(40) },
      { workspace: ANY_GIT_JOB_TOKEN_WORKSPACE },
    ];
    for (const expect_ of others) {
      expect(await verifyGitJobToken(KEY, token, expect_, NOW)).toEqual({
        ok: false,
        reason: "access",
      });
    }
    // Another repository, and after its time.
    expect(
      await verifyGitJobToken(
        KEY,
        token,
        { agent: ANY_GIT_JOB_TOKEN_AGENT, repositoryId: "another" },
        NOW,
      ),
    ).toEqual({ ok: false, reason: "repository" });
    expect(
      await verifyGitJobToken(KEY, token, { agent: ANY_GIT_JOB_TOKEN_AGENT }, NOW + 600_000),
    ).toEqual({ ok: false, reason: "expired" });
    // A token without the claim is not made an agent's by a verifier that serves them.
    const plain = await signGitJobToken(KEY, claims({ access: "write" }), NOW);
    expect((await verifyGitJobToken(KEY, plain, { agent: ANY_GIT_JOB_TOKEN_AGENT }, NOW)).ok).toBe(
      true,
    );
  });

  it("does not sign an agent's token bound to anything else, or to what is not a branch", async () => {
    const agent = "refs/heads/work/a";
    await expect(signGitJobToken(KEY, claims({ agent, ref: agent }), NOW)).rejects.toThrow();
    await expect(
      signGitJobToken(KEY, claims({ agent, commit: "c".repeat(40) }), NOW),
    ).rejects.toThrow();
    await expect(signGitJobToken(KEY, claims({ agent, workspace: "ws-1" }), NOW)).rejects.toThrow();
    for (const bad of ["main", "refs/tags/v1", "refs/heads/a..b"]) {
      await expect(signGitJobToken(KEY, claims({ agent: bad }), NOW), bad).rejects.toThrow();
    }
  });

  it("keeps a secret files token to its commit's secret files, and refuses it everywhere else", async () => {
    const commit = "d".repeat(40);
    const token = await signGitJobToken(KEY, claims({ secretFiles: commit }), NOW);
    expect(await verifyGitJobToken(KEY, token, { secretFiles: commit }, NOW)).toEqual({
      ok: true,
      claims: claims({ secretFiles: commit }),
    });
    // Another commit's files.
    expect(await verifyGitJobToken(KEY, token, { secretFiles: "e".repeat(40) }, NOW)).toEqual({
      ok: false,
      reason: "access",
    });
    // Smart HTTP (plain, or confining a branch), raw files, an archive, a
    // workspace's state and an agent's markers all refuse it.
    const others: Parameters<typeof verifyGitJobToken>[2][] = [
      {},
      { access: "read" as const },
      { ref: ANY_GIT_JOB_TOKEN_REF },
      { commit },
      { workspace: ANY_GIT_JOB_TOKEN_WORKSPACE },
      { agent: ANY_GIT_JOB_TOKEN_AGENT },
    ];
    for (const expect_ of others) {
      expect(await verifyGitJobToken(KEY, token, expect_, NOW)).toEqual({
        ok: false,
        reason: "access",
      });
    }
    // The route that serves secret files takes no other kind of token.
    const plain = await signGitJobToken(KEY, claims(), NOW);
    expect(await verifyGitJobToken(KEY, plain, { secretFiles: commit }, NOW)).toEqual({
      ok: false,
      reason: "access",
    });
    const archive = await signGitJobToken(KEY, claims({ commit }), NOW);
    expect(await verifyGitJobToken(KEY, archive, { secretFiles: commit }, NOW)).toEqual({
      ok: false,
      reason: "access",
    });
  });

  it("does not sign a secret files token that writes, is bound to anything else, or names no commit", async () => {
    const commit = "d".repeat(40);
    await expect(
      signGitJobToken(KEY, claims({ secretFiles: commit, access: "write" }), NOW),
    ).rejects.toThrow();
    await expect(
      signGitJobToken(KEY, claims({ secretFiles: commit, commit }), NOW),
    ).rejects.toThrow();
    await expect(
      signGitJobToken(KEY, claims({ secretFiles: commit, workspace: "ws-1" }), NOW),
    ).rejects.toThrow();
    await expect(
      signGitJobToken(KEY, claims({ secretFiles: commit, ref: "refs/heads/main" }), NOW),
    ).rejects.toThrow();
    await expect(
      signGitJobToken(KEY, claims({ secretFiles: commit, agent: "refs/heads/main" }), NOW),
    ).rejects.toThrow();
    for (const bad of ["main", "D".repeat(40), "d".repeat(39)]) {
      await expect(signGitJobToken(KEY, claims({ secretFiles: bad }), NOW), bad).rejects.toThrow();
    }
  });

  it("takes only plain branch names as a token's ref", () => {
    for (const good of ["refs/heads/main", "refs/heads/work/fix-1", "refs/heads/a.b_c-d"]) {
      expect(isGitJobTokenRef(good), good).toBe(true);
    }
    for (const bad of [
      "refs/tags/v1",
      "refs/pull/1/head",
      "refs/heads/.hidden",
      "refs/heads/a/.b",
      "refs/heads/a//b",
      "refs/heads/a.lock",
      "refs/heads/a b",
      "refs/heads/a@{1}",
      "refs/heads/a.",
      `refs/heads/${"a".repeat(200)}`,
    ]) {
      expect(isGitJobTokenRef(bad), bad).toBe(false);
    }
  });

  it("does not sign what no verifier would take", async () => {
    await expect(signGitJobToken(KEY, claims({ repositoryId: "" }), NOW)).rejects.toThrow();
    await expect(signGitJobToken(KEY, claims({ expiresAt: SECONDS }), NOW)).rejects.toThrow();
    await expect(
      signGitJobToken(KEY, claims({ expiresAt: SECONDS + GIT_JOB_TOKEN_MAX_TTL_SECONDS + 1 }), NOW),
    ).rejects.toThrow();
    await expect(
      signGitJobToken(KEY, claims({ access: "admin" as unknown as "read" }), NOW),
    ).rejects.toThrow();
    await expect(signGitJobToken("short", claims(), NOW)).rejects.toThrow(/at least 32/);
  });
});
