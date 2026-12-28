const assert = require("node:assert/strict");

module.exports = () => {
  const data = structuredClone(require("./tools.json")["/access-review"]);
  const item = data.findings[0],
    p = item.principal;
  const writes = [],
    days = [],
    formats = [];
  let active = false,
    revoked = false;
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url),
      prefix = "/api/org/green",
      path = url.pathname.slice(prefix.length);
    if (!url.pathname.startsWith(prefix + "/")) return;
    const method = req.method;
    const denied = (error) => Response.json({ error }, { status: 403 });
    if (path === "/access-review") {
      assert.equal(method, "GET");
      days.push(url.searchParams.get("staleDays"));
      if (days.length === 1) return denied("No review access");
      return Response.json(data);
    }
    if (path === "/access-review/export") {
      assert.equal(url.searchParams.get("staleDays"), "180");
      const format = url.searchParams.get("format");
      formats.push(format);
      return new Response(
        format === "csv" ? "header,value\r\nrecord,1\r\n" : '{ "review": "fixture" }\n',
      );
    }
    if (path === "/resources/invoke-action") {
      writes.push({ method, path, body: await req.json() });
      if (!revoked) {
        revoked = true;
        return denied("Revoke disallowed");
      }
      return new Response(null, { status: 204 });
    }
    if (path !== "/access-review/dismissals") return;
    const body = method === "DELETE" ? Object.fromEntries(url.searchParams) : await req.json();
    writes.push({ method, path, body });
    if (writes.length === 1) return denied("Dismissal disallowed");
    if (method === "DELETE") {
      data.dismissed.pop();
      data.dismissedCount--;
      data.findings.unshift(item);
      data.totalCount++;
    } else {
      data.findings.shift();
      data.totalCount--;
      data.dismissed.push({
        ...item,
        dismissal: { ...body, dismissedAt: data.generatedAt, dismissedBy: "Tester" },
      });
      data.dismissedCount++;
    }
    return new Response(null, { status: 204 });
  }
  async function replay(evaluate, wait) {
    const { click, button } = require("./web-cards.cjs")(evaluate, wait);
    const { press, field, run, check, delay } = require("./ui-replay.cjs")(
      evaluate,
      "access-review",
    );
    active = true;
    if (!(await evaluate(`!!${button("Access review")}`))) await click("Security");
    await click("Access review");
    await check("denied", "No review access");
    await press("Retry");
    await require("./access-review-replay.cjs")(evaluate);
    assert.deepEqual(days, ["90", "90", "180"]);
    assert.equal(writes.length, 0);
    assert.equal(
      await run(
        () =>
          [...document.querySelectorAll("button")].filter((b) => b.innerText === "Revoke").length,
      ),
      2,
    );
    await run(() => {
      const saved = HTMLAnchorElement.prototype.click;
      window.reviewDownloads = [];
      window.restoreReview = () => {
        HTMLAnchorElement.prototype.click = saved;
        delete window.restoreReview;
      };
      HTMLAnchorElement.prototype.click = async function () {
        window.reviewDownloads.push([this.download, await (await fetch(this.href)).text()]);
      };
    });
    try {
      await press("CSV");
      await wait("window.reviewDownloads.length===1", "CSV missing");
      await press("JSON");
      await wait("window.reviewDownloads.length===2", "JSON missing");
      const downloads = await evaluate("window.reviewDownloads");
      assert.deepEqual(formats, ["csv", "json"]);
      assert.match(downloads[0][0], /^access-review-\d{4}-\d{2}-\d{2}\.csv$/);
      assert.equal(downloads[1][0], downloads[0][0].replace(".csv", ".json"));
      assert.equal(downloads[0][1], "header,value\r\nrecord,1\r\n");
      assert.equal(downloads[1][1], '{ "review": "fixture" }\n');
    } finally {
      await run(() => window.restoreReview());
    }
    await press("Dismiss");
    await field("access-reason", "Temporary mitigation");
    await run(() => {
      const input = document.getElementById("access-reason");
      input.click();
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }),
      );
    });
    await delay(50);
    await press("Confirm");
    await check("denied", "Dismissal disallowed");
    assert.equal(
      await run(() => document.getElementById("access-reason").value),
      "Temporary mitigation",
    );
    await press("Confirm");
    await check("saved", "Findings (2)");
    const key = { resourceId: item.resourceId, ruleId: item.ruleId };
    assert.deepEqual(writes.at(-1), {
      method: "POST",
      path: "/access-review/dismissals",
      body: { ...key, reason: "Temporary mitigation" },
    });
    await press("Dismissed (2)");
    await check("accepted", "Temporary mitigation");
    await run(() =>
      [...document.querySelectorAll("button")]
        .filter((b) => b.innerText === "Restore")
        .at(-1)
        .click(),
    );
    await check("restored", "Findings (3)", "Temporary mitigation");
    assert.deepEqual(writes.at(-1), {
      method: "DELETE",
      path: "/access-review/dismissals",
      body: key,
    });
    await press("Revoke");
    await press("Cancel");
    assert.equal(writes.length, 3);
    await press("Revoke");
    await press("Revoke");
    await check("blocked", "Revoke disallowed");
    await press("Revoke");
    await check("confirmed", "Admin privileges", "Revoke disallowed");
    assert.deepEqual(writes.at(-1), {
      method: "POST",
      path: "/resources/invoke-action",
      body: {
        accountId: p.accountId,
        pluginId: p.pluginId,
        resourceId: p.resourceId,
        resourceTypeId: p.resourceTypeId,
        actionId: p.revokeActionId,
      },
    });
    assert.equal(days.length, 6);
    await press("All principals (3)");
    await run(() => {
      const row = document.querySelector('[role=row][aria-label="Builder key"]');
      row.focus();
      row.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    await wait(
      "location.href.includes('/deploy-key?plugin=gcp&type=keys')",
      "Principal route missing",
    );
    active = false;
    console.log(
      "Browser access review groupings, history, denial, read-only export, confirmation and keyboard activation passed",
    );
  }
  return { route, replay };
};
