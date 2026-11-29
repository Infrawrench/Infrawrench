import { describe, expect, it } from "vitest";
import type { RepoAccess } from "../access";
import type { Principal } from "../principal";
import { decideSecretAccess, makeSecretAccess } from "../secret-access";

const person = (via: "session" | "token" = "session"): Principal => ({
  kind: "user",
  userId: "u",
  via,
  scopes: via === "token" ? ["repo:read"] : null,
  credentialId: null,
});
const REPO = {
  id: "r",
  visibility: "private",
  archived: false,
  owner: { kind: "org", organizationId: "o" },
} as const;

describe("secretAccess", () => {
  it("decides from the credential, the person and the list", () => {
    const cases: Array<[Principal, RepoAccess, RepoAccess, boolean, string]> = [
      [person(), "admin", "admin", false, "read"],
      [person(), "write", "write", true, "read"],
      [person(), "write", "write", false, "write"],
      [person(), "read", "read", false, "none"],
      [person(), "read", "read", true, "read"],
      [person(), "none", "admin", true, "none"],
      [person("token"), "write", "admin", false, "read"],
      [
        { kind: "api-key", apiKeyId: "k", organizationId: "o", userId: "u", permissions: [] },
        "admin",
        "none",
        false,
        "write",
      ],
      [{ kind: "job", repositoryId: "r", write: true, runId: null }, "write", "none", true, "none"],
      [
        { kind: "deploy-key", keyId: "d", repositoryId: "r", readOnly: false },
        "write",
        "none",
        false,
        "none",
      ],
      [{ kind: "anonymous" }, "read", "none", false, "none"],
    ];
    for (const [principal, credential, personLevel, listed, want] of cases) {
      expect(
        decideSecretAccess(principal, { credential, person: personLevel, listed }),
        JSON.stringify([principal.kind, credential, personLevel, listed]),
      ).toBe(want);
    }
  });

  it("asks for the person's own level behind a token, and only reads the list when it matters", async () => {
    const asked: string[] = [];
    const access = makeSecretAccess({
      repoAccess: async (principal) => {
        asked.push(principal.kind === "user" ? principal.via : principal.kind);
        return principal.kind === "user" && principal.via === "token" ? "write" : "admin";
      },
      isSecretReader: async () => {
        asked.push("list");
        return false;
      },
      agentSessionStarter: async () => null,
    });
    expect(await access(person("token"), REPO)).toBe("read");
    expect(asked).toEqual(["token", "ssh-key"]);
  });

  it("gives an agent session's branch token what the person who started it gets, asked each time", async () => {
    const readers = new Set(["starter"]);
    const access = makeSecretAccess({
      repoAccess: async (principal) =>
        principal.kind === "user"
          ? principal.userId === "starter" || principal.userId === "writer"
            ? "write"
            : "none"
          : "write",
      isSecretReader: async (_repo, userId) => readers.has(userId),
      agentSessionStarter: async (_repo, session, ref) =>
        ref === "refs/heads/work/x"
          ? (({ s1: "starter", s2: "writer" } as Record<string, string>)[session] ?? null)
          : null,
    });
    const job = (runId: string, ref: string | null, write = true): Principal => ({
      kind: "job",
      repositoryId: "r",
      write,
      runId,
      ...(ref ? { ref } : {}),
    });
    expect(await access(job("agent:s1", "refs/heads/work/x"), REPO)).toBe("read");
    expect(await access(job("agent:s2", "refs/heads/work/x"), REPO)).toBe("write");
    expect(await access(job("agent:s2", "refs/heads/work/x", false), REPO)).toBe("none");
    expect(await access(job("agent:s1", "refs/heads/other"), REPO)).toBe("none");
    expect(await access(job("run-7", "refs/heads/work/x"), REPO)).toBe("none");
    expect(await access(job("agent:s1", null), REPO)).toBe("none");
    // The reader is removed: the session's next call is refused.
    readers.delete("starter");
    expect(await access(job("agent:s1", "refs/heads/work/x"), REPO)).toBe("write");
  });
});
