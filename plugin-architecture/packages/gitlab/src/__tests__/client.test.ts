import { pathEncode } from "@infrawrench/plugin-base";
import { hostClient, hostPlugin } from "@infrawrench/plugin-base/effect";
import { describe, expect, it, onTestFinished } from "vitest";
import { GitLabApiError, gitlabApi, resolveBaseUrl, statusOf } from "../api.js";
import { FANOUT_LIMIT, GitLabClient, cleanTrace, parseListish, splitVariable } from "../client.js";
import { hookEventFlags, parseVariableLines } from "../inputs.js";
import { describeLevels, mapDeployKey, mapVariable } from "../mappers.js";
import { jobSeries, percentile, pipelineSeries, projectSeries } from "../metrics.js";
import { plugin } from "../plugin.js";
import { parseStatusFeed } from "../status-feed.js";
import { gitlabTerraformExport } from "../terraform.js";
import type { Call } from "./helpers.js";
import { makeHttp, makeSecrets } from "./helpers.js";

const ACC = "acc";

/** What a list says it left unread, through the same hook a host sets. */
function collectUnread() {
  const seen: unknown[] = [];
  const hook = Symbol.for("infrawrench.unreadListPart");
  Reflect.set(globalThis, hook, (part: unknown) => seen.push(part));
  onTestFinished(() => {
    Reflect.deleteProperty(globalThis, hook);
  });
  return () => seen;
}

function client(
  route: (call: Call) => unknown,
  creds: Record<string, string> = {},
  extra: object = {},
) {
  const { http, calls } = makeHttp(route);
  const c = hostClient(
    new GitLabClient({ url: "https://gitlab.example.com", token: "glpat-x", ...creds }, {
      http,
      ...extra,
    } as never),
  );
  return { c, calls };
}

describe("a deploy key's type", () => {
  const project = { kind: "project" as const, id: 7, path: "acme/api" };
  // A made-up key body: only its first word is read.
  const key = (type: string) => `${type} AAAAnotarealkeybody deploy@example`;

  it("is the first word of the public key, and the key itself is not kept", () => {
    const mapped = mapDeployKey(ACC, project, { id: 1, title: "ci", key: key("ssh-ed25519") });
    expect(mapped.fields["keyType"]).toBe("ssh-ed25519");
    expect(JSON.stringify(mapped)).not.toContain("AAAAnotarealkeybody");
    expect(
      mapDeployKey(ACC, project, { id: 2, title: "old", key: `  ${key("ssh-rsa")}` }).fields[
        "keyType"
      ],
    ).toBe("ssh-rsa");
  });

  it("is left out when GitLab returns no key", () => {
    expect(mapDeployKey(ACC, project, { id: 3, title: "bare" }).fields["keyType"]).toBeUndefined();
  });
});

describe("base URL", () => {
  it("normalises what people paste", () => {
    expect(resolveBaseUrl("")).toBe("https://gitlab.com");
    expect(resolveBaseUrl("gitlab.example.com")).toBe("https://gitlab.example.com");
    expect(resolveBaseUrl("https://gitlab.example.com/api/v4/")).toBe("https://gitlab.example.com");
    expect(resolveBaseUrl("https://example.com/gitlab/")).toBe("https://example.com/gitlab");
    expect(() => resolveBaseUrl("ftp://x")).toThrow(/https/);
    expect(() => resolveBaseUrl("https://user:pw@gitlab.com")).toThrow(/token field/);
  });

  it("refuses plain http on the cloud host", () => {
    expect(plugin.validateServerCredentials!({ url: "http://10.0.0.1" })).toMatch(/https/);
    expect(plugin.validateServerCredentials!({ url: "gitlab.com" })).toBeNull();
  });
});

describe("a list answered with something else", () => {
  it.each([
    ["an object", { message: "maintenance" }, "it was an object with message"],
    ["no body", { status: 204 }, "it was nothing"],
  ])("refuses %s rather than end the list", async (_name, reply, said) => {
    const { c } = client(() => reply);
    await expect(c.listResources("project", ACC)).rejects.toThrow(said);
  });

  it("refuses it on a later page too, rather than return the first", async () => {
    const { c } = client((call) =>
      call.url.searchParams.get("page") === "1"
        ? { body: [{ id: 1, path_with_namespace: "a/b" }], headers: { "x-next-page": "2" } }
        : { message: "maintenance" },
    );
    await expect(c.listResources("project", ACC)).rejects.toThrow("is not a list");
  });

  it("does not let a bad page of subgroups shrink the group list", async () => {
    const { c } = client(
      (call) =>
        call.url.pathname.endsWith("/descendant_groups")
          ? { message: "maintenance" }
          : { id: 1, full_path: "g" },
      { group: "g" },
    );
    await expect(c.listResources("group", ACC)).rejects.toThrow("is not a list");
  });
});

describe("a next page header that is not a number", () => {
  it("stays on the instance and carries on from the page it knows", async () => {
    const { c, calls } = client((call) =>
      call.url.searchParams.get("page") === "1"
        ? {
            body: Array.from({ length: 100 }, (_, i) => ({ id: i, path_with_namespace: `a/${i}` })),
            headers: { "x-next-page": "https://evil.example/projects" },
          }
        : { body: [] },
    );
    await expect(c.listResources("project", ACC)).resolves.toHaveLength(100);
    expect(new Set(calls.map((call) => call.url.origin))).toEqual(
      new Set(["https://gitlab.example.com"]),
    );
  });
});

describe("the projects whose reports are read", () => {
  const projects = (n: number) => ({
    body: Array.from({ length: n }, (_, i) => ({ id: i + 1, path_with_namespace: `a/p${i + 1}` })),
    headers: { "x-next-page": "" },
  });
  const reports = (n: number) => {
    const read: string[] = [];
    const scanned: string[] = [];
    const { c, calls } = client((call) => {
      if (call.url.pathname === "/api/v4/projects") return projects(n);
      if (call.url.pathname !== "/api/graphql") throw new Error(`unexpected ${call.url}`);
      const { fullPath, ids } = (call.body as { variables: { fullPath?: string; ids?: string[] } })
        .variables;
      if (fullPath) read.push(fullPath);
      scanned.push(...(ids ?? []));
      return ids
        ? { data: { projects: { nodes: [] } } }
        : {
            data: {
              scope: {
                userPermissions: { readSecurityResource: true },
                vulnerabilities: { nodes: [], pageInfo: { hasNextPage: false } },
              },
            },
          };
    });
    return { c, calls, read, scanned };
  };

  it("reads the vulnerability report of a project past the 100 most active", async () => {
    const { c, read } = reports(101);
    await c.listVulnerabilityFindings!(ACC);
    expect(read).toHaveLength(101);
    expect(read).toContain("a/p101");
  });

  it("reads the secret findings of a project past the 100 most active", async () => {
    const { c, scanned } = reports(101);
    await c.listLeakedSecrets!({ limit: 100, includeResolved: false });
    expect(scanned).toContain("gid://gitlab/Project/101");
  });

  it("refuses past 1,000 projects, rather than close the findings of the rest", async () => {
    const { c, calls } = reports(1001);
    await expect(c.listVulnerabilityFindings!(ACC)).rejects.toThrow(
      "GitLab: /projects has more than Infrawrench reads. It stopped at 1000 items",
    );
    await expect(c.listLeakedSecrets!({ limit: 100, includeResolved: false })).rejects.toThrow(
      "has more than Infrawrench reads",
    );
    expect(calls.filter((x) => x.url.pathname === "/api/graphql")).toEqual([]);
  });

  it("lists children for the 100 most active projects, and says which it left unread", async () => {
    const { c, calls } = client((call) =>
      call.url.pathname === "/api/v4/projects" ? projects(102) : [],
    );
    const unread = collectUnread();
    await c.listResources("environment", ACC);
    const asked = calls.filter((x) => x.url.pathname.endsWith("/environments"));
    expect(asked).toHaveLength(FANOUT_LIMIT);
    expect(unread()).toEqual([{ parentResourceIds: [`${ACC}:project:101`, `${ACC}:project:102`] }]);
  });

  it("lists children for every project where the host keeps no track of the rest", async () => {
    const { c, calls } = client((call) =>
      call.url.pathname === "/api/v4/projects" ? projects(102) : [],
    );
    await c.listResources("environment", ACC);
    expect(calls.filter((x) => x.url.pathname.endsWith("/environments"))).toHaveLength(102);
  });

  it("reads every project's runners where the host keeps no track of the rest", async () => {
    const { c, calls } = client(
      (call) => {
        if (call.url.pathname.endsWith("/projects")) return projects(101);
        if (call.url.pathname === "/api/v4/groups/g") return { id: 1, full_path: "g" };
        return [];
      },
      { group: "g" },
    );
    await c.listResources("runner", ACC);
    const asked = calls.filter((x) => /\/projects\/\d+\/runners$/.test(x.url.pathname));
    expect(asked.length).toBeGreaterThan(FANOUT_LIMIT);
  });

  it("says nothing when it read every project", async () => {
    const { c } = client((call) => (call.url.pathname === "/api/v4/projects" ? projects(100) : []));
    const unread = collectUnread();
    await c.listResources("environment", ACC);
    expect(unread()).toEqual([]);
  });

  it("names the projects the same way its children name their parent", async () => {
    const { c } = client((call) => {
      if (call.url.pathname === "/api/v4/projects") return projects(1);
      return call.url.pathname.endsWith("/environments") ? [{ id: 7, name: "prod" }] : [];
    });
    const [env] = await c.listResources("environment", ACC);
    expect(env?.parentResourceId).toBe(`${ACC}:project:1`);
  });

  it("leaves every runner of a group-scoped account alone, since a runner names no parent", async () => {
    const { c } = client(
      (call) => {
        if (call.url.pathname.endsWith("/projects")) return projects(101);
        if (call.url.pathname === "/api/v4/groups/g") return { id: 1, full_path: "g" };
        return [];
      },
      { group: "g" },
    );
    const unread = collectUnread();
    await c.listResources("runner", ACC);
    expect(unread()).toEqual([{ idPrefixes: [`${ACC}:runner:`] }]);
  });
});

describe("a list past its cap", () => {
  const endless = {
    body: [{ id: 1, path_with_namespace: "a/b" }],
    headers: { "x-next-page": "2" },
  };

  it("refuses an inventory list past 100 pages, rather than prune the rest", async () => {
    const { c, calls } = client(() => endless);
    await expect(c.listResources("project", ACC)).rejects.toThrow(
      "GitLab: /projects has more than Infrawrench reads. It stopped at 100 pages (100 items)",
    );
    expect(calls).toHaveLength(100);
  });

  it("reads a project's children past the 2 pages it used to stop at", async () => {
    const { c } = client((call) => {
      if (call.url.pathname === "/api/v4/projects") return [{ id: 1, path_with_namespace: "a/b" }];
      const page = Number(call.url.searchParams.get("page"));
      return {
        body: [{ id: page, name: `env${page}` }],
        headers: { "x-next-page": page < 5 ? String(page + 1) : "" },
      };
    });
    await expect(c.listResources("environment", ACC)).resolves.toHaveLength(5);
  });

  it("lets a chart read as far as it can", async () => {
    const { http } = makeHttp(() => endless);
    const ctx = { baseUrl: "https://gitlab.example.com", token: "t", http };
    const range = { startMs: 0, endMs: 1 };
    await expect(projectSeries(ctx, pathEncode(1), range)).resolves.toBeInstanceOf(Array);
  });

  it("lets a pipeline's detail show its first jobs", async () => {
    const { c, calls } = client((call) =>
      call.url.pathname.endsWith("/jobs") ? endless : { id: 1, path_with_namespace: "a/b" },
    );
    await expect(c.getResource("pipeline", "acc:pipeline:1/2", ACC)).resolves.toBeDefined();
    expect(calls.filter((call) => call.url.pathname.endsWith("/jobs"))).toHaveLength(3);
  });
});

describe("transport", () => {
  it("sends PRIVATE-TOKEN and follows X-Next-Page", async () => {
    const { http, calls } = makeHttp((call) => {
      expect(call.headers["PRIVATE-TOKEN"]).toBe("tok");
      const page = call.url.searchParams.get("page");
      expect(call.url.searchParams.get("per_page")).toBe("100");
      return page === "1"
        ? { body: [{ id: 1 }], headers: { "X-Next-Page": "2" } }
        : { body: [{ id: 2 }], headers: { "X-Next-Page": "" } };
    });
    const out = await gitlabApi({ baseUrl: "https://g.example", token: "tok", http }).getAll(
      "/projects",
      null,
    );
    expect(out.map((x) => x.id)).toEqual([1, 2]);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url.pathname).toBe("/api/v4/projects");
  });

  it("throws with a numeric status and GitLab's message", async () => {
    const { c } = client(() => ({ status: 403, body: { message: "403 Forbidden" } }));
    const err = await c.getResource("runner", "acc:runner:5", ACC).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitLabApiError);
    expect(statusOf(err)).toBe(403);
    expect((err as Error).message).toMatch(/403 Forbidden/);
  });

  it("flattens field-map validation errors", async () => {
    const { c } = client(() => ({
      status: 400,
      body: { message: { key: ["has already been taken"] } },
    }));
    await expect(
      c.createResource("project-variable", ACC, { project: "7", key: "A", value: "v" }),
    ).rejects.toThrow(/key has already been taken/);
  });
});

describe("group picker", () => {
  it("checks the token and lists groups by path", async () => {
    const { http } = makeHttp((call) => {
      if (call.url.pathname === "/api/v4/user") return { id: 1, username: "me" };
      expect(call.url.searchParams.get("min_access_level")).toBe("10");
      return [
        { id: 2, full_path: "acme/platform", name: "platform" },
        { id: 1, full_path: "acme", name: "acme" },
      ];
    });
    const options = await hostPlugin(plugin).listCredentialOptions!(
      "group",
      { token: "t", url: "gitlab.com" },
      { http } as never,
    );
    expect(options.map((o) => o.id)).toEqual(["1", "2"]);
  });

  it("explains a rejected token", async () => {
    const { http } = makeHttp(() => ({ status: 401, body: { message: "401 Unauthorized" } }));
    await expect(
      hostPlugin(plugin).listCredentialOptions!("group", { token: "t" }, { http } as never),
    ).rejects.toThrow(/expired/);
  });
});

const PROJECT = {
  id: 7,
  name: "api",
  name_with_namespace: "Acme / api",
  path_with_namespace: "acme/api",
  default_branch: "main",
  visibility: "private",
  namespace: { id: 3, full_path: "acme", kind: "group" },
  permissions: { project_access: { access_level: 40 } },
};
const DEV_PROJECT = {
  ...PROJECT,
  id: 8,
  path_with_namespace: "acme/web",
  permissions: { project_access: { access_level: 30 } },
};

describe("listing", () => {
  it("scopes projects to the group and counts open merge requests", async () => {
    const { c, calls } = client(
      (call) => {
        if (call.url.pathname === "/api/v4/groups/3/projects") {
          expect(call.url.searchParams.get("include_subgroups")).toBe("true");
          return [PROJECT];
        }
        if (call.url.pathname === "/api/v4/projects/7/merge_requests") {
          return { body: [{}], headers: { "x-total": "12" } };
        }
        throw new Error(`unexpected ${call.url}`);
      },
      { group: "3" },
    );
    const [p] = await c.listResources("project", ACC);
    expect(p!.fields).toMatchObject({
      openMergeRequests: 12,
      namespaceId: "3",
      defaultBranch: "main",
    });
    expect(p!.resolvedOutputs["pathWithNamespace"]).toBe("acme/api");
    expect(calls.some((x) => x.url.pathname.endsWith("merge_requests"))).toBe(true);
  });

  it("asks for variables only where the user is a maintainer, and never stores values", async () => {
    const asked: string[] = [];
    const { c } = client((call) => {
      if (call.url.pathname === "/api/v4/projects") return [PROJECT, DEV_PROJECT];
      asked.push(call.url.pathname);
      return [
        {
          key: "TOKEN",
          value: "s3cret",
          environment_scope: "review/*",
          protected: true,
          masked: true,
        },
      ];
    });
    const vars = await c.listResources("project-variable", ACC);
    expect(asked).toEqual(["/api/v4/projects/7/variables"]);
    expect(vars[0]!.externalId).toBe("7/TOKEN/review/*");
    expect(JSON.stringify(vars[0])).not.toContain("s3cret");
    expect(vars[0]!.parentResourceId).toBe("acc:project:7");
  });

  it("skips projects that refuse a child listing", async () => {
    const { c } = client((call) => {
      if (call.url.pathname === "/api/v4/projects") return [PROJECT, DEV_PROJECT];
      if (call.url.pathname === "/api/v4/projects/7/environments")
        return { status: 403, body: { message: "no" } };
      return [{ id: 1, name: "production", state: "available", tier: "production" }];
    });
    const envs = await c.listResources("environment", ACC);
    expect(envs.map((e) => e.externalId)).toEqual(["8/1"]);
  });
});

describe("edits", () => {
  describe("a variable that shares its key across environment scopes", () => {
    const scoped = (scope: string) => ({ key: "TOKEN", value: "old", environment_scope: scope });
    const route =
      (kind: "projects" | "groups", answer: (call: Call) => unknown) => (call: Call) => {
        if (call.url.pathname === `/api/v4/${kind}/7/variables/TOKEN`) return answer(call);
        if (call.url.pathname === `/api/v4/${kind}/7`) return { id: 7, full_path: "a/b" };
        if (call.url.pathname === `/api/v4/${kind}`) return [];
        throw new Error(`unexpected ${call.method} ${call.url}`);
      };

    it.each([
      ["project-variable", "projects"],
      ["group-variable", "groups"],
    ] as const)("names the scope in the body of a %s PUT, and in the query", async (type, kind) => {
      const { c, calls } = client(route(kind, () => scoped("production")));
      await c.updateResource(type, `acc:${type}:7/TOKEN/production`, ACC, { value: "new" });
      const put = calls.find((x) => x.method === "PUT")!;
      expect(put.url.searchParams.get("filter[environment_scope]")).toBe("production");
      expect(put.body).toMatchObject({
        filter: { environment_scope: "production" },
        value: "new",
      });
    });

    // GitLab's group variables page: a filter matching nothing "falls back to updating a
    // variable with the same name but different environment scope".
    it("does not write when the scope is gone, even with a new value typed", async () => {
      const { c, calls } = client(
        route("groups", (call) =>
          call.method === "GET" ? { status: 404, body: { message: "404 Not found" } } : scoped("*"),
        ),
      );
      await expect(
        c.updateResource("group-variable", "acc:group-variable:7/TOKEN/production", ACC, {
          value: "new",
        }),
      ).rejects.toThrow("404");
      expect(calls.filter((x) => x.method === "PUT")).toEqual([]);
    });

    it("does not write when GitLab answers with another scope", async () => {
      const { c, calls } = client(route("projects", () => scoped("staging")));
      await expect(
        c.updateResource("project-variable", "acc:project-variable:7/TOKEN/production", ACC, {
          value: "new",
        }),
      ).rejects.toThrow('answered with the "staging" scope');
      expect(calls.filter((x) => x.method === "PUT")).toEqual([]);
    });

    it("writes a group variable on a tier whose answer leaves the scope out", async () => {
      const { c, calls } = client(route("groups", () => ({ key: "TOKEN", value: "old" })));
      await c.updateResource("group-variable", "acc:group-variable:7/TOKEN/*", ACC, {
        protected: "true",
      });
      expect(calls.find((x) => x.method === "PUT")!.body).toMatchObject({
        value: "old",
        protected: true,
      });
    });
  });

  describe("runner tags", () => {
    const route = (call: Call) => {
      if (call.method === "POST") return { id: 5, token: "glrt-x" };
      if (call.url.pathname.endsWith("/jobs")) return [];
      return { id: 5 };
    };

    it.each([
      ["a comma list", "ruby, mysql"],
      ["a string-list value", '["ruby","mysql"]'],
    ])("sends %s as an array when creating and editing", async (_name, tagList) => {
      const { c, calls } = client(route);
      await c.createResource("runner", ACC, { scope: "project:7", tagList });
      await c.updateResource("runner", "acc:runner:5", ACC, { tagList });
      const sent = calls
        .filter((x) => x.method !== "GET")
        .map((x) => (x.body as { tag_list?: string[] }).tag_list);
      expect(sent).toEqual([
        ["ruby", "mysql"],
        ["ruby", "mysql"],
      ]);
    });

    it("sends no tags on a create without any, and clears them on an edit", async () => {
      const { c, calls } = client(route);
      await c.createResource("runner", ACC, { scope: "project:7", tagList: "" });
      await c.updateResource("runner", "acc:runner:5", ACC, { tagList: "" });
      const [create, edit] = calls.filter((x) => x.method !== "GET");
      expect(create!.body).not.toHaveProperty("tag_list");
      expect(edit!.body).toMatchObject({ tag_list: [] });
    });
  });

  describe("a role-level edit whose re-protect fails", () => {
    const route = (posts: Array<{ status: number; body?: object }>) => (call: Call) => {
      if (call.method === "DELETE") return { status: 204 };
      if (call.method === "POST") return posts.shift()!;
      return {
        name: "main",
        push_access_levels: [{ access_level: 40 }],
        merge_access_levels: [{ access_level: 30 }],
        allow_force_push: true,
      };
    };
    const edit = (c: ReturnType<typeof client>["c"]) =>
      c.updateResource("protected-branch", "acc:protected-branch:7/main", ACC, {
        pushAccess: "No one",
      });

    it("puts the old rule back and reports the failure", async () => {
      const { c, calls } = client(
        route([
          { status: 500, body: { message: "boom" } },
          { status: 201, body: { name: "main" } },
        ]),
      );
      await expect(edit(c)).rejects.toThrow("boom");
      expect(calls.filter((x) => x.method === "POST").map((x) => x.body)).toEqual([
        expect.objectContaining({ push_access_level: 0, merge_access_level: 30 }),
        expect.objectContaining({
          push_access_level: 40,
          merge_access_level: 30,
          allow_force_push: true,
        }),
      ]);
    });

    it("says the branch is unprotected when that fails too", async () => {
      const { c } = client(
        route([
          { status: 500, body: { message: "boom" } },
          { status: 500, body: { message: "still down" } },
        ]),
      );
      await expect(edit(c)).rejects.toThrow(/main is now unprotected.*boom/);
    });
  });

  describe("a role-level edit on a rule with more than roles", () => {
    interface Row {
      id: number;
      access_level: number | null;
      user_id?: number;
    }
    const paid: { name: string; push_access_levels: Row[] } & Record<string, unknown> = {
      name: "main",
      push_access_levels: [
        { id: 1, access_level: 40 },
        { id: 2, access_level: null, user_id: 9 },
      ],
      merge_access_levels: [
        { id: 3, access_level: 30 },
        { id: 4, access_level: null, group_id: 8 },
      ],
      unprotect_access_levels: [{ id: 5, access_level: 40 }],
      allow_force_push: true,
    };
    // Applies what a PATCH says to the rule, the way GitLab documents it.
    const applying = (start: typeof paid) => {
      let rule = start;
      return (call: Call) => {
        if (call.method === "PATCH") {
          const { allowed_to_push: edits = [] } = call.body as {
            allowed_to_push?: Array<{ id?: number; access_level?: number; _destroy?: boolean }>;
          };
          const kept = rule.push_access_levels
            .filter((e) => !edits.some((x) => x.id === e.id && x._destroy))
            .map((e) => ({
              ...e,
              access_level: edits.find((x) => x.id === e.id)?.access_level ?? e.access_level,
            }));
          rule = { ...rule, push_access_levels: kept };
        }
        return rule;
      };
    };

    it("changes the role row through PATCH and never removes the rule", async () => {
      const { c, calls } = client(applying(paid));
      await c.updateResource("protected-branch", "acc:protected-branch:7/main", ACC, {
        pushAccess: "No one",
      });
      const writes = calls.filter((x) => x.method !== "GET");
      expect(writes.map((x) => x.method)).toEqual(["PATCH"]);
      expect(writes[0]!.url.pathname).toBe("/api/v4/projects/7/protected_branches/main");
      expect(writes[0]!.body).toEqual({ allowed_to_push: [{ id: 1, access_level: 0 }] });
    });

    it("sends force push in the same PATCH, and leaves the other list alone", async () => {
      const { c, calls } = client(applying(paid));
      await c.updateResource("protected-branch", "acc:protected-branch:7/main", ACC, {
        mergeAccess: "Developers + Maintainers",
        allowForcePush: "false",
      });
      const writes = calls.filter((x) => x.method !== "GET");
      // Merge is already that level, so only the force push flag goes.
      expect(writes.map((x) => x.body)).toEqual([{ allow_force_push: false }]);
    });

    it("folds several role rows into the one asked for", async () => {
      const several = {
        ...paid,
        push_access_levels: [
          { id: 1, access_level: 30 },
          { id: 6, access_level: 40 },
          { id: 2, access_level: null, user_id: 9 },
        ],
      };
      const { c, calls } = client(applying(several));
      await c.updateResource("protected-branch", "acc:protected-branch:7/main", ACC, {
        pushAccess: "Maintainers",
      });
      expect(calls.find((x) => x.method === "PATCH")!.body).toEqual({
        allowed_to_push: [{ id: 1, _destroy: true }],
      });
    });

    it("adds a role row when the rule only names users", async () => {
      const usersOnly = {
        ...paid,
        push_access_levels: [{ id: 2, access_level: null, user_id: 9 }],
      };
      const { c, calls } = client((call) =>
        call.method === "GET" && calls.some((x) => x.method === "PATCH")
          ? {
              ...usersOnly,
              push_access_levels: [...usersOnly.push_access_levels, { id: 7, access_level: 0 }],
            }
          : usersOnly,
      );
      await c.updateResource("protected-branch", "acc:protected-branch:7/main", ACC, {
        pushAccess: "No one",
      });
      expect(calls.find((x) => x.method === "PATCH")!.body).toEqual({
        allowed_to_push: [{ access_level: 0 }],
      });
    });

    it("says so, with nothing removed, when GitLab accepts the PATCH and ignores it", async () => {
      const { c, calls } = client(() => paid);
      await expect(
        c.updateResource("protected-branch", "acc:protected-branch:7/main", ACC, {
          pushAccess: "No one",
        }),
      ).rejects.toThrow(/did not take the new level/);
      expect(calls.some((x) => x.method === "DELETE")).toBe(false);
    });

    it("surfaces a refused PATCH without removing the rule", async () => {
      const { c, calls } = client((call) =>
        call.method === "PATCH" ? { status: 403, body: { message: "403 Forbidden" } } : paid,
      );
      await expect(
        c.updateResource("protected-branch", "acc:protected-branch:7/main", ACC, {
          pushAccess: "No one",
        }),
      ).rejects.toThrow(/403/);
      expect(calls.some((x) => x.method === "DELETE")).toBe(false);
    });

    it.each([
      ["a group that may unprotect", { unprotect_access_levels: [{ id: 5, group_id: 8 }] }],
      ["a raised unprotect level", { unprotect_access_levels: [{ id: 5, access_level: 60 }] }],
      [
        "a custom role that may merge",
        { merge_access_levels: [{ id: 3, access_level: null, member_role_id: 4 }] },
      ],
    ])("keeps %s by using PATCH", async (_name, extra) => {
      const rule = {
        name: "main",
        push_access_levels: [{ id: 1, access_level: 0 }],
        merge_access_levels: [{ id: 3, access_level: 30 }],
        ...extra,
      };
      const { c, calls } = client(() => rule);
      await c.updateResource("protected-branch", "acc:protected-branch:7/main", ACC, {
        pushAccess: "No one",
      });
      expect(calls.some((x) => x.method === "DELETE")).toBe(false);
    });
  });

  describe("a role-level edit on a rule with a deploy key", () => {
    const withKey = {
      name: "main",
      push_access_levels: [
        { id: 1, access_level: 40 },
        { id: 2, access_level: null, deploy_key_id: 5 },
      ],
      merge_access_levels: [{ id: 3, access_level: 40 }],
      unprotect_access_levels: [{ id: 4, access_level: 40 }],
    };
    const route =
      (rule: object, posts: Array<{ status: number; body?: object }> = []) =>
      (call: Call) => {
        if (call.method === "DELETE") return { status: 204 };
        if (call.method === "POST") return posts.shift() ?? { name: "main" };
        return rule;
      };

    it("re-creates it with the key, since deploy keys are on every tier", async () => {
      const { c, calls } = client(route(withKey));
      await c.updateResource("protected-branch", "acc:protected-branch:7/main", ACC, {
        mergeAccess: "No one",
      });
      expect(calls.find((x) => x.method === "POST")!.body).toEqual({
        name: "main",
        push_access_level: 40,
        merge_access_level: 0,
        allow_force_push: false,
        allowed_to_push: [{ deploy_key_id: 5 }],
      });
    });

    it("adds no role to a rule that only names the key", async () => {
      const onlyKey = {
        ...withKey,
        push_access_levels: [{ id: 2, access_level: 40, deploy_key_id: 5 }],
      };
      const { c, calls } = client(route(onlyKey));
      await c.updateResource("protected-branch", "acc:protected-branch:7/main", ACC, {
        mergeAccess: "No one",
      });
      const post = calls.find((x) => x.method === "POST")!.body;
      expect(post).not.toHaveProperty("push_access_level");
      expect(post).toMatchObject({ allowed_to_push: [{ deploy_key_id: 5 }] });
    });

    it("puts the key back when the new rule fails", async () => {
      const { c, calls } = client(
        route(withKey, [{ status: 500, body: { message: "boom" } }, { status: 201 }]),
      );
      await expect(
        c.updateResource("protected-branch", "acc:protected-branch:7/main", ACC, {
          pushAccess: "No one",
        }),
      ).rejects.toThrow("boom");
      expect(calls.filter((x) => x.method === "POST")[1]!.body).toMatchObject({
        push_access_level: 40,
        allowed_to_push: [{ deploy_key_id: 5 }],
      });
    });
  });

  it("re-protects a branch on the same project path it unprotected", async () => {
    const { c, calls } = client((call) => {
      if (call.method === "DELETE") return { status: 204 };
      if (call.method === "POST") return { name: "main" };
      if (call.url.pathname === "/api/v4/projects") return [];
      return { name: "main", push_access_levels: [{ access_level: 40 }] };
    });
    await c.updateResource("protected-branch", "acc:protected-branch:a?b/main", ACC, {
      pushAccess: "Maintainers",
    });
    const paths = calls
      .filter((x) => x.method !== "GET")
      .map((x) => `${x.method} ${x.url.pathname}`);
    expect(paths).toEqual([
      "DELETE /api/v4/projects/a%3Fb/protected_branches/main",
      "POST /api/v4/projects/a%3Fb/protected_branches",
    ]);
  });

  it("keeps a variable's current value when only settings change", async () => {
    const { c, calls } = client((call) => {
      if (call.method === "GET" && call.url.pathname === "/api/v4/projects/7/variables/TOKEN") {
        expect(call.url.searchParams.get("filter[environment_scope]")).toBe("production");
        return { key: "TOKEN", value: "old", environment_scope: "production" };
      }
      if (call.method === "PUT") return { key: "TOKEN", environment_scope: "production" };
      if (call.url.pathname === "/api/v4/projects") return [PROJECT];
      throw new Error(`unexpected ${call.method} ${call.url}`);
    });
    await c.updateResource("project-variable", "acc:project-variable:7/TOKEN/production", ACC, {
      protected: "true",
    });
    const put = calls.find((x) => x.method === "PUT")!;
    expect(put.body).toMatchObject({ value: "old", protected: true });
  });

  it("refuses to edit a hidden variable without a new value", async () => {
    const { c } = client(() => ({ key: "TOKEN", value: null }));
    await expect(
      c.updateResource("project-variable", "acc:project-variable:7/TOKEN/*", ACC, {
        masked: "true",
      }),
    ).rejects.toThrow(/hidden/);
  });

  it("re-protects a branch to change push levels, keeping force push", async () => {
    const { c, calls } = client((call) => {
      if (call.url.pathname === "/api/v4/projects") return [PROJECT];
      if (call.method === "DELETE") return { status: 204 };
      return {
        id: 1,
        name: "release/*",
        push_access_levels: [{ access_level: 40 }],
        merge_access_levels: [{ access_level: 30 }],
        allow_force_push: true,
      };
    });
    await c.updateResource("protected-branch", "acc:protected-branch:7/release/*", ACC, {
      pushAccess: "No one",
    });
    expect(calls.map((x) => `${x.method} ${decodeURIComponent(x.url.pathname)}`)).toContain(
      "DELETE /api/v4/projects/7/protected_branches/release/*",
    );
    const post = calls.find((x) => x.method === "POST")!;
    expect(post.body).toMatchObject({
      name: "release/*",
      push_access_level: 0,
      merge_access_level: 30,
      allow_force_push: true,
    });
  });

  it("keeps a new deploy token's secret for the token output", async () => {
    const { secrets, store } = makeSecrets();
    const { c } = client(
      (call) => {
        if (call.url.pathname === "/api/v4/projects") return [PROJECT];
        expect(call.body).toMatchObject({ scopes: ["read_registry"] });
        return {
          id: 9,
          name: "k8s",
          username: "gitlab+deploy-token-9",
          scopes: ["read_registry"],
          token: "gldt-abc",
        };
      },
      {},
      { secrets },
    );
    const created = await c.createResource("deploy-token", ACC, {
      project: "7",
      name: "k8s",
      scopes: '["read_registry"]',
    });
    const resource = "resource" in created ? created.resource : created;
    expect(JSON.stringify(resource)).not.toContain("gldt-abc");
    expect(store.get("acc:deploy-token:7/9|token")).toBe("gldt-abc");
    expect(await c.resolveOutput("deploy-token", "acc:deploy-token:7/9", "token", ACC)).toBe(
      "gldt-abc",
    );
  });

  it("adds a member by username", async () => {
    const { c, calls } = client((call) => {
      if (call.url.pathname === "/api/v4/projects") return [PROJECT];
      if (call.url.pathname === "/api/v4/users") return [{ id: 42, username: "jane" }];
      return { id: 42, username: "jane", access_level: 30 };
    });
    const m = await c.createResource("project-member", ACC, {
      project: "7",
      username: "@jane",
      accessLevel: "Developer",
    });
    expect(calls.find((x) => x.method === "POST")!.body).toEqual({ user_id: 42, access_level: 30 });
    expect(("resource" in m ? m.resource : m).fields["accessLevel"]).toBe("Developer");
  });
});

describe("actions and logs", () => {
  it("routes job actions to the job", async () => {
    const { c, calls } = client(() => ({}));
    await c.invokeAction("pipeline", "acc:pipeline:7/100", "retry-job:55", ACC);
    await c.invokeAction("pipeline", "acc:pipeline:7/100", "cancel", ACC);
    expect(calls.map((x) => `${x.method} ${x.url.pathname}`)).toEqual([
      "POST /api/v4/projects/7/jobs/55/retry",
      "POST /api/v4/projects/7/pipelines/100/cancel",
    ]);
  });

  it("opens the failed job's log and strips ANSI and section markers", async () => {
    const { c } = client((call) => {
      if (call.url.pathname.endsWith("/jobs")) {
        return [
          { id: 2, name: "test", stage: "test", status: "failed" },
          { id: 1, name: "build", stage: "build", status: "success" },
        ];
      }
      expect(call.url.pathname).toBe("/api/v4/projects/7/jobs/2/trace");
      return "section_start:1700000000:step_script\r\u001b[0K\u001b[32;1mRunning\u001b[0;m\nboom\n";
    });
    const logs = await c.getLogs("pipeline", "acc:pipeline:7/100", ACC, { tailLines: 10 });
    expect(logs.containers).toEqual(["build / build #1", "test / test #2"]);
    expect(logs.activeContainer).toBe("test / test #2");
    expect(logs.text).toContain("Running\nboom");
    expect(logs.text).not.toContain("\u001b");
  });
});

describe("helpers", () => {
  it("parses variable ids, lists and inputs", () => {
    expect(splitVariable("KEY/review/*")).toEqual({ key: "KEY", envScope: "review/*" });
    expect(splitVariable("KEY")).toEqual({ key: "KEY", envScope: "*" });
    expect(parseListish('["a","b"]')).toEqual(["a", "b"]);
    expect(parseListish("a, b")).toEqual(["a", "b"]);
    expect(parseVariableLines("A=1\n# note\nB=x=y")).toEqual([
      { key: "A", value: "1", variable_type: "env_var" },
      { key: "B", value: "x=y", variable_type: "env_var" },
    ]);
    expect(() => parseVariableLines("bad-key=1")).toThrow(/valid variable name/);
    expect(hookEventFlags("push, pipeline", "project")).toMatchObject({
      push_events: true,
      pipeline_events: true,
      issues_events: false,
    });
    expect(() => hookEventFlags("member", "project")).toThrow(/not a project webhook event/);
    expect(cleanTrace("a\r\nb")).toBe("a\nb");
  });

  it("describes protected branch levels", () => {
    expect(describeLevels([{ access_level: 30 }, { user_id: 4, access_level: null }])).toBe(
      "Developers + Maintainers, 1 user/group/key rule",
    );
  });

  it("buckets pipelines and jobs per day", () => {
    const range = {
      startMs: Date.parse("2026-10-01T00:00:00Z"),
      endMs: Date.parse("2026-10-05T00:00:00Z"),
    };
    const series = pipelineSeries(
      [
        { id: 1, status: "success", created_at: "2026-10-02T10:00:00Z" },
        { id: 2, status: "failed", created_at: "2026-10-02T11:00:00Z" },
        { id: 3, status: "running", created_at: "2026-10-03T11:00:00Z" },
      ],
      range,
    );
    expect(series.find((s) => s.label === "Pipeline success rate")!.points).toEqual([
      { timestamp: Date.parse("2026-10-02T00:00:00Z"), value: 50 },
    ]);
    const jobs = jobSeries(
      [
        {
          id: 1,
          name: "a",
          status: "failed",
          allow_failure: true,
          created_at: "2026-10-02T10:00:00Z",
          duration: 10,
          queued_duration: 2,
        },
        {
          id: 2,
          name: "b",
          status: "success",
          created_at: "2026-10-02T10:00:00Z",
          duration: 30,
          queued_duration: 8,
        },
      ],
      range,
    );
    expect(jobs.find((s) => s.label === "Failed jobs")!.points[0]!.value).toBe(0);
    expect(jobs.find((s) => s.label === "Queue time p95")!.points[0]!.value).toBe(8);
    expect(percentile([3, 1, 2], 50)).toBe(2);
  });
});

describe("status feed", () => {
  it("synthesises incidents from degraded components and maps them to types", () => {
    const body = JSON.stringify({
      result: {
        status: [
          {
            id: "a",
            name: "CI/CD - Hosted runners on Linux",
            status: "Degraded Performance",
            status_code: 300,
          },
          { id: "b", name: "Container Registry", status: "Operational", status_code: 100 },
        ],
        incidents: [],
        maintenance: { active: [] },
      },
    });
    const [incident, ...rest] = parseStatusFeed(body);
    expect(rest).toHaveLength(0);
    expect(incident).toMatchObject({
      services: ["CI/CD"],
      impact: "minor",
      resourceTypes: ["pipeline", "pipeline-schedule", "runner", "environment"],
    });
  });

  it("escalates API incidents to provider-wide", () => {
    const body = JSON.stringify({
      result: {
        status: [],
        incidents: [
          {
            _id: "i1",
            name: "API errors",
            datetime_open: "2026-10-01T10:00:00Z",
            components_affected: [{ name: "API" }],
            messages: [{ details: "Investigating", datetime: "2026-10-01T10:05:00Z", state: 100 }],
          },
        ],
      },
    });
    expect(parseStatusFeed(body)[0]).toMatchObject({
      externalId: "i1",
      providerWide: true,
      state: "investigating",
    });
    expect(() => parseStatusFeed("{}")).toThrow();
  });
});

describe("terraform", () => {
  it("maps variables to a sensitive value variable and the documented import id", () => {
    const v = mapVariable(
      ACC,
      { kind: "project", id: 7, path: "acme/api" },
      {
        key: "TOKEN",
        environment_scope: "production",
        protected: true,
        masked: true,
      },
    );
    const out = gitlabTerraformExport.mapResource(v)!;
    expect(out.resource.type).toBe("gitlab_project_variable");
    expect(out.resource.importId).toBe("7:TOKEN:production");
    expect(out.resource.attributes["value"]).toMatchObject({ kind: "ref" });
    expect(out.variables![0]!.sensitive).toBe(true);
  });
});

describe("seats", () => {
  const COM = { url: "https://gitlab.com" };
  const member = (over: Record<string, unknown>) => ({
    id: 1,
    username: "mona",
    name: "Mona",
    state: "active",
    last_activity_on: "2026-09-30",
    last_login_at: "2026-09-30T08:00:00Z",
    membership_type: "group_member",
    removable: true,
    created_at: "2026-01-05T00:00:00Z",
    ...over,
  });

  it("reads billable members of paid top-level groups the user owns", async () => {
    const { c, calls } = client((call) => {
      const p = call.url.pathname;
      if (p === "/api/v4/groups") {
        expect(call.url.searchParams.get("top_level_only")).toBe("true");
        expect(call.url.searchParams.get("min_access_level")).toBe("50");
        return [
          { id: 10, name: "Acme", full_path: "acme", parent_id: null },
          { id: 20, name: "Hobby", full_path: "hobby", parent_id: null },
          { id: 30, name: "Trial", full_path: "trial", parent_id: null },
          { id: 40, name: "Big", full_path: "big", parent_id: null },
        ];
      }
      if (p === "/api/v4/namespaces/10") return { id: 10, plan: "premium", trial: false };
      if (p === "/api/v4/namespaces/20") return { id: 20, plan: "free", trial: false };
      if (p === "/api/v4/namespaces/30") return { id: 30, plan: "ultimate_trial", trial: true };
      if (p === "/api/v4/namespaces/40") return { id: 40, plan: "ultimate", trial: false };
      if (p === "/api/v4/groups/10/billable_members") {
        return [
          member({ email: "Mona@Example.com" }),
          member({
            id: 2,
            username: "ghost",
            name: "Ghost",
            last_activity_on: null,
            last_login_at: null,
            membership_type: "group_invite",
            removable: false,
          }),
          member({ id: 3, username: "waiting", state: "awaiting" }),
        ];
      }
      if (p === "/api/v4/groups/40/billable_members") return [member({ id: 1 })];
      return { status: 404, body: { message: "404 Not Found" } };
    }, COM);
    const seats = await c.fetchSeats(ACC, { lookbackDays: 30 });
    expect(calls.some((x) => x.url.pathname.includes("/groups/20/billable_members"))).toBe(false);
    expect(calls.some((x) => x.url.pathname.includes("/groups/30/billable_members"))).toBe(false);
    expect(seats).toMatchInlineSnapshot(`
      [
        {
          "activity": {
            "basis": "last-activity",
            "lastActiveAt": "2026-09-30",
            "source": "GitLab last activity",
          },
          "assignedAt": "2026-01-05T00:00:00Z",
          "category": "source-control",
          "context": {
            "groupId": "10",
            "groupPath": "acme",
          },
          "downgrade": null,
          "email": "mona@example.com",
          "login": "mona",
          "memberId": "1",
          "name": "Mona",
          "price": {
            "currency": "USD",
            "monthly": 29,
            "note": "about.gitlab.com/pricing, 2026-10 (billed annually)",
            "source": "list-price",
          },
          "product": "GitLab",
          "removable": true,
          "removalNote": "Removed from the group, its subgroups and projects. The subscription's seat count stays billed until renewal.",
          "seatKey": "10",
          "seatType": "Premium",
        },
        {
          "activity": {
            "basis": "last-activity",
            "lastActiveAt": null,
            "source": "GitLab last activity",
          },
          "assignedAt": "2026-01-05T00:00:00Z",
          "category": "source-control",
          "context": {
            "groupId": "10",
            "groupPath": "acme",
          },
          "downgrade": null,
          "email": null,
          "login": "ghost",
          "memberId": "2",
          "name": "Ghost",
          "price": {
            "currency": "USD",
            "monthly": 29,
            "note": "about.gitlab.com/pricing, 2026-10 (billed annually)",
            "source": "list-price",
          },
          "product": "GitLab",
          "removable": false,
          "removalNote": "Billed only through a group or project shared with another group; remove that share, or the user from the invited group, in GitLab.",
          "seatKey": "10",
          "seatType": "Premium",
        },
        {
          "activity": {
            "basis": "last-activity",
            "lastActiveAt": "2026-09-30",
            "source": "GitLab last activity",
          },
          "assignedAt": "2026-01-05T00:00:00Z",
          "category": "source-control",
          "context": {
            "groupId": "40",
            "groupPath": "big",
          },
          "downgrade": null,
          "email": null,
          "login": "mona",
          "memberId": "1",
          "name": "Mona",
          "price": null,
          "product": "GitLab",
          "removable": true,
          "removalNote": "Removed from the group, its subgroups and projects. The subscription's seat count stays billed until renewal.",
          "seatKey": "40",
          "seatType": "Ultimate",
        },
      ]
    `);
  });

  it("uses the configured group's root and throws when a page fails", async () => {
    const { c, calls } = client(
      (call) => {
        const p = call.url.pathname;
        if (p === "/api/v4/groups/acme%2Fplatform" || p === "/api/v4/groups/acme/platform") {
          return { id: 11, name: "Platform", full_path: "acme/platform", parent_id: 10 };
        }
        if (p === "/api/v4/groups/acme") return { id: 10, name: "Acme", full_path: "acme" };
        if (p === "/api/v4/namespaces/10") return { id: 10, plan: "premium" };
        if (p === "/api/v4/groups/10/billable_members") {
          return call.url.searchParams.get("page") === "1"
            ? { body: [member({})], headers: { "X-Next-Page": "2" } }
            : { status: 500, body: { message: "boom" } };
        }
        return { status: 404, body: {} };
      },
      { ...COM, group: "acme/platform" },
    );
    await expect(c.fetchSeats(ACC, { lookbackDays: 30 })).rejects.toThrow(/500/);
    expect(calls.some((x) => x.url.pathname === "/api/v4/groups/acme")).toBe(true);
  });

  it("reports nothing for a self-managed instance", async () => {
    const { c, calls } = client(() => ({ status: 500, body: {} }));
    expect(await c.fetchSeats(ACC, { lookbackDays: 30 })).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("removes a billable member, billed until renewal, and explains a refusal", async () => {
    const { c, calls } = client(() => ({ status: 204, body: "" }), COM);
    const result = await c.removeSeat(ACC, {
      memberId: "1",
      seatKey: "10",
      login: "mona",
      context: { groupId: "10" },
    });
    expect(result.effective).toBe("end-of-cycle");
    expect(calls[0]!.method).toBe("DELETE");
    expect(calls[0]!.url.pathname).toBe("/api/v4/groups/10/billable_members/1");

    const refused = client(() => ({ status: 403, body: { message: "403 Forbidden" } }), COM);
    await expect(
      refused.c.removeSeat(ACC, { memberId: "1", login: "mona", context: { groupId: "10" } }),
    ).rejects.toThrow(/Owner role/);
    await expect(c.removeSeat(ACC, { memberId: "1", context: {} })).rejects.toThrow(/no group/);
  });
});
