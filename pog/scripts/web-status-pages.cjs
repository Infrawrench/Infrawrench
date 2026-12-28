const assert = require("node:assert/strict");
const fixture = require("./tools.json");

module.exports = () => {
  let active = false,
    failLookup = true,
    failUpdate = true;
  const pages = structuredClone(fixture["/status-pages"].pages);
  const writes = [];
  const fail = (message) => Response.json({ error: message }, { status: 409 });
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/org/green/")) return;
    const path = url.pathname.slice("/api/org/green".length);
    if (path === "/probes") {
      if (failLookup) {
        failLookup = false;
        return fail("Picker unavailable");
      }
      return Response.json(fixture[path]);
    }
    if (!path.startsWith("/status-pages")) return;
    if (req.method === "GET") return Response.json({ pages });
    const raw = await req.text();
    const body = raw ? JSON.parse(raw) : null;
    writes.push({ path, method: req.method, body });
    if (path === "/status-pages/main/rotate-slug" && req.method === "POST") {
      pages[0].slug = "replacement";
      return Response.json(pages[0]);
    }
    if (path === "/status-pages/main" && req.method === "DELETE") {
      pages.shift();
      return new Response(null, { status: 204 });
    }
    if (body?.components) {
      if (failUpdate) {
        failUpdate = false;
        return fail("Name in use");
      }
      const components = body.components.map((c, index) => ({
        ...c,
        position: index,
        probeEnabled: index !== 1,
        probeName: c.probeId === "edge" ? "Ingress" : "Website",
      }));
      const page = { ...body, components };
      if (req.method === "POST") {
        pages.push({ ...page, id: "draft", published: false, slug: "draft" });
        return Response.json(pages.at(-1));
      }
      return Response.json(Object.assign(pages[0], page));
    }
    if (path === "/status-pages/main" && req.method === "PUT")
      return Response.json(Object.assign(pages[0], body));
    return fail("Unexpected mutation");
  }
  async function replay(evaluate, wait) {
    const { button, click, ready } = require("./web-cards.cjs")(evaluate, wait);
    const { press, field, check, run } = require("./ui-replay.cjs")(evaluate, "status-pages");
    active = true;
    if (!(await evaluate(`!!${button("Status pages")}`))) await click("Incident response");
    await click("Status pages");
    await check("lookup fallback", "Customer API");
    await press("Unpublish");
    await check("draft", "Draft", "Unpublish");
    assert.deepEqual(writes.at(-1), {
      path: "/status-pages/main",
      method: "PUT",
      body: { published: false },
    });
    await press("Publish");
    await check("confirm", "without signing in");
    await press("Cancel");
    await press("New link");
    await press("Cancel");
    await press("Delete");
    await press("Cancel");
    assert.equal(writes.length, 1);
    await press("Publish");
    await press("Publish");
    await check("live", "Unpublish");
    assert.deepEqual(writes.at(-1).body, { published: true });
    await require("./status-pages-replay.cjs")(evaluate, async (step) => {
      if (step.endsWith("-order")) {
        const names = await evaluate(
          "Array.from(document.querySelectorAll('[id^=status-label-]')).map(el=>el.id)",
        );
        assert.deepEqual(names, ["status-label-site", "status-label-edge"]);
      }
    });
    await press("Create page");
    await check("title", "A title is required");
    await press("Cancel");
    await press("Edit");
    await ready("status-title", "Customer API");
    await field("status-support", "javascript:alert(1)");
    await press("Save changes");
    await check("invalid", "Support links must be");
    assert.equal(writes.length, 2);
    await field("status-support", "https://example.test/support");
    await field("Add a probe", "site");
    await field("status-group-site", " Main ");
    await field("status-label-site", "Site");
    await press("Move Website up");
    await press("Save changes");
    await check("rejected", "Name in use");
    await ready("status-label-site", "Site");
    await press("Save changes");
    await check("updated", "Some probes are paused", "Edit status page");
    assert.deepEqual(writes.at(-1).body, {
      title: "Customer API",
      description: null,
      supportUrl: "https://example.test/support",
      showUptime: false,
      showHistory: false,
      components: [
        { probeId: "site", label: "Site", groupName: "Main" },
        { probeId: "edge", label: "Edge", groupName: null },
      ],
    });
    await press("New link");
    await press("New link");
    await check("replacement", "/status/replacement", "/status/main");
    await run(() => {
      document.execCommand = (op) =>
        op === "copy" && !!(window.copiedStatusUrl = document.activeElement.value);
    });
    try {
      await press("Copy");
      assert.equal(
        await evaluate("window.copiedStatusUrl"),
        "https://app.infrawrench.com/status/replacement",
      );
    } finally {
      await run(() => {
        delete document.execCommand;
        delete window.copiedStatusUrl;
      });
    }
    await press("New page");
    await field("status-title", " Staging ");
    await field("status-uptime", "");
    await field("Add a probe", "edge");
    await field("Add a probe", "site");
    await press("Remove Website");
    await press("Create page");
    await check("created", "Staging", "New status page");
    assert.deepEqual(writes.at(-1).body, {
      title: "Staging",
      description: null,
      supportUrl: null,
      showUptime: false,
      showHistory: true,
      components: [{ probeId: "edge", label: null, groupName: null }],
    });
    await press("Delete");
    await press("Delete");
    await check("deletion", "Staging", "Customer API");
    assert.equal(writes.at(-1).method, "DELETE");
    active = false;
    console.log(
      "Browser status pages, picker fallback, ordering, publication, rotation and draft save passed",
    );
  }
  return { route, replay };
};
