// Exercise the compiled Pog web entry with synthetic, same-origin responses.
// Run after the web build with node --experimental-vm-modules --test.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createContext, SourceTextModule } from "node:vm";

const require = createRequire(new URL("../../app/packages/ui/package.json", import.meta.url));
const { JSDOM } = require("jsdom");
const origin = "https://preview.example";
const bundle = readFileSync(
  new URL("../dist/infrawrench__pog-web/web/main.js", import.meta.url),
  "utf8",
);
const me = "/api/auth/me";
const orgs = "/api/auth/orgs";
const member = { userId: "test-user", needsOnboarding: false };
const memberships = [
  { id: "alpha", displayName: "Alpha Team", role: "member" },
  { id: "beta", displayName: "Beta Team", role: "owner" },
];

async function until(check, message) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await delay(15);
  }
  assert.fail(message);
}

async function boot(t, path, replies) {
  const { window } = new JSDOM('<div id="app"></div>', {
    url: origin + path,
    pretendToBeVisual: true,
  });
  t.after(() => window.close());
  const { document, history, localStorage } = window;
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
    console,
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
  const app = new SourceTextModule(bundle, { context: createContext(globals) });
  await app.link(() => assert.fail("Web entry must be bundled"));
  await app.evaluate();
  const text = () => document.body.textContent;
  const button = (label) =>
    [...document.querySelectorAll("button")].find(
      (b) => (b.getAttribute("aria-label") || b.textContent.trim()) === label,
    );
  return { requests, redirects, document, location, history, text, button, window };
}

test("private deep links wait for the cookie check and redirect guests with the original URL", async (t) => {
  const path = "/org/beta/posture?view=open";
  const pending = Promise.withResolvers();
  const page = await boot(t, path, { [me]: pending.promise });
  await until(() => page.requests.length > 0, "Missing /me");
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
  assert.equal(page.location.pathname, "/org/alpha/home");
  assert.equal(page.history.length, 1);
  product().click();
  await until(
    () => !product() && page.location.search === "?product=infrastructure",
    "Missing product page",
  );
  assert.equal(page.history.length, 2);
  page.history.back();
  await until(() => product() && !page.location.search, "Back did not restore home");
  page.history.forward();
  await until(
    () => !product() && page.location.search === "?product=infrastructure",
    "Forward did not restore the product",
  );
  assert.equal(page.history.length, 2);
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
