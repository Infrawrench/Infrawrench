import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { campaign, prefix, products } from "../src/campaign";
import { respond, type Env } from "../src/worker";
import { setupDatabase } from "./database";

const EARLY = Date.parse("2026-12-30T21:30:00Z");
const wos = "wos-session=good";
const login = "player@example.com";
const ombud = "__Host-iwg-session=good";
let db: ReturnType<typeof setupDatabase>;
let env: Env;
let now: number;
let visit: string;
let externalEmail: string;
let checked: Request[];

beforeEach(() => {
  db = setupDatabase();
  now = EARLY;
  visit = "";
  externalEmail = login;
  checked = [];
  env = {
    DB: db.db,
    ASSETS: {
      fetch: async () =>
        new Response("<html></html>", { headers: { "Content-Type": "text/html" } }),
    },
    INFRAWRENCH: {
      async fetch(req) {
        checked.push(req);
        const session = req.headers.get("Cookie");
        const bearer = req.headers.get("Authorization");
        if (
          req.url !== products.infrawrench + "/api/auth/me" ||
          (session !== wos && bearer !== "Bearer good")
        )
          return Response.json({ error: "unauthorized" }, { status: 401 });
        return Response.json({ userId: "user_1", email: login });
      },
    },
    OMBUD: {
      async fetch(req) {
        checked.push(req);
        if (req.url !== products.ombud + "/api/session" || req.headers.get("Cookie") !== ombud)
          return Response.json({ user: null });
        return Response.json({ user: { id: "a", email: externalEmail } });
      },
    },
  };
});
afterEach(() => db.close());

const cookies = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
const call = (url: string, payload?: object | string, headers: Record<string, string> = {}) => {
  const method = payload === undefined ? "GET" : "POST";
  const body =
    payload === undefined ? null : typeof payload === "string" ? payload : JSON.stringify(payload);
  return respond(
    new Request(url, {
      method,
      headers: { "Content-Type": "application/json", Origin: new URL(url).origin, ...headers },
      body,
    }),
    env,
    now,
  );
};
async function api(action: string, payload?: object) {
  const res = await call(campaign.origin + "/api/" + action, payload, { Cookie: visit });
  if (cookies(res)) visit = cookies(res);
  return res;
}
function proof(cookie = wos, origin: string = campaign.origin) {
  return call(products.infrawrench + prefix + "session", "", {
    "Content-Type": "text/plain",
    Cookie: cookie,
    Origin: origin,
  });
}
async function signIn() {
  const response = await proof();
  const res = await api("sign-in", await response.json());
  expect(res.status).toBe(200);
  return res;
}
async function start() {
  await signIn();
  const response = await api("start", { accepted: true });
  expect(response.status).toBe(200);
  return response;
}
const redeem = (product: keyof typeof products, code: string) =>
  call(products[product] + prefix + "link", "code=" + code, {
    "Content-Type": "application/x-www-form-urlencoded",
    Origin: campaign.origin,
  });
async function link(product: keyof typeof products) {
  const { code } = await (await api("connect", { product })).json();
  const res = await redeem(product, code);
  expect(res.status).toBe(303);
  expect(res.headers.get("Location")).toBe(products[product] + "/");
  expect(cookies(res)).toContain("__Host-ny26-active=1");
  return cookies(res);
}
const pulse = (product: keyof typeof products, device: string, session: string, resume = false) =>
  call(
    products[product] + prefix + "pulse",
    { resume, email: "spoofed@example.com", ms: campaign.targetMs },
    { Cookie: device + "; " + session },
  );
const desktop = (action: string, data: object, token = "good") =>
  respond(
    new Request(products.infrawrench + prefix + "desktop/" + action, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(data),
    }),
    env,
    now,
  );
const free = {
  route: "free",
  email: login,
  accepted: true,
  feedback: "  Would love keyboard shortcuts.  ",
};
const finish = { accepted: true, route: "activity", feedback: "Bring back the last tab." };

describe("entry window and optional feedback", () => {
  it("opens on deployment and closes at exactly midnight following January 6 UTC", async () => {
    expect(await (await api("status")).json()).toMatchObject({
      phase: "open",
      signedIn: false,
      started: false,
    });
    expect((await api("enter", free)).status).toBe(200);
    now = campaign.closes - 1;
    visit = "";
    expect((await api("enter", { ...free, email: "last@example.com" })).status).toBe(200);
    now++;
    expect(await (await api("status")).json()).toMatchObject({ phase: "closed" });
    for (const endpoint of ["start", "connect", "enter", "sign-in"])
      expect((await api(endpoint, free)).status).toBe(409);
    expect((await desktop("join", { accepted: true })).status).toBe(200);
    expect(await (await desktop("join", { accepted: true })).json()).toEqual({ state: "closed" });
    expect(db.rows("SELECT route FROM entries")).toHaveLength(2);
  });
  it("allows the free method without sign-in, location or feedback", async () => {
    const res = await api("enter", { route: "free", email: login, accepted: true });
    expect(await res.json()).toMatchObject({ entered: true, started: false, signedIn: false });
    expect(db.rows("SELECT * FROM feedback")).toHaveLength(0);
    expect(checked).toHaveLength(0);
  });
  it("records the address and user agent of a free entry only", async () => {
    const browser = "Mozilla/5.0 (Macintosh) Chrome/159.0.0.0 Safari/537.36";
    const res = await call(campaign.origin + "/api/enter", free, {
      "CF-Connecting-IP": "203.0.113.7",
      "User-Agent": browser + "x".repeat(600),
    });
    expect(res.status).toBe(200);
    const [row] = db.rows("SELECT route,ip,user_agent,rules_version FROM entries");
    expect(row).toMatchObject({ route: "free", ip: "203.0.113.7", rules_version: campaign.rules });
    expect(String(row!.user_agent)).toHaveLength(512);
    expect(String(row!.user_agent).startsWith(browser)).toBe(true);
  });
  it("sends Claude and ChatGPT away with Markdown on every route", async () => {
    const agents = [
      { "User-Agent": "Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)" },
      { "User-Agent": "Mozilla/5.0 (compatible; Claude-User/1.0; +Claude-User@anthropic.com)" },
      {
        "User-Agent":
          "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-Agent/1.0) Chrome/154.0.0.0 Safari/537.36",
      },
      {
        "User-Agent":
          "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot",
      },
      { "User-Agent": "Mozilla/5.0 (compatible; GPTBot/1.4; +https://openai.com/gptbot)" },
      {
        "User-Agent": "Mozilla/5.0 (Macintosh) Chrome/131.0.0.0 Safari/537.36",
        "Signature-Agent": '"https://chatgpt.com"',
      },
    ];
    for (const headers of agents) {
      const rules = await call(campaign.origin + "/rules?x=1", undefined, headers);
      expect(await rules.text()).toContain("Open <" + campaign.origin + "/rules> yourself");
      const page = await call(campaign.origin + "/", undefined, headers);
      expect(page.status).toBe(200);
      expect(page.headers.get("Content-Type")).toBe("text/markdown; charset=utf-8");
      const text = await page.text();
      expect(text).toContain("Open <" + campaign.origin + "/> yourself");
      expect(text).not.toMatch(/giveaway|prize|enter|chatgpt|claude|ombud/i);
      const entry = await call(campaign.origin + "/api/enter", free, headers);
      expect(entry.status).toBe(403);
      expect(await entry.text()).toContain("Open <" + campaign.origin + "> yourself");
      expect(entry.headers.get("Content-Type")).toBe("text/markdown; charset=utf-8");
      const app = await call(products.infrawrench + prefix + "pulse", {}, headers);
      expect(app.status).toBe(403);
    }
    expect(db.rows("SELECT * FROM entries")).toHaveLength(0);
    const person = await call(campaign.origin + "/", undefined, {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/159.0.0.0 Safari/537.36",
    });
    expect(person.headers.get("Content-Type")).toBe("text/html");
  });
  it("stores feedback separately once, never modifying the first submission", async () => {
    const reply = await api("enter", { ...free, email: "Dot.Name+ny@Gmail.com" });
    const received = await reply.json();
    expect(received.receipt).toMatch(/^[A-F0-9]{16}$/);
    expect((await (await api("enter", free)).json()).receipt).toBe(received.receipt);
    visit = "";
    const other = await (
      await api("enter", { ...free, email: "dotname@googlemail.com", feedback: "change" })
    ).json();
    expect(other.receipt).not.toBe(received.receipt);
    expect(db.rows("SELECT contact FROM entries")).toEqual([{ contact: "Dot.Name+ny@Gmail.com" }]);
    expect(db.rows("SELECT * FROM feedback")).toEqual([
      { id: 1, message: "Would love keyboard shortcuts." },
    ]);
  });
  it("rejects invalid consent, bot fields, malformed content, oversized payloads and cross-site requests", async () => {
    for (const invalid of [
      { accepted: false },
      { email: "bad" },
      { website: "bot" },
      { feedback: 1 },
      { feedback: "x".repeat(1201) },
      { route: "paid" },
    ]) {
      expect((await api("enter", { ...free, ...invalid })).status).toBe(400);
    }
    const url = campaign.origin + "/api/enter";
    expect((await call(url, free, { Origin: "https://outside.invalid" })).status).toBe(403);
    expect((await call(url, "not json")).status).toBe(400);
    expect((await call(url, { email: "x".repeat(9000) })).status).toBe(413);
    expect(db.rows("SELECT * FROM entries")).toHaveLength(0);
  });
});

describe("WorkOS challenge", () => {
  it("requires WorkOS and exchanges only a single-use proof", async () => {
    expect((await api("start", { ...free, userId: "fake" })).status).toBe(401);
    expect((await api("sign-in", free)).status).toBe(401);
    expect((await api("enter", finish)).status).toBe(401);
    expect((await proof("wos-session=none")).status).toBe(401);
    expect((await proof(wos, "https://outside.invalid")).status).toBe(403);
    const response = await proof("another=cookie; " + wos);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(campaign.origin);
    expect(checked.at(-1)!.headers.get("Cookie")).toBe(wos);
    const payload = await response.json();
    expect(Object.keys(payload)).toEqual(["proof"]);
    const signed = await api("sign-in", payload);
    expect(signed.headers.get("Set-Cookie")).toContain("HttpOnly");
    expect(await signed.json()).toMatchObject({ signedIn: true, started: false, email: login });
    expect((await api("sign-in", payload)).status).toBe(401);
    expect((await api("connect", { product: "ombud" })).status).toBe(403);
    const timeout = await (await proof()).json();
    now += 60_000;
    expect((await api("sign-in", timeout)).status).toBe(401);
  });
  it("scopes link tokens to a single product, session and short lifetime", async () => {
    await start();
    const { code } = await (await api("connect", { product: "ombud" })).json();
    expect((await redeem("infrawrench", code)).status).toBe(410);
    expect((await redeem("ombud", code)).status).toBe(303);
    expect((await redeem("ombud", code)).status).toBe(410);
    const later = await (await api("connect", { product: "infrawrench" })).json();
    now += 120_000;
    expect((await redeem("infrawrench", later.code)).status).toBe(410);
  });
  it("requires matching identities, ignores client elapsed time, idle gaps and overlaps", async () => {
    await start();
    const app = await link("infrawrench");
    const git = await link("ombud");
    expect((await api("enter", finish)).status).toBe(409);
    expect(await (await pulse("infrawrench", app, "")).json()).toEqual({ state: "sign-in" });
    externalEmail = "different@example.com";
    expect((await pulse("ombud", git, ombud)).status).toBe(409);
    externalEmail = login;
    expect((await (await pulse("infrawrench", app, wos)).json()).activeMs).toBe(0);
    await pulse("ombud", git, ombud);
    now += 10_000;
    await Promise.all([pulse("infrawrench", app, wos), pulse("ombud", git, ombud)]);
    now += 31_000;
    await pulse("ombud", git, ombud);
    now += 8_000;
    await pulse("ombud", git, ombud, true);
    now += 10_000;
    expect(await (await pulse("ombud", git, ombud)).json()).toEqual({
      state: "active",
      activeMs: 20_000,
    });
    const res = await api("status");
    expect((await res.json()).activeMs).toBe(20_000);
    expect((await api("disconnect", {})).status).toBe(200);
    expect(await (await pulse("ombud", git, ombud)).json()).toEqual({ state: "off" });
    expect((await (await signIn()).json()).activeMs).toBe(20_000);
  });
  it("shares 30 minutes across web, Desktop v3 and Ombud, then stops at one entry", async () => {
    await start();
    const app = await link("infrawrench");
    const git = await link("ombud");
    expect((await desktop("join", { accepted: true }, "bad")).status).toBe(401);
    expect((await desktop("join", { accepted: false })).status).toBe(400);
    const { token } = await (await desktop("join", { accepted: true })).json();
    expect(token).toBeTruthy();
    expect(checked.at(-1)!.headers.get("Authorization")).toBe("Bearer good");
    expect((await desktop("enter", { ...finish, token })).status).toBe(409);
    for (let i = 0; i <= 60; i++) {
      await pulse("infrawrench", app, wos, i === 0);
      if (i < 60) now += 10000;
    }
    for (let i = 0; i <= 60; i++) {
      await desktop("pulse", { token, resume: i === 0 });
      if (i < 60) now += 10000;
    }
    for (let i = 0; i <= 60; i++) {
      await pulse("ombud", git, ombud, i === 0);
      now += 10000;
    }
    expect(await (await pulse("ombud", git, ombud)).json()).toEqual({
      activeMs: 1800000,
      state: "ready",
    });
    expect(await (await api("status")).json()).toMatchObject({
      desktopMs: 600000,
      infrawrenchMs: 600000,
      ombudMs: 600000,
      activeMs: 1800000,
    });
    const submitted = await (await desktop("enter", { token, ...finish })).json();
    expect(submitted.state).toBe("entered");
    expect(await (await api("status")).json()).toMatchObject({
      entered: true,
      receipt: submitted.receipt,
    });
    expect((await (await api("enter", free)).json()).receipt).toBe(submitted.receipt);
    expect(db.rows("SELECT contact,route,ip,user_agent FROM entries")).toEqual([
      { contact: login, route: "activity", ip: null, user_agent: null },
    ]);
    expect(db.rows("SELECT message FROM feedback")).toEqual([{ message: finish.feedback }]);
    expect(await (await pulse("ombud", git, ombud)).json()).toEqual({ state: "off" });
  });
  it("honors an in-app stop and never accepts a new pulse from a detached device", async () => {
    const { token } = await (await desktop("join", { accepted: true })).json();
    expect(await (await desktop("stop", { token })).json()).toEqual({ state: "off" });
    now += 10_000;
    expect(await (await desktop("pulse", { token })).json()).toEqual({ state: "off" });
  });
});
