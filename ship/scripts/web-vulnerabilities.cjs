const assert = require("node:assert/strict");
module.exports = () => {
  const data = structuredClone(require("./tools.json"));
  const base = "/vulnerabilities";
  const feed = data[base],
    settings = data[base + "/settings"];
  const first = feed.findings[0];
  const writes = [],
    patches = [];
  let active = false,
    reads = 0,
    canEdit = true,
    settingsReads = 0,
    releaseFirstSave;
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url),
      prefix = "/api/org/green" + base;
    if (!url.pathname.startsWith(prefix)) return;
    const path = url.pathname.slice(prefix.length);
    const denied = (error) => Response.json({ error }, { status: 403 });
    if (path === "/settings") {
      if (req.method === "GET") {
        settingsReads++;
        return canEdit ? Response.json(settings) : denied("No settings access");
      }
      assert.equal(req.method, "PUT");
      const patch = await req.json();
      patches.push(patch);
      if (patches.length === 1) return denied("Settings denied");
      Object.assign(settings, patch);
      return Response.json(settings);
    }
    if (path === "" && req.method === "GET") {
      if (++reads === 1) return denied("Unavailable");
      return Response.json(feed);
    }
    assert.equal(path, "/dismissals");
    const body = req.method === "POST" ? await req.json() : Object.fromEntries(url.searchParams);
    writes.push({ method: req.method, body });
    if (writes.length === 1) return denied("Dismissal denied");
    if (writes.length === 2)
      await new Promise((resolve) => {
        releaseFirstSave = resolve;
      });
    if (req.method === "DELETE") {
      feed.dismissed.pop();
      feed.findings.unshift(first);
      feed.dismissedCount--;
      feed.totalCount++;
      feed.counts.critical++;
      return new Response(null, { status: 204 });
    }
    const dismissal = { ...body, dismissedAt: feed.generatedAt, dismissedBy: "Tester" };
    // A record may predate a change in the advisory's displayed identifier.
    if (body.artifactKey === "*") dismissal.advisoryId = "SAVED-ALIAS";
    feed.findings.shift();
    feed.dismissed.push({ ...first, dismissal });
    feed.dismissedCount++;
    feed.totalCount--;
    feed.counts.critical--;
    return Response.json(dismissal);
  }
  async function replay(evaluate, wait) {
    const { click, button } = require("./web-cards.cjs")(evaluate, wait);
    const {
      press,
      check,
      run,
      field,
      wait: until,
    } = require("./ui-replay.cjs")(evaluate, "vulnerabilities");
    active = true;
    if (!(await evaluate(`!!${button("Vulnerabilities")}`))) await click("Security");
    await click("Vulnerabilities");
    await check("offline", "Couldn't load the vulnerabilities");
    await press("Retry");
    await require("./vulnerabilities-replay.cjs")(evaluate);
    assert.equal(reads, 2, "Local filters refetched data");
    assert.equal(writes.length, 0);
    await field("Search vulnerabilities", "");
    await check("all", "3 of 3");
    await field("Minimum severity", "critical");
    await check("settings-denied", "Settings denied");
    assert.equal(
      await run(() => document.getElementById("vulnerability-min-severity").value),
      "high",
    );
    await field("Minimum severity", "critical");
    await field("Only alert on findings that are running", true);
    await field("Send vulnerability alerts", false);
    assert.deepEqual(patches, [
      { minSeverity: "critical" },
      { minSeverity: "critical" },
      { runningOnly: true },
      { alertsEnabled: false },
    ]);
    assert.ok(await run(() => document.getElementById("vulnerability-min-severity").disabled));
    for (const global of [false, true]) {
      await press("Dismiss");
      await check("prompt", "This image repository");
      if (global) await field("Everywhere", true);
      await field("Why is this acceptable? (optional)", "Test exception");
      await press("Confirm");
      if (!global) {
        await check("denied", "Dismissal denied");
        assert.equal(
          await run(() => document.getElementById("vuln-reason").value),
          "Test exception",
        );
        await press("Confirm");
        await until("Pending dismissal", () => !!releaseFirstSave);
        try {
          await check("pending", "Dismissing…");
          assert.deepEqual(
            await run(() =>
              [...document.querySelectorAll("button")]
                .filter((b) => b.innerText === "Dismiss")
                .map((b) => b.disabled),
            ),
            [true, false, false],
          );
          await run(() =>
            [...document.querySelectorAll("button")]
              .filter((b) => b.innerText === "Dismiss")[1]
              .click(),
          );
          await check("second-draft", "This function");
          await field("vuln-reason", "Second draft");
        } finally {
          releaseFirstSave();
        }
      }
      await check("accepted", "Dismissed (2)", "DEMO-001");
      if (!global) {
        assert.equal(
          await run(() => document.getElementById("vuln-reason")?.value),
          "Second draft",
        );
        await press("Cancel");
      }
      const key = { advisoryId: first.advisoryId, artifactKey: global ? "*" : first.artifact.key };
      assert.deepEqual(writes.at(-1), {
        method: "POST",
        body: { ...key, reason: "Test exception" },
      });
      await press("Dismissed (2)");
      await check("history", "Test exception");
      await run(() =>
        [...document.querySelectorAll("button")]
          .filter((b) => b.innerText === "Restore")
          .at(-1)
          .click(),
      );
      await check("restored", "3 of 3", "Test exception");
      assert.deepEqual(writes.at(-1), {
        method: "DELETE",
        body: global ? { ...key, advisoryId: "SAVED-ALIAS" } : key,
      });
      await press("Dismissed (1)");
    }
    await press("Payments");
    await wait("location.href.includes('/services?service=svc-1')", "Service route missing");
    canEdit = false;
    await click("Vulnerabilities");
    await check("read-only", "3 of 3", "Send vulnerability alerts");
    assert.ok(settingsReads >= 2);
    await press("Running in 1 Service");
    await press("API runtime");
    await wait(
      "location.href.includes('/api?plugin=aws&type=service')",
      "Running resource route missing",
    );
    active = false;
    console.log(
      "Browser vulnerability filters, dismissal scopes, restore, alert settings and linked resources passed",
    );
  }
  return { route, replay };
};
