import { describe, expect, it } from "vitest";
import { authMarkdown, handleAuthMd } from "../auth-md";
import { routeOf } from "../../http/router";
import type { Env } from "../../env";

describe("GET /auth.md", () => {
  it("routes /auth.md to auth-md", () => {
    expect(routeOf("/auth.md")).toEqual({ kind: "auth-md" });
  });

  it("documents temporary orgs, temporary users, repo migration, CI migration, and claiming", () => {
    const md = authMarkdown("https://ombud.io");
    expect(md).toContain("POST https://ombud.io/api/temporary/orgs");
    expect(md).toContain("POST https://ombud.io/api/temporary/users");
    expect(md).toContain("POST https://ombud.io/api/repos");
    expect(md).toContain("https://infrawrench.com/skills/migrate-github-actions/SKILL.md");
    expect(md).toContain("https://ombud.io/claim");
    expect(md).toContain("https://ombud.io/settings/github?namespace=");
    expect(md).toContain("Two-way GitHub sync");
    expect(md).toContain("100 vCPU-minutes/month");
    expect(md).toContain("7 days");
  });

  it("serves markdown on GET and 405 on POST", async () => {
    const env = { SITE_ORIGIN: "https://ombud.io" } as Env;
    const res = handleAuthMd(new Request("https://ombud.io/auth.md"), env);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await res.text()).toContain("POST https://ombud.io/api/temporary/orgs");

    const head = handleAuthMd(new Request("https://ombud.io/auth.md", { method: "HEAD" }), env);
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");

    const post = handleAuthMd(new Request("https://ombud.io/auth.md", { method: "POST" }), env);
    expect(post.status).toBe(405);
  });
});
