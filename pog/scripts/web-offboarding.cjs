const assert = require("node:assert/strict");

module.exports = () => {
  const data = structuredClone(require("./tools.json"));
  const base = "/offboardings",
    current = base + "/off-1",
    record = data[current];
  const changes = [];
  let active = false,
    denied = false,
    reads = 0;
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url),
      prefix = "/api/org/green";
    if (!url.pathname.startsWith(prefix + base)) return;
    const path = url.pathname.slice(prefix.length),
      method = req.method;
    if (method === "GET") {
      if (path.endsWith("/export")) {
        assert.equal(url.searchParams.get("format"), "csv");
        return new Response("example,offboarding\n");
      }
      if (path === current) reads++;
      assert.ok(data[path], path);
      return Response.json(data[path]);
    }
    const body = path.endsWith("/rescan") ? undefined : await req.json();
    changes.push({ method, path, body });
    if (path === base) return Response.json({ offboarding: record, created: true });
    if (path === current + "/rescan") return Response.json(record);
    if (path === current || path === base + "/off-2") {
      Object.assign(data[path], body);
      return Response.json(data[path]);
    }
    const item = record.items.find((i) => i.id === path.split("/")[4]);
    assert.ok(item, path);
    if (method === "PATCH") {
      Object.assign(item, body);
      return Response.json(item);
    }
    if (!denied) {
      denied = true;
      return Response.json({ error: "Membership change denied" }, { status: 403 });
    }
    item.status = "done";
    return Response.json({ item, message: "Transfer recorded" });
  }
  async function replay(evaluate, wait) {
    const { click, button } = require("./web-cards.cjs")(evaluate, wait);
    const { press, field, run, check, delay } = require("./ui-replay.cjs")(evaluate, "offboarding");
    const enter = async (id) => {
      await run(
        (id) =>
          document
            .getElementById(id)
            .dispatchEvent(
              new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
            ),
        id,
      );
      await delay(140);
    };
    active = true;
    if (!(await evaluate(`!!${button("Offboarding")}`))) await click("Security");
    await click("Offboarding");
    await require("./offboarding-replay.cjs")(evaluate);
    assert.equal(changes.length, 0);
    await check("closed", "Reopen", "Add an alias");
    assert.equal(await run(() => document.getElementById("offboard-alias") === null), true);
    await press("Reopen");
    assert.deepEqual(changes.at(-1), {
      method: "PATCH",
      path: base + "/off-2",
      body: { status: "open" },
    });
    await press("All offboardings");
    await field("Email", "invalid");
    await press("Start offboarding");
    await check("invalid", "Enter the email address");
    assert.equal(changes.length, 1);
    await field("Email", "avery@example.org");
    await field("Aliases", "Ops-user, ops-user Avery@example.org,  Backup ");
    await enter("offboard-aliases");
    await check("created", "Team membership");
    assert.deepEqual(changes.at(-1), {
      method: "POST",
      path: base,
      body: { email: record.email, aliases: ["ops-user", "backup"] },
    });
    await field("Add an alias", "New-Alias");
    await enter("offboard-alias");
    await check("added", "new-alias");
    assert.deepEqual(changes.at(-1).body.aliases, [
      "ops-user",
      "avery@example.invalid",
      "new-alias",
    ]);
    await press("Remove alias new-alias");
    assert.deepEqual(changes.at(-1).body.aliases, ["ops-user", "avery@example.invalid"]);
    await press("Rescan");
    assert.equal(changes.at(-1).path, current + "/rescan");
    const before = changes.length;
    await press("Cancel offboarding");
    await press("Keep open");
    await press("Remove from organization");
    await press("Cancel");
    assert.equal(changes.length, before);
    await press("Remove from organization");
    await press("Confirm");
    await check("blocked", "Membership change denied");
    await press("Cancel");
    assert.deepEqual(changes.at(-1), {
      method: "POST",
      path: current + "/items/member/action",
      body: { action: "remove-member" },
    });
    assert.equal(
      await run(() =>
        [...document.querySelectorAll("button")].some((el) => el.innerText === "Revoke"),
      ),
      false,
    );
    await press("Not them");
    assert.deepEqual(changes.at(-1).body, { matchState: "rejected" });
    await press("Not them (2)");
    await press("Restore");
    await check("restored", "It's them");
    assert.deepEqual(changes.at(-1).body, { matchState: "unconfirmed" });
    await press("It's them");
    await check("matched", "Revoke");
    assert.deepEqual(changes.at(-1).body, { matchState: "confirmed" });
    const prior = reads;
    await press("Revoke");
    await press("Confirm");
    assert.deepEqual(changes.at(-1), {
      method: "POST",
      path: current + "/items/cloud/action",
      body: { action: "revoke" },
    });
    await check("revoked", "Transfer recorded");
    assert.equal(reads, prior);
    await press("Transfer ownership");
    await field("Who takes it over", "other");
    await press("Transfer ownership");
    await check("transferred", "Transfer recorded");
    assert.deepEqual(changes.at(-1), {
      method: "POST",
      path: current + "/items/resource/action",
      body: { action: "transfer-ownership", targetUserId: "other" },
    });
    await press("Reassign");
    await field("Who takes it over", "other");
    await press("Reassign");
    assert.deepEqual(changes.at(-1), {
      method: "POST",
      path: current + "/items/rotation/action",
      body: { action: "reassign-on-call", targetUserId: "other" },
    });
    await press("Skip");
    assert.equal(changes.at(-1).body.status, "skipped");
    await press("Reopen");
    assert.equal(changes.at(-1).body.status, "open");
    await press("Mark done");
    assert.equal(changes.at(-1).body.status, "done");
    await press("Reopen");
    await press("Remove from organization");
    await press("Confirm");
    await check("removed", "Transfer recorded");
    assert.equal(reads, prior + 1);
    await run(() => {
      const saved = HTMLAnchorElement.prototype.click;
      window.restoreCsv = () => {
        HTMLAnchorElement.prototype.click = saved;
        delete window.restoreCsv;
      };
      HTMLAnchorElement.prototype.click = function () {
        window.offboardingFile = this.download;
      };
    });
    try {
      await press("Export CSV");
      await wait("!!window.offboardingFile", "Missing CSV");
      assert.match(
        await evaluate("window.offboardingFile"),
        /^offboarding-avery@example.org-\d{4}-\d{2}-\d{2}\.csv$/,
      );
    } finally {
      await run(() => window.restoreCsv());
    }
    await press("Complete");
    await check("closed", "Completed", "Mark done");
    assert.equal(changes.at(-1).body.status, "completed");
    await press("Reopen");
    await press("Cancel offboarding");
    await press("Cancel offboarding");
    await check("canceled", "Canceled", "Mark done");
    assert.equal(changes.at(-1).body.status, "canceled");
    await press("Release service");
    await wait("location.href.includes('/api?plugin=aws&type=service')", "Missing resource route");
    active = false;
    console.log(
      "Browser offboarding identity, match gates, confirmation, transfers, checklist state and export passed",
    );
  }
  return { route, replay };
};
