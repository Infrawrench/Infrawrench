const assert = require("node:assert/strict");
module.exports = () => {
  const all = structuredClone(require("./tools.json"));
  const posture = all["/posture"],
    feed = all["/leaked-secrets"];
  const original = posture.findings[0];
  const identity = { resourceId: original.resourceId, ruleId: original.ruleId };
  let active = false,
    offline = true,
    deny = true,
    scans = 0;
  const writes = [];
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url),
      prefix = "/api/org/green";
    if (!url.pathname.startsWith(prefix + "/")) return;
    const path = url.pathname.slice(prefix.length);
    if (!path.startsWith("/posture") && !path.startsWith("/leaked-secrets")) return;
    const error = (message) => Response.json({ error: message }, { status: 403 });
    if (req.method === "GET" && path === "/posture") {
      if (offline) {
        offline = false;
        return error("Posture offline");
      }
      return Response.json(posture);
    }
    if (req.method === "GET" && path === "/leaked-secrets") return Response.json(feed);
    const body = req.method === "POST" ? await req.json() : Object.fromEntries(url.searchParams);
    writes.push({ method: req.method, path, body });
    if (path === "/posture/dismissals") {
      if (deny) {
        deny = false;
        return error("Action denied");
      }
      if (req.method === "DELETE") {
        posture.dismissed.pop();
        posture.findings.unshift(original);
        posture.counts.critical++;
        posture.dismissedCount--;
        posture.totalCount++;
        return new Response(null, { status: 204 });
      }
      const dismissal = { ...body, dismissedBy: "Alex", dismissedAt: "2026-12-15T10:00:00Z" };
      posture.findings.shift();
      posture.dismissed.push({ ...original, dismissal });
      posture.counts.critical--;
      posture.dismissedCount++;
      posture.totalCount--;
      return Response.json(dismissal);
    }
    const leak = feed.leaks[0];
    if (path === "/leaked-secrets/scan") {
      scans++;
      if (scans === 1) return error("Scanner unavailable");
      if (scans === 3) leak.rotation.mode = "replace";
      if (scans === 4) leak.rotation.mode = "reissue";
      return Response.json({ scanned: 2, errors: 1, newLeaks: 0 });
    }
    if (!path.startsWith("/leaked-secrets/" + leak.id + "/"))
      return error("Unrecognised operation");
    const action = path.split("/").at(-1);
    feed.counts[leak.status]--;
    leak.status = action === "reopen" ? "open" : action === "dismiss" ? "dismissed" : "rotated";
    feed.counts[leak.status]++;
    if (action === "dismiss") {
      leak.dismissedReason = body.reason;
      leak.dismissedComment = body.comment;
    }
    return Response.json({ leak });
  }

  async function replay(evaluate, wait) {
    const { click, button } = require("./web-cards.cjs")(evaluate, wait);
    const { press, check, run, field } = require("./ui-replay.cjs")(evaluate, "posture");
    const last = async (label) => {
      await run((label) => {
        const b = [...document.querySelectorAll("button")].filter(
          (el) => el.innerText.trim() === label,
        );
        if (b.length < 2 || b.at(-1).disabled) throw Error("Missing confirmation " + label);
        b.at(-1).click();
      }, label);
    };
    active = true;
    if (!(await evaluate(`!!${button("Posture")}`))) await click("Security");
    await click("Posture");
    await check("scanner", "Demo key");
    await check("offline", "Posture offline");
    await press("Retry");
    await require("./posture-replay.cjs")(evaluate);
    assert.equal(writes.length, 0, "Opening and cancelling must not mutate anything");
    await press("Dismiss");
    await field("Why is this acceptable? (optional)", "Static website");
    await press("Confirm");
    await check("denied", "Action denied");
    await press("Confirm");
    await check("accepted", "Static website", "Action denied");
    await last("Restore");
    await check("restored", "Anyone can read", "Static website");
    const accept = {
      method: "POST",
      path: "/posture/dismissals",
      body: { ...identity, reason: "Static website" },
    };
    assert.deepEqual(writes.splice(0), [
      accept,
      accept,
      { method: "DELETE", path: accept.path, body: identity },
    ]);
    await press("Open (1)");
    await press("Scan now");
    await check("unavailable", "Scanner unavailable");
    const scan = async () => {
      await press("Scan now");
      await check("scan", "Scanned 2 accounts, 1 failed. New leaks: 0.");
      await wait(`${button("Scan now")}?.disabled===false`, "Scan still pending");
    };
    await scan();
    await press("Dismiss");
    await field("Reason", "used-in-tests");
    await field("Note (optional)", " Test output ");
    await field("Also close the alert on Secret scanning", false);
    await run(() =>
      [...document.getElementById("leak-note").closest(".mt-3").querySelectorAll("button")]
        .find((b) => b.innerText === "Dismiss")
        .click(),
    );
    await check("accepted-leak", "No open leaks.");
    assert.deepEqual(writes.at(-1).body, {
      reason: "used-in-tests",
      comment: "Test output",
      resolveUpstream: false,
    });
    await press("Dismissed (1)");
    await check("dismissed-leak", "Used in tests. Test output");
    async function reopen() {
      await press("Reopen");
      await check("reopen", "Open (1)");
      await press("Open (1)");
      await check("reopened", "Demo key");
    }
    await reopen();
    await press("Mark rotated");
    await last("Mark rotated");
    await check("marked", "No open leaks.");
    assert.ok(writes.at(-1).path.endsWith("/mark-rotated"));
    await press("Rotated (1)");
    await reopen();
    await scan();
    await press("Replace value");
    await wait(`${button("Rotate now")}?.disabled===true`, "Blank value must not rotate");
    await field("New value", "synthetic-test-value");
    await press("Rotate now");
    await check("replaced", "No open leaks.");
    assert.deepEqual(writes.at(-1).body, { value: "synthetic-test-value", resolveUpstream: true });
    await press("Rotated (1)");
    await reopen();
    await scan();
    await press("Rotate");
    await check("warning", "Anything outside Infrawrench");
    await press("Rotate now");
    await check("rotated", "No open leaks.");
    assert.deepEqual(writes.at(-1).body, { resolveUpstream: true });
    assert.ok(writes.at(-1).path.endsWith("/rotate"));
    await press("Web assets");
    await wait(
      "decodeURIComponent(location.href).includes('/projects/demo/buckets/assets?')",
      "Wrong finding route",
    );
    active = false;
    console.log(
      "Browser posture grouping, dismissal, restore, scanner failure, refresh, reopen and rotation passed",
    );
  }
  return { route, replay };
};
