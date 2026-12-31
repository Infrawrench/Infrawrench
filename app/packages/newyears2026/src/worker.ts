import type { D1Database } from "@cloudflare/workers-types";
import {
  campaign,
  phase,
  prefix,
  products,
  isProduct,
  type Product,
  type WebProduct,
} from "./campaign";
import {
  Refusal,
  opaque,
  makeProof,
  consumeProof,
  accept,
  contact,
  digest,
  enter,
  identity,
  beginVisit,
  pair,
  recordActivity,
  redeem,
  statusFor,
  visitById,
} from "./entries";

type Binding = { fetch(request: Request): Promise<Response> };
export type Env = {
  DB: D1Database;
  ASSETS: Binding;
  INFRAWRENCH: Binding;
  OMBUD: Binding;
};

const visitCookie = "__Host-ny26";
const deviceCookie = "__Host-ny26-device";
const optedIn = "__Host-ny26-active";

const apiHeaders = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: apiHeaders });
}

function cookie(req: Request, name: string) {
  const part = req.headers
    .get("Cookie")
    ?.split(";")
    .find((s) => s.trim().startsWith(name + "="));
  return part?.trim().slice(name.length + 1) ?? "";
}
function setCookie(res: Response, name: string, value: string, until: number, now: number) {
  const lifetime = Math.max(0, Math.ceil((until - now) / 1000));
  res.headers.append(
    "Set-Cookie",
    `${name}=${value}; Path=/; Secure; SameSite=Lax; Max-Age=${lifetime}${name === optedIn ? "" : "; HttpOnly"}`,
  );
}
function disconnect(res: Response) {
  for (const name of [deviceCookie, optedIn]) setCookie(res, name, "", 0, 0);
  return res;
}
function validatePost(req: Request, origin: string, contentType = "application/json") {
  if (req.method !== "POST") throw new Refusal(405, "Use POST.");
  if (req.headers.get("Origin") !== origin)
    throw new Refusal(403, "Open this form on the giveaway site.");
  if (req.headers.get("Content-Type")?.split(";")[0] !== contentType)
    throw new Refusal(415, "Unexpected submission format.");
  if (Number(req.headers.get("Content-Length")) > 8192)
    throw new Refusal(413, "Submission too large.");
}
async function body(req: Request) {
  if (!req.body) return "";
  const reader = req.body.getReader();
  let size = 0,
    result = "";
  const decoder = new TextDecoder();
  while (true) {
    const { done, value } = await reader.read();
    if (done) return result + decoder.decode();
    size += value.byteLength;
    if (size > 8192) {
      await reader.cancel();
      throw new Refusal(413, "Submission too large.");
    }
    result += decoder.decode(value, { stream: true });
  }
}
async function fields(req: Request): Promise<Record<string, unknown>> {
  const content = await body(req);
  try {
    const data = JSON.parse(content);
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {
    /* invalid JSON */
  }
  throw new Refusal(400, "Check the form and try again.");
}

// Anthropic and OpenAI name their crawlers, fetchers and hosted browsers in
// the User-Agent (ClaudeBot, Claude-User, Claude-SearchBot, Claude-Agent,
// GPTBot, ChatGPT-User, OAI-SearchBot, OAI-AdsBot). ChatGPT's cloud browser
// sends a normal Chrome user agent and signs its requests with
// Signature-Agent: "https://chatgpt.com" instead. An agent driving the
// person's own browser looks like that browser and is not caught here.
const assistant = /claude|chatgpt|gptbot|oai-searchbot|oai-adsbot/i;
export function isAssistant(req: Request) {
  return (
    assistant.test(req.headers.get("User-Agent") ?? "") ||
    /chatgpt\.com/i.test(req.headers.get("Signature-Agent") ?? "")
  );
}

const turnedAway = (address: string) => `# Please open this page in your own browser

This site doesn’t accept requests from AI assistants or agents.

Open <${address}> yourself in a web browser.
`;

// A page on the giveaway site points back at itself; anything else (an API
// call, a product route) points at the home page. The query string is dropped.
function sendAway(req: Request) {
  const page = req.method === "GET" || req.method === "HEAD";
  const url = new URL(req.url);
  const address =
    page && url.origin === campaign.origin && !url.pathname.startsWith("/api/")
      ? campaign.origin + url.pathname
      : campaign.origin;
  return new Response(req.method === "HEAD" ? null : turnedAway(address), {
    status: page ? 200 : 403,
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "no-store",
      Vary: "User-Agent, Signature-Agent",
      "X-Robots-Tag": "noindex",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

// Recorded with a free entry only. Cloudflare sets CF-Connecting-IP on the
// deployed Worker; the user agent is capped so a client cannot fill the row.
function requestClient(req: Request) {
  return {
    ip: req.headers.get("CF-Connecting-IP"),
    userAgent: req.headers.get("User-Agent")?.slice(0, 512) ?? null,
  };
}

async function throttle(db: D1Database, req: Request, now: number, limit: number) {
  const windowSize = 60_000;
  const window = Math.floor(now / windowSize);
  // Only Cloudflare supplies CF-Connecting-IP to the deployed Worker.
  const bucket = await digest(
    [window, new URL(req.url).pathname, req.headers.get("CF-Connecting-IP") ?? "local"].join("/"),
  );
  const results = await db.batch<{ attempts: number }>([
    db.prepare("DELETE FROM limits WHERE expires_at<=?").bind(now),
    db
      .prepare(
        `INSERT INTO limits(bucket,expires_at,attempts) VALUES(?,?,1)
       ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 RETURNING attempts`,
      )
      .bind(bucket, (window + 1) * windowSize),
  ]);
  if (Number(results[1]?.results[0]?.attempts) > limit)
    throw new Refusal(429, "Too many requests. Try again in a minute.");
}

async function website(req: Request, url: URL, env: Env, now: number) {
  const db = env.DB;
  const endpoint = url.pathname;
  if (!endpoint.startsWith("/api/")) {
    if (!["GET", "HEAD"].includes(req.method)) return new Response(null, { status: 405 });
    const asset = await env.ASSETS.fetch(req);
    const response = new Response(asset.body, asset);
    response.headers.set(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' https://app.infrawrench.com; img-src 'self' data:; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' https://app.infrawrench.com https://ombud.io",
    );
    response.headers.set("Referrer-Policy", "strict-origin");
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (asset.headers.get("Content-Type")?.startsWith("text/html"))
      response.headers.set("Cache-Control", "no-cache");
    return response;
  }
  const sid = cookie(req, visitCookie);
  let visit = sid ? await visitById(db, await digest(sid)) : null;
  if (visit && visit.expires_at <= now) visit = null;
  if (endpoint === "/api/status" && req.method === "GET")
    return json(await statusFor(db, visit, now));
  validatePost(req, url.origin);
  if (endpoint === "/api/disconnect") {
    if (visit) await db.prepare("DELETE FROM visits WHERE id=?").bind(visit.id).run();
    const res = json({ ok: true });
    setCookie(res, visitCookie, "", 0, 0);
    return res;
  }
  if (!["/api/sign-in", "/api/start", "/api/connect", "/api/enter"].includes(endpoint))
    throw new Refusal(404, "Unknown request.");
  if (phase(now) === "closed") throw new Refusal(409, "The draw is not open for entries.");
  const data = await fields(req);
  if (data.website) throw new Refusal(400, "Check the form and try again.");
  await throttle(db, req, now, endpoint === "/api/enter" ? 10 : 30);
  let token = "";
  if (endpoint === "/api/sign-in") {
    const email = await consumeProof(db, data.proof, now);
    // Rotate the visit at sign-in. A known browser cookie must never become
    // an authenticated session just because someone else signs in later.
    ({ token, visit } = await beginVisit(db, email, now));
  } else if (endpoint === "/api/connect") {
    if (!isProduct(data.product) || !visit) throw new Refusal(400, "Start the challenge first.");
    const code = await pair(db, visit, data.product, now);
    return json({ code });
  } else {
    if (data.accepted !== true)
      throw new Refusal(400, "Confirm your eligibility and accept the official rules.");
    if (endpoint === "/api/start") {
      if (!visit) throw new Refusal(401, "Sign in with WorkOS first.");
      visit = await accept(db, visit, now);
    } else {
      const route = data.route;
      if (route !== "free" && route !== "activity")
        throw new Refusal(400, "Choose an entry route.");
      if (route === "activity" && !visit?.participant)
        throw new Refusal(401, "Sign in with WorkOS to use your progress.");
      const email = contact(route === "activity" ? visit?.email : data.email);
      if (typeof data.feedback !== "string" && data.feedback !== undefined)
        throw new Refusal(400, "Feedback must be text.");
      if (!visit) ({ token, visit } = await beginVisit(db, null, now));
      const receipt = await enter(
        db,
        visit,
        route,
        email,
        (data.feedback ?? "").trim(),
        now,
        route === "free" ? requestClient(req) : null,
      );
      visit = { ...visit, receipt };
    }
  }
  const res = json(await statusFor(db, visit, now));
  if (token) setCookie(res, visitCookie, token, visit.expires_at, now);
  return res;
}

// Validate exactly one credential with the product's own service. The campaign
// site cannot read an app cookie or supply an email as authentication.
async function productEmail(req: Request, product: Product, env: Env) {
  const ombud = product === "ombud";
  const site = ombud ? products.ombud : products.infrawrench;
  const headers = new Headers({ Accept: "application/json" });
  if (product === "desktop") {
    const auth = req.headers.get("Authorization");
    if (!auth || !/^Bearer [^\s,]+$/.test(auth)) return null;
    headers.set("Authorization", auth);
  } else {
    const name = ombud ? "__Host-iwg-session" : "wos-session";
    const value = cookie(req, name);
    if (!value) return null;
    headers.set("Cookie", name + "=" + value);
  }
  const binding = ombud ? env.OMBUD : env.INFRAWRENCH;
  const check = new Request(site + (ombud ? "/api/session" : "/api/auth/me"), {
    headers,
    redirect: "manual",
  });
  const reply = await binding.fetch(check);
  if (reply.status === 401 || reply.status === 403) return null;
  if (!reply.ok) throw new Refusal(503, "Sign-in check temporarily unavailable.");
  const data = (await reply.json()) as {
    userId?: string;
    email?: string;
    user?: { id: string; email: string };
  };
  const id = ombud ? data.user?.id : data.userId;
  const email = ombud ? data.user?.email : data.email;
  return id && email ? contact(email) : null;
}

// Same-site, cross-origin request from the giveaway to the app. Only this
// origin receives a one-time proof. Sign-in itself stays in the existing
// AuthKit flow with a fixed local return path.
async function authorize(req: Request, env: Env, now: number) {
  validatePost(req, campaign.origin, "text/plain");
  const email = phase(now) !== "closed" ? await productEmail(req, "infrawrench", env) : null;
  const response = email
    ? json({ proof: await makeProof(env.DB, email, now) })
    : json({ signIn: true }, 401);
  response.headers.set("Access-Control-Allow-Origin", campaign.origin);
  response.headers.set("Access-Control-Allow-Credentials", "true");
  response.headers.set("Vary", "Origin");
  return response;
}

async function pulse(
  env: Env,
  device: string,
  product: Product,
  email: string,
  now: number,
  resume: boolean,
) {
  const participant = await identity(email);
  const row = await env.DB.prepare(
    `SELECT d.last_seen,p.active_ms,v.participant FROM devices d JOIN visits v ON v.id=d.visit
    LEFT JOIN progress p ON p.participant=v.participant
    WHERE d.id=? AND d.product=? AND d.detached=0 AND v.receipt IS NULL AND v.accepted_at IS NOT NULL`,
  )
    .bind(device, product)
    .first<{ last_seen: number | null; active_ms: number | null; participant: string }>();
  if (!row) return { state: "off" };
  if (row.participant !== participant)
    throw new Refusal(409, "Sign in with the same email you used for the giveaway.");
  if (row.active_ms === campaign.targetMs) return { state: "ready", activeMs: row.active_ms };
  if (row.last_seen !== null && now - row.last_seen < 4000)
    return { state: "active", activeMs: row.active_ms ?? 0 };
  const activeMs = await recordActivity(
    env.DB,
    device,
    product,
    participant,
    now,
    resume || row.last_seen === null || now - row.last_seen > 30000,
  );
  return { state: activeMs >= campaign.targetMs ? "ready" : "active", activeMs };
}

// The native app keeps its bearer on app.infrawrench.com. No account or
// duration supplied by the client is considered. Participation is explicit.
async function desktop(req: Request, env: Env, endpoint: string, now: number) {
  if (
    req.method !== "POST" ||
    req.headers.has("Origin") ||
    req.headers.get("Content-Type")?.split(";")[0] !== "application/json"
  )
    throw new Refusal(403, "Use Infrawrench Desktop.");
  if (phase(now) !== "open") return json({ state: "closed" });
  if (!["desktop/pulse", "desktop/join", "desktop/stop", "desktop/enter"].includes(endpoint))
    throw new Refusal(404, "Unknown action.");
  const data = await fields(req);
  const email = await productEmail(req, "desktop", env);
  if (!email) throw new Refusal(401, "Sign in to Infrawrench first.");
  if (endpoint === "desktop/join") {
    if (data.accepted !== true) throw new Refusal(400, "Accept the rules before starting.");
    await throttle(env.DB, req, now, 15);
    const { visit } = await beginVisit(env.DB, email, now);
    if (visit.receipt) return json({ state: "entered", receipt: visit.receipt });
    await accept(env.DB, visit, now);
    const token = opaque();
    const device = await digest(token);
    await env.DB.prepare("INSERT INTO devices(id,visit,product) VALUES(?,?,'desktop')")
      .bind(device, visit.id)
      .run();
    return json({ token, ...(await pulse(env, device, "desktop", email, now, true)) });
  }
  if (typeof data.token !== "string" || !/^[a-f0-9]{64}$/.test(data.token))
    throw new Refusal(400, "Start the challenge first.");
  const device = await digest(data.token);
  if (endpoint === "desktop/stop") {
    await env.DB.prepare("UPDATE devices SET detached=1 WHERE id=? AND product='desktop'")
      .bind(device)
      .run();
    return json({ state: "off" });
  }
  if (endpoint === "desktop/enter") {
    if (data.accepted !== true || typeof data.feedback !== "string")
      throw new Refusal(400, "Confirm your eligibility and accept the rules.");
    await throttle(env.DB, req, now, 10);
    const id = await env.DB.prepare("SELECT visit FROM devices WHERE id=? AND product='desktop'")
      .bind(device)
      .first<string>("visit");
    const visit = id ? await visitById(env.DB, id) : null;
    if (!visit || visit.participant !== (await identity(email)))
      throw new Refusal(401, "Sign in with the same WorkOS email.");
    const receipt = await enter(env.DB, visit, "activity", email, data.feedback.trim(), now);
    return json({ state: "entered", receipt });
  }
  const result = await pulse(env, device, "desktop", email, now, data.resume === true);
  if (result.state === "off") {
    const receipt = await env.DB.prepare("SELECT receipt FROM entries WHERE participant=?")
      .bind(await identity(email))
      .first<string>("receipt");
    if (receipt) return json({ state: "entered", receipt });
  }
  return json(result);
}

async function productEndpoint(req: Request, url: URL, env: Env, product: WebProduct, now: number) {
  if (!url.pathname.startsWith(prefix)) throw new Refusal(404, "Not found.");
  const endpoint = url.pathname.slice(prefix.length);
  if (product === "infrawrench") {
    if (endpoint === "session") return authorize(req, env, now);
    if (endpoint === "return" && req.method === "GET")
      return Response.redirect(campaign.origin + "/#signed-in", 303);
    if (endpoint.startsWith("desktop/")) return desktop(req, env, endpoint, now);
  }
  if (endpoint === "link") {
    validatePost(req, campaign.origin, "application/x-www-form-urlencoded");
    if (phase(now) !== "open") throw new Refusal(409, "The entry period is closed.");
    const code = new URLSearchParams(await body(req)).get("code") ?? "";
    if (!/^[a-f0-9]{64}$/.test(code)) throw new Refusal(400, "Invalid link.");
    const token = await redeem(env.DB, code, product, now);
    const res = new Response(null, {
      status: 303,
      headers: {
        Location: products[product] + "/",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
    setCookie(res, deviceCookie, token, campaign.closes, now);
    setCookie(res, optedIn, "1", campaign.closes, now);
    return res;
  }
  validatePost(req, url.origin);
  const token = cookie(req, deviceCookie);
  if (phase(now) !== "open" || !token) return disconnect(json({ state: "off" }));
  const device = await digest(token);
  if (endpoint === "stop") {
    await env.DB.prepare("UPDATE devices SET detached=1 WHERE id=? AND product=?")
      .bind(device, product)
      .run();
    return disconnect(json({ state: "off" }));
  }
  if (endpoint !== "pulse") throw new Refusal(404, "Unknown action.");
  const payload = await fields(req);
  const email = await productEmail(req, product, env);
  if (!email) return json({ state: "sign-in" });
  const result = await pulse(env, device, product, email, now, payload.resume === true);
  return result.state === "off" ? disconnect(json(result)) : json(result);
}

export async function respond(req: Request, env: Env, now: number) {
  try {
    if (isAssistant(req)) return sendAway(req);
    const url = new URL(req.url);
    if (
      url.origin === campaign.origin ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))
    )
      return await website(req, url, env, now);
    const product =
      url.origin === products.infrawrench
        ? "infrawrench"
        : url.origin === products.ombud
          ? "ombud"
          : null;
    if (product) return await productEndpoint(req, url, env, product, now);
    return json({ error: "Not found." }, 404);
  } catch (e) {
    if (e instanceof Refusal) return json({ error: e.message }, e.status);
    return json({ error: "Something went wrong. Please try again." }, 503);
  }
}
export default {
  fetch(req: Request, env: Env) {
    return respond(req, env, Date.now());
  },
};
