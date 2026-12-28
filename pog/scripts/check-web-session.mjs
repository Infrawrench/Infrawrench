// Exercise the compiled Pog web entry with synthetic, same-origin responses.
// Run after the web build with node --experimental-vm-modules --test.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createContext, SourceTextModule } from "node:vm";
import { gzipSync } from "node:zlib";

const require = createRequire(new URL("../../app/packages/ui/package.json", import.meta.url));
const { JSDOM } = require("jsdom");
const origin = "https://preview.example";
const web = new URL("../dist/infrawrench__pog-web/web/", import.meta.url);
const sources = new Map();

// One module graph per browser tab. Count static dependencies and every
// dynamic import actually used by that tab, including shared code only once.
async function loadApp(globals, beforeImport) {
  const context = createContext(globals);
  const modules = new Map();
  let bytes = 0;
  let links = Promise.resolve();
  function resolve(file) {
    assert.match(file, /^\.\/(?:main|pog-chunk-[a-z0-9]+)\.js$/i);
    if (modules.has(file)) return modules.get(file);
    if (!sources.has(file)) {
      const code = readFileSync(new URL(file, web), "utf8");
      sources.set(file, { code, gzip: gzipSync(code).length });
    }
    const { code, gzip } = sources.get(file);
    bytes += gzip;
    const module = new SourceTextModule(code, {
      context,
      identifier: new URL(file, origin).href,
      initializeImportMeta(meta, current) {
        meta.url = current.identifier;
      },
      async importModuleDynamically(file) {
        if (beforeImport) await beforeImport(file);
        return load(file);
      },
    });
    modules.set(file, module);
    return module;
  }
  async function load(file) {
    const module = resolve(file);
    // Two async routes can have static dependencies in common.
    links = links.then(() => (module.status === "unlinked" ? module.link(resolve) : undefined));
    await links;
    await module.evaluate();
    return module;
  }
  await load("./main.js");
  return () => ({ bytes, count: modules.size, files: [...modules.keys()] });
}
const me = "/api/auth/me";
const orgs = "/api/auth/orgs";
const member = { userId: "test-user", needsOnboarding: false };
const memberships = [
  { id: "alpha", displayName: "Alpha Team", role: "member" },
  { id: "beta", displayName: "Beta Team", role: "owner" },
];

function checkPayload(t, page, label, maxBytes, maxFiles) {
  const { bytes, count } = page.payload();
  t.diagnostic(label + " uses " + bytes + " gzip bytes across " + count + " JavaScript files");
  assert.ok(bytes <= maxBytes, label + " exceeded " + maxBytes + " gzip bytes");
  assert.ok(count <= maxFiles, label + " needed more than " + maxFiles + " JavaScript files");
}

async function until(check, message) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await delay(15);
  }
  assert.fail(message);
}

async function boot(t, path, replies, locale = "en", { beforeImport, onError } = {}) {
  const { window } = new JSDOM('<div id="app"></div>', {
    url: origin + path,
    pretendToBeVisual: true,
  });
  t.after(() => window.close());
  const { document, history, localStorage } = window;
  localStorage.setItem("infrawrench.pref.ui_locale", locale);
  localStorage.setItem("infrawrench.pref.active_org_id", "stale");
  localStorage.setItem("infrawrench.pref.active_org_name", "Old Team");
  const requests = [];
  const redirects = [];
  const location = {
    get origin() {
      return window.location.origin;
    },
    get protocol() {
      return window.location.protocol;
    },
    get href() {
      return window.location.href;
    },
    get pathname() {
      return window.location.pathname;
    },
    get search() {
      return window.location.search;
    },
    assign(url) {
      redirects.push(url);
    },
    reload() {
      redirects.push(window.location.href);
    },
  };
  const globals = {
    console: onError ? { ...console, error: onError } : console,
    crypto,
    performance,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Headers,
    Request,
    Response,
    AbortController,
    AbortSignal,
    structuredClone,
    document,
    history,
    localStorage,
    location,
    navigator: window.navigator,
    async fetch(url, options = {}) {
      const target = new URL(url, origin);
      assert.equal(target.origin, origin);
      assert.equal(new Headers(options.headers).get("authorization"), null);
      if (target.pathname.startsWith("/api/status/")) assert.equal(options.credentials, "omit");
      const key = target.pathname;
      requests.push(key);
      const reply = await (replies[key] ?? []);
      return reply instanceof Response ? reply.clone() : Response.json(reply);
    },
  };
  for (const name of [
    "Node",
    "Element",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLSelectElement",
    "Event",
    "MouseEvent",
    "KeyboardEvent",
    "MutationObserver",
    "DocumentFragment",
    "SVGElement",
  ])
    globals[name] = window[name];
  for (const name of [
    "addEventListener",
    "removeEventListener",
    "dispatchEvent",
    "getComputedStyle",
    "setTimeout",
    "clearTimeout",
    "setInterval",
    "clearInterval",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "queueMicrotask",
    "atob",
    "btoa",
  ])
    globals[name] = window[name].bind(window);
  globals.window = globals;
  globals.self = globals;
  const payload = await loadApp(globals, beforeImport);
  const text = () => document.body.textContent;
  const button = (label) =>
    [...document.querySelectorAll("button")].find(
      (b) => (b.getAttribute("aria-label") || b.textContent.trim()) === label,
    );
  return { requests, redirects, document, location, history, text, button, window, payload };
}

test("private deep links wait for the cookie check and redirect guests with the original URL", async (t) => {
  const path = "/org/beta/posture?view=open";
  const pending = Promise.withResolvers();
  const page = await boot(t, path, { [me]: pending.promise });
  await until(() => page.requests.length > 0, "Missing /me");
  checkPayload(t, page, "Signed out", 65_000, 2);
  assert.equal(page.document.title, "Infrawrench");
  assert.deepEqual(page.requests, [me]);
  assert.match(page.text(), /Loading/);
  assert.doesNotMatch(page.text(), /Local|Manage accounts|Old Team/);
  pending.resolve(Response.json({ error: "Unauthorized" }, { status: 401 }));
  await until(() => page.redirects.length, "Expected sign-in");
  assert.deepEqual(page.redirects, [
    origin + "/api/auth/sign-in?return_to=" + encodeURIComponent(path),
  ]);
  assert.deepEqual(page.requests, [me]);
  assert.doesNotMatch(page.text(), /Local|Manage accounts|Old Team/);
});

test("a verified user gets the linked org without desktop controls", async (t) => {
  const page = await boot(t, "/org/beta/home", { [me]: member, [orgs]: memberships });
  await until(() => page.button("Beta Team"), "Missing organization");
  assert.deepEqual(page.requests.slice(0, 2), [me, orgs]);
  assert.equal(
    page.document.querySelector('[aria-label="Go back"],[aria-label="Go forward"]'),
    null,
  );
  page.button("Beta Team").click();
  await until(() => page.text().includes("Alpha Team"), "Missing org menu");
  assert.doesNotMatch(page.text(), /Local|Sign in to cloud|Old Team/);
  const other = [...page.document.querySelectorAll("button")].find((b) =>
    b.textContent.includes("Alpha Team"),
  );
  other.click();
  await until(() => page.redirects.length, "Missing organization navigation");
  assert.deepEqual(page.redirects, [origin + "/org/alpha"]);
});

test("browser Back and Forward restore both the view and the address", async (t) => {
  const page = await boot(t, "/", { [me]: member, [orgs]: memberships });
  const product = () =>
    [...page.document.querySelectorAll("button")].find(
      (b) => b.textContent.includes("Infrastructure") && b.textContent.includes("Graph"),
    );
  await until(product, "Missing product link");
  checkPayload(t, page, "Signed in at home", 300_000, 12);
  assert.equal(page.document.title, "Home | Infrawrench");
  assert.equal(page.location.pathname, "/org/alpha/home");
  assert.equal(page.history.length, 1);
  product().click();
  await until(
    () => !product() && page.location.search === "?product=infrastructure",
    "Missing product page",
  );
  assert.equal(page.history.length, 2);
  assert.equal(page.document.title, "Infrastructure | Infrawrench");
  page.history.back();
  await until(() => product() && !page.location.search, "Back did not restore home");
  assert.equal(page.document.title, "Home | Infrawrench");
  page.history.forward();
  await until(
    () => !product() && page.location.search === "?product=infrastructure",
    "Forward did not restore the product",
  );
  assert.equal(page.history.length, 2);
  assert.equal(page.document.title, "Infrastructure | Infrawrench");
});

test("an unavailable session can be retried without ever entering Local", async (t) => {
  const replies = { [me]: Response.json({}, { status: 503 }), [orgs]: memberships };
  const page = await boot(t, "/org/unknown/dashboard/private", replies);
  await until(() => page.button("Try again"), "Missing retry control");
  assert.deepEqual(page.requests, [me]);
  assert.doesNotMatch(page.text(), /Local|Old Team/);
  replies[me] = member;
  page.button("Try again").click();
  await until(() => page.button("Alpha Team"), "Missing the first accessible org");
  assert.equal(page.location.pathname, "/org/alpha/home");
  assert.ok(!page.requests.some((p) => p.includes("/unknown/") || p.includes("/private")));
});

test("a new member is sent to onboarding, except when claiming an invitation", async (t) => {
  const replies = { [me]: { ...member, needsOnboarding: true } };
  const home = await boot(t, "/", replies);
  await until(() => home.redirects.length, "Missing onboarding redirect");
  assert.deepEqual(home.redirects, [origin + "/onboarding"]);
  assert.deepEqual(home.requests, [me]);
  const claim = await boot(t, "/claim", replies);
  await until(() => claim.text().includes("Claim a workspace"), "Missing claim form");
  assert.deepEqual(claim.redirects, []);
  assert.deepEqual(claim.requests, [me]);
});

test("public status pages do not send a session check", async (t) => {
  const path = "/api/status/example";
  const page = await boot(t, "/status/example", { [path]: Response.json({}, { status: 404 }) });
  await until(() => page.text().includes("Status page not found"), "Missing public status result");
  checkPayload(t, page, "Public status", 75_000, 8);
  assert.deepEqual(page.requests, [path]);
  assert.deepEqual(page.redirects, []);
});

test("signing out goes back to sign-in without opening a local workspace", async (t) => {
  const path = "/api/auth/sign-out";
  const page = await boot(t, "/", { [me]: member, [orgs]: memberships, [path]: { ok: true } });
  await until(() => page.button("Alpha Team"), "Missing organization");
  page.button("Alpha Team").click();
  await until(() => page.button("Sign out"), "Missing sign-out button");
  page.button("Sign out").click();
  await until(() => page.redirects.length, "Missing sign-in after sign-out");
  assert.ok(page.requests.includes(path));
  assert.deepEqual(page.redirects, [origin + "/api/auth/sign-in"]);
  assert.doesNotMatch(page.text(), /Local|Manage accounts|Old Team/);
});

test("an expired cookie on dashboard navigation requires a fresh login at that address", async (t) => {
  const replies = {
    [me]: member,
    [orgs]: memberships,
    "/api/org/alpha/dashboards": [{ id: "demo", name: "Demo dashboard", isDefault: false }],
  };
  const page = await boot(t, "/", replies);
  await until(() => page.button("Demo dashboard"), "Missing dashboard");
  replies[me] = Response.json({ error: "Unauthorized" }, { status: 401 });
  page.button("Demo dashboard").click();
  await until(() => page.redirects.length, "Missing session renewal");
  assert.equal(page.location.pathname, "/org/alpha/dashboard/demo");
  assert.deepEqual(page.redirects, [
    origin + "/api/auth/sign-in?return_to=" + encodeURIComponent(page.location.pathname),
  ]);
  assert.ok(!page.requests.includes("/api/auth/sign-out"));
  assert.doesNotMatch(page.text(), /Local|Manage accounts/);
});

test("a restored private page revalidates the session", async (t) => {
  const page = await boot(t, "/org/alpha/home", { [me]: member, [orgs]: memberships });
  await until(() => page.button("Alpha Team"), "Missing workspace");
  page.window.dispatchEvent(new page.window.PageTransitionEvent("pageshow", { persisted: false }));
  assert.deepEqual(page.redirects, []);
  page.window.dispatchEvent(new page.window.PageTransitionEvent("pageshow", { persisted: true }));
  await until(() => page.redirects.length, "Expected a reload after cache restore");
  assert.deepEqual(page.redirects, [page.location.href]);
});

test("the name arriving for an open dashboard replaces its generic title", async (t) => {
  const dashboards = Promise.withResolvers();
  const path = "/api/org/alpha/dashboards";
  const page = await boot(t, "/org/alpha/dashboard/ops", {
    [me]: member,
    [orgs]: memberships,
    [path]: dashboards.promise,
  });
  await until(() => page.requests.includes(path), "Missing dashboard list");
  assert.equal(page.document.title, "Dashboard | Infrawrench");
  dashboards.resolve([{ id: "ops", name: "Operations & costs" }]);
  await until(
    () => page.document.title === "Operations & costs | Infrawrench",
    "Missing dashboard title",
  );
});

test("Moment names the overlay instead of its underlying tab", async (t) => {
  const page = await boot(t, "/org/alpha/moment?t=123", { [me]: member, [orgs]: memberships });
  await until(() => page.button("Alpha Team"), "Missing workspace under Moment");
  assert.equal(page.document.title, "Moment | Infrawrench");
});

test("standalone admin and public status titles never use a workspace tab", async (t) => {
  const admin = await boot(t, "/admin", { [me]: member });
  await until(() => admin.requests.includes("/api/admin/organizations"), "Missing admin page");
  assert.equal(admin.document.title, "Admin | Infrawrench");
  const status = await boot(t, "/status/example", {
    "/api/status/example": { title: "Our service status", components: [], incidents: [] },
  });
  await until(() => status.document.title === "Our service status", "Missing public status title");
  assert.deepEqual(status.requests, ["/api/status/example"]);
});

test("a saved language loads its own translations before rendering Home", async (t) => {
  const page = await boot(t, "/", { [me]: member, [orgs]: memberships }, "es");
  await until(() => page.text().includes("Infraestructura"), "Missing Spanish Home");
  checkPayload(t, page, "Spanish Home", 320_000, 15);
});

test("a missing translation still lets a verified member use Home in English", async (t) => {
  const replies = { [me]: member, [orgs]: memberships };
  const english = await boot(t, "/", replies);
  const german = await boot(t, "/", replies, "de");
  await until(() => english.text().includes("Infrastructure"), "Missing English Home");
  await until(() => german.text().includes("Infrastruktur"), "Missing German Home");
  // Find the locale module without assuming an import order or a particular build hash.
  const shared = new Set(english.payload().files);
  const translations = german.payload().files.filter((file) => !shared.has(file));
  assert.equal(translations.length, 1);
  const offline = new Error("Missing translation module");
  const errors = [];
  const page = await boot(t, "/", replies, "de", {
    beforeImport(file) {
      if (file === translations[0]) throw offline;
    },
    onError: (error) => errors.push(error),
  });
  await until(() => page.text().includes("Infrastructure"), "Missing fallback to English");
  assert.deepEqual(errors, [offline]);
  assert.equal(page.location.pathname, "/org/alpha/home");
  assert.equal(page.document.title, "Home | Infrawrench");
});

test("session and workspace loading share the centered full-window layout", async (t) => {
  const cookie = Promise.withResolvers();
  const workspace = Promise.withResolvers();
  let importing = false;
  const page = await boot(t, "/", { [me]: cookie.promise, [orgs]: memberships }, "en", {
    beforeImport() {
      importing = true;
      return workspace.promise;
    },
  });
  const status = () =>
    page.document
      .querySelector('#app > .size-full.flex.items-center.justify-center [role="status"]')
      ?.textContent.trim();
  await until(() => page.requests.includes(me), "Missing session check");
  assert.equal(status(), "Loading…");
  assert.equal(importing, false);
  cookie.resolve(member);
  await until(() => importing, "Missing deferred workspace import");
  assert.equal(status(), "Loading…");
  workspace.resolve();
  await until(() => page.text().includes("Infrastructure"), "Missing Home");
  assert.equal(status(), undefined);
});
