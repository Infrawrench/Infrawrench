import { hostClient } from "@infrawrench/plugin-base/effect";
import { describe, expect, it } from "vitest";
import { GitHubClient } from "../client.js";
import { verifyGitHubCredentials } from "../preflight.js";
import { DeployKeyResourceType, MemberSshKeyResourceType } from "../resource-types.js";
import { splitDeployKeyId, sshKeyType } from "../ssh-keys.js";
import { credentials, ctxWith, makeHttp } from "./helpers.js";

// Not real keys: the blobs are filler, only the first word is ever read.
const ED25519 = "ssh-ed25519 AAAAexampleexampleexample deploy@ci";
const RSA = "ssh-rsa AAAAexampleexampleexampleexample";

function client(route: Parameters<typeof makeHttp>[0], owner = "org:octo-org") {
  const { http, calls } = makeHttp(route);
  return { c: hostClient(new GitHubClient(credentials(owner), { http })), calls };
}

const query = (body: unknown): string => (body as { query?: string } | undefined)?.query ?? "";

describe("sshKeyType", () => {
  it("keeps the first word of a public key and nothing else", () => {
    expect(sshKeyType(ED25519)).toBe("ssh-ed25519");
    expect(sshKeyType("  ecdsa-sha2-nistp256\tAAAA  ")).toBe("ecdsa-sha2-nistp256");
    expect(sshKeyType("")).toBeUndefined();
    expect(sshKeyType(undefined)).toBeUndefined();
  });
});

describe("deploy keys", () => {
  it("reads keys only for repositories GraphQL reports one on, across pages", async () => {
    const { c, calls } = client((url, _method, body) => {
      if (url.pathname === "/graphql") {
        const second = query(body).includes('after: "c1"');
        return {
          body: {
            data: {
              organization: {
                repositories: second
                  ? {
                      pageInfo: { hasNextPage: false, endCursor: null },
                      nodes: [
                        { nameWithOwner: "octo-org/api", deployKeys: { totalCount: 2 } },
                        // The token may not see this one's keys: the node comes back null.
                        null,
                      ],
                    }
                  : {
                      pageInfo: { hasNextPage: true, endCursor: "c1" },
                      nodes: [
                        { nameWithOwner: "octo-org/empty", deployKeys: { totalCount: 0 } },
                        { nameWithOwner: "octo-org/web", deployKeys: { totalCount: 1 } },
                      ],
                    },
              },
            },
            errors: second ? [{ type: "FORBIDDEN", message: "Resource not accessible" }] : [],
          },
        };
      }
      if (url.pathname === "/repos/octo-org/web/keys") {
        return {
          body: [
            {
              id: 11,
              key: ED25519,
              title: "ci",
              verified: true,
              read_only: true,
              enabled: true,
              added_by: "octocat",
              last_used: "2026-11-30T10:00:00Z",
              created_at: "2026-01-02T03:04:05Z",
            },
          ],
        };
      }
      if (url.pathname === "/repos/octo-org/api/keys") {
        return {
          body: [
            { id: 21, key: RSA, title: "deployer", verified: true, read_only: false },
            { id: 22, key: "", title: "odd", verified: false, read_only: true },
          ],
        };
      }
      return { status: 404, body: {} };
    });

    const keys = await c.listResources("deploy-key", "acc");
    expect(keys.map((k) => k.externalId).sort()).toEqual([
      "octo-org/api/21",
      "octo-org/api/22",
      "octo-org/web/11",
    ]);
    const web = keys.find((k) => k.externalId === "octo-org/web/11")!;
    expect(web.fields).toEqual({
      title: "ci",
      repository: "octo-org/web",
      keyType: "ssh-ed25519",
      writeAccess: false,
      verified: true,
      enabled: true,
      addedBy: "octocat",
      lastUsed: "2026-11-30T10:00:00Z",
      createdAt: "2026-01-02T03:04:05Z",
    });
    expect(web.resolvedOutputs).toEqual({ keyId: "11" });
    const api = keys.find((k) => k.externalId === "octo-org/api/21")!;
    expect(api.fields["keyType"]).toBe("ssh-rsa");
    expect(api.fields["writeAccess"]).toBe(true);
    // A key with nothing to read a type from has none, which reads as unknown.
    expect(keys.find((k) => k.externalId === "octo-org/api/22")!.fields["keyType"]).toBeUndefined();

    // The public key itself is never stored.
    expect(JSON.stringify(keys)).not.toContain("AAAAexample");
    // No call for the repository without keys.
    expect(calls.some((x) => x.url.pathname === "/repos/octo-org/empty/keys")).toBe(false);
    expect(query(calls[0]!.body)).toContain('organization(login: "octo-org")');
  });

  it("lists nothing when the token cannot read the organization's repositories", async () => {
    const { c } = client((url) =>
      url.pathname === "/graphql"
        ? {
            body: {
              data: { organization: null },
              errors: [{ type: "FORBIDDEN", message: "Resource not accessible" }],
            },
          }
        : { status: 404, body: {} },
    );
    expect(await c.listResources("deploy-key", "acc")).toEqual([]);
    expect(await c.listResources("member-ssh-key", "acc")).toEqual([]);
  });

  it("fails the list on a rate limit rather than reading it as none", async () => {
    const { c } = client(() => ({
      body: { errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] },
    }));
    await expect(c.listResources("deploy-key", "acc")).rejects.toThrow(/rate limit/i);
  });

  it("skips a repository that refuses its key list and keeps the rest", async () => {
    const { c } = client((url) => {
      if (url.pathname === "/graphql") {
        return {
          body: {
            data: {
              organization: {
                repositories: {
                  pageInfo: { hasNextPage: false },
                  nodes: [
                    { nameWithOwner: "octo-org/gone", deployKeys: { totalCount: 1 } },
                    { nameWithOwner: "octo-org/web", deployKeys: { totalCount: 1 } },
                  ],
                },
              },
            },
          },
        };
      }
      if (url.pathname === "/repos/octo-org/web/keys") {
        return { body: [{ id: 1, key: ED25519, title: "ci", read_only: true }] };
      }
      return { status: 404, body: { message: "Not Found" } };
    });
    const keys = await c.listResources("deploy-key", "acc");
    expect(keys.map((k) => k.externalId)).toEqual(["octo-org/web/1"]);
  });

  it("is not listed for an enterprise account", async () => {
    const { c, calls } = client(() => ({ status: 500, body: {} }), "enterprise:octo-ent");
    expect(await c.listResources("deploy-key", "acc")).toEqual([]);
    expect(await c.listResources("member-ssh-key", "acc")).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("deletes a key from its repository by numeric id", async () => {
    const { c, calls } = client(() => ({ status: 204 }));
    await c.deleteResource("deploy-key", "acc:deploy-key:octo-org/web/11", "acc");
    expect(calls[0]!.method).toBe("DELETE");
    expect(calls[0]!.url.pathname).toBe("/repos/octo-org/web/keys/11");

    await expect(
      c.deleteResource("deploy-key", "acc:deploy-key:octo-org/web/..%2Fhooks", "acc"),
    ).rejects.toThrow(/not a deploy key id/);
    expect(() => splitDeployKeyId("web/11")).toThrow(/owner\/repo\/key id/);
    expect(splitDeployKeyId("octo-org/web/11")).toEqual({
      repository: "octo-org/web",
      keyId: "11",
    });
  });
});

describe("member SSH keys", () => {
  it("lists each member's public keys by type and fingerprint", async () => {
    const { c, calls } = client((url) =>
      url.pathname === "/graphql"
        ? {
            body: {
              data: {
                organization: {
                  membersWithRole: {
                    pageInfo: { hasNextPage: false },
                    nodes: [
                      {
                        login: "octocat",
                        publicKeys: {
                          nodes: [
                            { key: ED25519, fingerprint: "SHA256:aaaaaaaaaaaaaaaaaaaaaaaa" },
                            { key: RSA, fingerprint: "SHA256:bbbbbbbbbbbbbbbbbbbbbbbb" },
                          ],
                        },
                      },
                      { login: "nokeys", publicKeys: { nodes: [] } },
                    ],
                  },
                },
              },
            },
          }
        : { status: 404, body: {} },
    );
    const keys = await c.listResources("member-ssh-key", "acc");
    expect(keys.map((k) => [k.externalId, k.fields["keyType"]])).toEqual([
      ["octocat/SHA256:aaaaaaaaaaaaaaaaaaaaaaaa", "ssh-ed25519"],
      ["octocat/SHA256:bbbbbbbbbbbbbbbbbbbbbbbb", "ssh-rsa"],
    ]);
    expect(keys[0]!.fields).toEqual({
      login: "octocat",
      keyType: "ssh-ed25519",
      fingerprint: "SHA256:aaaaaaaaaaaaaaaaaaaaaaaa",
    });
    expect(JSON.stringify(keys)).not.toContain("AAAAexample");
    expect(calls).toHaveLength(1);
  });
});

describe("declarations", () => {
  it("flag the key type for the cryptography inventory and never hold the key", () => {
    for (const type of [DeployKeyResourceType, MemberSshKeyResourceType]) {
      const flagged = type.fields.filter((f) => f.crypto);
      expect(flagged.map((f) => [f.key, f.crypto?.role])).toEqual([["keyType", "ssh-key"]]);
      expect(type.fields.map((f) => f.key)).not.toContain("key");
    }
    expect(DeployKeyResourceType.supportsDelete).toBe(true);
    expect(MemberSshKeyResourceType.supportsDelete).toBeFalsy();
  });

  it("reports a token that cannot read deploy keys as missing the permission", async () => {
    const { http } = makeHttp((url, _method, body) => {
      if (url.pathname !== "/graphql") return { status: 404, body: {} };
      return query(body).includes("deployKeys")
        ? {
            body: {
              data: {
                organization: { repositories: { pageInfo: {}, nodes: [null] } },
              },
              errors: [{ type: "FORBIDDEN", message: "Resource not accessible" }],
            },
          }
        : {
            body: {
              data: {
                organization: { membersWithRole: { pageInfo: {}, nodes: [{ login: "octocat" }] } },
              },
            },
          };
    });
    const result = await verifyGitHubCredentials(ctxWith(http));
    const byId = Object.fromEntries(result.checks.map((x) => [x.capabilityId, x]));
    expect(byId["deploy-keys"]).toMatchObject({
      status: "missing",
      missingPermissions: expect.arrayContaining([
        expect.objectContaining({ id: "administration:read" }),
      ]),
    });
    expect(byId["member-ssh-keys"]!.status).toBe("ok");
  });
});
