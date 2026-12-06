import {
  HTML_PREVIEW_THEME_ID,
  HTML_PREVIEW_THEME_SHEET,
  htmlPreviewPath,
  parseHtmlPreviewPath,
  withPreviewTheme,
} from "@infrawrench/git-contract";
import { describe, expect, it } from "vitest";
import type { RepoAccess } from "../../auth/access";
import { ANONYMOUS, type Principal } from "../../auth/principal";
import { withSecurityHeaders } from "../../http/security-headers";
import { type PreviewsDeps, servePreview } from "../route";
import {
  HTML_PREVIEW_RUNNING_POLICY,
  HTML_PREVIEW_STILL_POLICY,
  type PreviewBucket,
  previewKey,
  storeHtmlPreview,
} from "../store";

const ORIGIN = "https://git.example.test";
const REPO_ID = "3f2c1a9e-0000-4000-8000-000000000001";
const DOCUMENT = "<!doctype html><title>Settings</title><h1>Billing</h1><script>go()</script>";

const PERSON: Principal = {
  kind: "user",
  userId: "user-1",
  via: "session",
  scopes: null,
  credentialId: null,
};

const fakeBucket = () => {
  const objects = new Map<string, { text: string; meta: Record<string, string> }>();
  const bucket: PreviewBucket = {
    async put(key, value, options) {
      objects.set(key, { text: value, meta: options.customMetadata });
    },
    async head(key) {
      const object = objects.get(key);
      return object ? { size: new TextEncoder().encode(object.text).byteLength } : null;
    },
    async get(key) {
      const object = objects.get(key);
      if (!object) return null;
      const bytes = new TextEncoder().encode(object.text);
      return { size: bytes.byteLength, body: new Response(bytes).body! };
    },
  };
  return { bucket, objects };
};

interface Setup {
  readonly principal?: Principal;
  readonly refused?: boolean;
  readonly access?: RepoAccess;
  readonly exists?: boolean;
  readonly limited?: boolean;
}

const deps = (setup: Setup, store: ReturnType<typeof fakeBucket>): PreviewsDeps => ({
  bucket: store.bucket,
  directory: {
    authenticate: async () => ({
      principal: setup.principal ?? PERSON,
      refused: setup.refused ?? false,
      setCookies: [],
    }),
    admit: async () =>
      setup.limited ? new Response("Too Many Requests\n", { status: 429 }) : null,
    byId: async (repositoryId) =>
      setup.exists === false || repositoryId !== REPO_ID
        ? null
        : { id: REPO_ID, archived: false, access: setup.access ?? "read" },
  },
});

/** A document in the bucket, and its path. */
const kept = async (store = fakeBucket()) => {
  const path = await storeHtmlPreview(store.bucket, REPO_ID, DOCUMENT, "user:user-1");
  return { store, path };
};

const FRAME = { "sec-fetch-dest": "iframe", "sec-fetch-site": "same-origin" };

const get = (path: string, headers: Record<string, string> = {}, method = "GET"): Request =>
  new Request(`${ORIGIN}${path}`, { method, headers });

describe("keeping an HTML preview", () => {
  it("stores it under the repository's prefix, at a path the contract parses", async () => {
    const { store, path } = await kept();
    const parsed = parseHtmlPreviewPath(path);
    expect(parsed).toMatchObject({ repositoryId: REPO_ID });
    expect(parsed!.name).toMatch(/^[0-9a-f]{32}\.html$/);
    const object = store.objects.get(previewKey(REPO_ID, parsed!.name));
    expect(object).toEqual({ text: DOCUMENT, meta: { storedBy: "user:user-1" } });
    expect(previewKey(REPO_ID, parsed!.name).startsWith(`repos/${REPO_ID}/`)).toBe(true);
  });

  it("names every document differently", async () => {
    const store = fakeBucket();
    const paths = await Promise.all(
      [1, 2, 3].map(() => storeHtmlPreview(store.bucket, REPO_ID, DOCUMENT, "user:user-1")),
    );
    expect(new Set(paths).size).toBe(3);
  });
});

describe("serving an HTML preview", () => {
  it("is HTML only to a frame of this site, still by default: nothing runs and nothing loads", async () => {
    const { store, path } = await kept();
    const response = await servePreview(get(path, FRAME), deps({}, store));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    // The document as it was written, with the theme's sheet first in its head.
    expect(await response.text()).toBe(withPreviewTheme(DOCUMENT));
    const policy = response.headers.get("content-security-policy")!;
    expect(policy).toBe(HTML_PREVIEW_STILL_POLICY);
    const directives = policy.split("; ");
    // An opaque origin, with nothing allowed back in.
    expect(directives).toContain("sandbox");
    expect(directives).toContain("default-src 'none'");
    expect(policy).not.toContain("script-src");
    expect(policy).not.toContain("allow-");
    expect(policy).not.toContain("connect-src");
    expect(policy).not.toMatch(/https?:/);
    expect(directives).toContain("form-action 'none'");
    expect(directives).toContain("base-uri 'none'");
    expect(directives).toContain("frame-ancestors 'self'");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("cache-control")).toContain("private");
    expect(response.headers.get("vary")).toContain("Sec-Fetch-Dest");
  });

  it("lets inline scripts run only when asked with ?run=1, still with no origin and no network", async () => {
    const { store, path } = await kept();
    const response = await servePreview(get(`${path}?run=1`, FRAME), deps({}, store));
    const policy = response.headers.get("content-security-policy")!;
    expect(policy).toBe(HTML_PREVIEW_RUNNING_POLICY);
    const directives = policy.split("; ");
    expect(directives).toContain("sandbox allow-scripts");
    expect(directives).toContain("script-src 'unsafe-inline'");
    expect(directives).toContain("default-src 'none'");
    for (const never of [
      "allow-same-origin",
      "allow-top-navigation",
      "allow-popups",
      "allow-forms",
      "allow-modals",
      "allow-downloads",
      "unsafe-eval",
      "connect-src",
    ]) {
      expect(policy, never).not.toContain(never);
    }
    expect(policy).not.toMatch(/https?:/);
  });

  it("takes no other query for running scripts", async () => {
    const { store, path } = await kept();
    for (const query of ["?run=true", "?run=1&x=1", "?RUN=1", "?scripts=1"]) {
      const response = await servePreview(get(`${path}${query}`, FRAME), deps({}, store));
      expect(response.headers.get("content-security-policy"), query).toBe(
        HTML_PREVIEW_STILL_POLICY,
      );
    }
  });

  it("is never a page: anything but a frame of this site gets its source as plain text", async () => {
    const { store, path } = await kept();
    const asks: Array<Record<string, string>> = [
      // The address in a tab, a link, a tool, a browser that does not say.
      { "sec-fetch-dest": "document", "sec-fetch-site": "none" },
      { "sec-fetch-dest": "document", "sec-fetch-site": "same-origin" },
      { "sec-fetch-dest": "empty", "sec-fetch-site": "same-origin" },
      {},
      // A frame on another site, and one a preview itself sent here.
      { "sec-fetch-dest": "iframe", "sec-fetch-site": "cross-site" },
      { "sec-fetch-dest": "iframe", "sec-fetch-site": "same-site" },
      { "sec-fetch-dest": "iframe" },
    ];
    for (const headers of asks) {
      for (const query of ["", "?run=1"]) {
        const response = await servePreview(get(`${path}${query}`, headers), deps({}, store));
        const label = JSON.stringify({ headers, query });
        expect(response.status, label).toBe(200);
        expect(response.headers.get("content-type"), label).toBe("text/plain; charset=utf-8");
        expect(response.headers.get("x-content-type-options"), label).toBe("nosniff");
        const policy = response.headers.get("content-security-policy")!;
        expect(policy, label).toContain("sandbox");
        expect(policy, label).toContain("default-src 'none'");
        expect(policy, label).not.toContain("script-src");
        expect(policy, label).not.toContain("allow-");
        expect(response.headers.get("x-frame-options"), label).toBeNull();
        expect(await response.text(), label).toBe(DOCUMENT);
      }
    }
  });

  it("may be framed by this site's own pages and by nothing else, after the Worker's headers", async () => {
    const { store, path } = await kept();
    const env = { WORKOS_API_HOSTNAME: undefined } as never;
    const framed = withSecurityHeaders(
      await servePreview(get(path, FRAME), deps({}, store)),
      { url: `${ORIGIN}${path}` },
      env,
      "request-1",
    );
    expect(framed.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    // Its own policy is kept, not replaced by the page's or the data policy.
    expect(framed.headers.get("content-security-policy")).toBe(HTML_PREVIEW_STILL_POLICY);
    expect(framed.headers.get("referrer-policy")).toBe("no-referrer");
    expect(framed.headers.get("permissions-policy")).toContain("camera=()");

    const source = withSecurityHeaders(
      await servePreview(get(path), deps({}, store)),
      { url: `${ORIGIN}${path}` },
      env,
      "request-2",
    );
    expect(source.headers.get("x-frame-options")).toBe("DENY");
  });

  it("answers anyone who cannot read the repository exactly as a missing document", async () => {
    const { store, path } = await kept();
    const missing = await servePreview(
      get(htmlPreviewPath(REPO_ID, `${"0".repeat(32)}.html`), FRAME),
      deps({}, store),
    );
    expect(missing.status).toBe(404);
    const cases: Setup[] = [
      { access: "none" },
      { exists: false },
      { principal: ANONYMOUS, access: "none" },
    ];
    for (const setup of cases) {
      const response = await servePreview(get(path, FRAME), deps(setup, store));
      expect(response.status).toBe(missing.status);
      expect(await response.text()).toBe("Not Found\n");
      expect([...response.headers.entries()].sort()).toEqual([...missing.headers.entries()].sort());
    }
  });

  it("serves a public repository's document to a signed-out reader", async () => {
    const { store, path } = await kept();
    const response = await servePreview(
      get(path, FRAME),
      deps({ principal: ANONYMOUS, access: "read" }, store),
    );
    expect(response.status).toBe(200);
  });

  it("refuses a bad credential, a method that writes and a path that is not a document's", async () => {
    const { store, path } = await kept();
    expect((await servePreview(get(path, FRAME), deps({ refused: true }, store))).status).toBe(401);
    expect((await servePreview(get(path, FRAME), deps({ limited: true }, store))).status).toBe(429);
    for (const method of ["POST", "PUT", "DELETE"]) {
      const response = await servePreview(get(path, FRAME, method), deps({}, store));
      expect(response.status).toBe(405);
    }
    for (const bad of [
      `/-/previews/${REPO_ID}/../../secret`,
      `/-/previews/${REPO_ID}/abc.html`,
      `/-/previews/${REPO_ID}/${"a".repeat(32)}.svg`,
      `/-/previews/${REPO_ID}/${"A".repeat(32)}.html`,
      `/-/previews/${REPO_ID}`,
    ]) {
      expect((await servePreview(get(bad, FRAME), deps({}, store))).status, bad).toBe(404);
    }
  });

  it("answers HEAD with the same headers and no body", async () => {
    const { store, path } = await kept();
    const response = await servePreview(get(path, FRAME, "HEAD"), deps({}, store));
    expect(response.status).toBe(200);
    // A frame's answer has the sheet added, so it does not claim the stored length.
    expect(response.headers.get("content-length")).toBeNull();
    expect(response.headers.get("content-security-policy")).toBe(HTML_PREVIEW_STILL_POLICY);
    expect(await response.text()).toBe("");
    const source = await servePreview(get(path, {}, "HEAD"), deps({}, store));
    expect(source.headers.get("content-length")).toBe(String(DOCUMENT.length));
  });

  it("puts the theme in front of a framed document, still or running, and never in what is stored", async () => {
    const { store, path } = await kept();
    for (const asked of [path, `${path}?run=1`]) {
      const html = await (await servePreview(get(asked, FRAME), deps({}, store))).text();
      const sheet = `<style id="${HTML_PREVIEW_THEME_ID}">${HTML_PREVIEW_THEME_SHEET}</style>`;
      // After the doctype, so the document keeps the standard rules, and before everything of its own.
      expect(html, asked).toBe(
        `<!doctype html>${sheet}${DOCUMENT.slice("<!doctype html>".length)}`,
      );
    }
    // What is kept, and what anything but a frame reads, is what was written.
    expect([...store.objects.values()].map((object) => object.text)).toEqual([DOCUMENT]);
    expect(await (await servePreview(get(path), deps({}, store))).text()).toBe(DOCUMENT);
  });

  it("adds a sheet that is only a sheet: no script, nothing fetched, nothing of the request", async () => {
    expect(HTML_PREVIEW_THEME_SHEET).not.toMatch(/<|url\(|@import|expression|javascript:|https?:/i);
    const { store, path } = await kept();
    const one = await servePreview(get(path, FRAME), deps({}, store));
    const other = await servePreview(
      get(path, { ...FRAME, cookie: "session=abc", "user-agent": "Other/1.0" }),
      deps({ principal: ANONYMOUS, access: "read" }, store),
    );
    expect(await other.text()).toBe(await one.text());
  });
});

describe("the page's own policy", () => {
  it("frames the previews route of its own origin and nothing else", () => {
    const page = withSecurityHeaders(
      new Response("<!doctype html>", { headers: { "content-type": "text/html" } }),
      { url: `${ORIGIN}/acme/infra/branches/feature` },
      { WORKOS_API_HOSTNAME: undefined } as never,
      "request-3",
    );
    const directives = page.headers.get("content-security-policy")!.split("; ");
    expect(directives).toContain(`frame-src ${ORIGIN}/-/previews/`);
    expect(directives).toContain("frame-ancestors 'none'");
    expect(page.headers.get("x-frame-options")).toBe("DENY");
  });

  it("does not let a response loosen X-Frame-Options to anything but this site", () => {
    for (const value of [
      "ALLOWALL",
      "ALLOW-FROM https://evil.example",
      "",
      "SAMEORIGIN, ALLOWALL",
    ]) {
      const response = withSecurityHeaders(
        new Response("x", { headers: { "x-frame-options": value } }),
        { url: `${ORIGIN}/x` },
        { WORKOS_API_HOSTNAME: undefined } as never,
        "request-4",
      );
      expect(response.headers.get("x-frame-options"), value).toBe("DENY");
    }
  });
});
