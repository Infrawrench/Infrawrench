// Use a disposable Chromium profile. All requests, including redirects and
// workers, stay in memory. No test can read a personal cookie or call production.
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const web = createRequire(path.resolve(__dirname, "../../app/packages/web/package.json"));
const { chromium } = web("playwright-core");

async function launch() {
  const executablePath = process.env.CHROMIUM_PATH;
  const installed = fs.existsSync(chromium.executablePath());
  return chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : installed ? {} : { channel: "chrome" }),
    args: ["--disable-background-networking"],
  });
}

async function openPage(browser, issues, respond) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 820 },
    serviceWorkers: "block",
    colorScheme: "dark",
  });
  await context.routeWebSocket(/.*/, (socket) => socket.close());
  // route.fulfill buffers a response before delivering it. Feed SSE chunks
  // on demand so a replay can inspect a partial turn before releasing it.
  let nextStream = 0;
  const streams = new Map();
  await context.exposeFunction("__fixtureRead", async (id, cancel) => {
    const reader = streams.get(id);
    if (!reader) return null;
    if (cancel) {
      streams.delete(id);
      await reader.cancel();
      return null;
    }
    const { done, value } = await reader.read();
    if (done) streams.delete(id);
    return done ? null : Array.from(value);
  });
  await context.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const reply = await original(...args);
      const id = reply.headers.get("x-fixture-stream");
      if (!id) return reply;
      const stream = new ReadableStream({
        async pull(controller) {
          const bytes = await window.__fixtureRead(id, false);
          if (bytes === null) controller.close();
          else controller.enqueue(new Uint8Array(bytes));
        },
        cancel() {
          return window.__fixtureRead(id, true);
        },
      });
      return new Response(stream, { status: reply.status, headers: reply.headers });
    };
  });
  await context.route("**/*", async (route) => {
    const request = route.request();
    try {
      const response = await respond(
        new Request(request.url(), {
          method: request.method(),
          headers: request.headers(),
          body: request.postDataBuffer() ?? undefined,
        }),
      );
      if (!response) return await route.abort("blockedbyclient");
      if (response.headers.get("content-type")?.startsWith("text/event-stream")) {
        const id = String(++nextStream);
        streams.set(id, response.body.getReader());
        return await route.fulfill({
          status: response.status,
          headers: { ...Object.fromEntries(response.headers), "x-fixture-stream": id },
          body: "",
        });
      }
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    } catch (error) {
      issues.push("Fixture " + request.url() + ": " + String(error));
      await route.abort().catch(() => {});
    }
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => issues.push(String(error.stack || error).slice(0, 500)));
  page.on("console", (event) => {
    // The opaque sandbox blocks xterm's initial autofocus. Keep that policy
    // intact. The terminal replay verifies click-to-focus and keyboard input.
    if (
      event.location().url === "https://app.infrawrench.com/pog-terminal.html" &&
      event.text() ===
        "Permissions policy violation: focus-without-user-activation is not allowed in this document."
    )
      return;
    if (event.type() === "error" && !event.text().startsWith("Failed to load resource:"))
      issues.push(event.text().slice(0, 250));
  });
  return page;
}
module.exports = { launch, openPage };
