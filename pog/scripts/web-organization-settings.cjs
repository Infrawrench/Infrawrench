const assert = require("node:assert/strict");
const newFixture = require("./organization-settings-fixture.cjs");

module.exports = () => {
  let active = false;
  const fixture = newFixture();
  const route = (req) => (active ? fixture.route(req) : undefined);
  const { writes, reads } = fixture;
  const latest = (method, path, body) => assert.deepEqual(writes.at(-1), { method, path, body });
  async function replay(evaluate, waitFor) {
    const { press, field, run, check, wait, delay } = require("./ui-replay.cjs")(
      evaluate,
      "organization-settings",
    );
    const enabled = (label) =>
      run(
        (label) =>
          [...document.querySelectorAll("button")].find((b) => b.innerText.trim() === label)
            ?.disabled === false,
        label,
      );
    const value = (id) => run((id) => document.getElementById(id)?.value, id);
    const settings = async () => {
      await evaluate(
        '[...document.querySelectorAll("button")].findLast(el=>el.innerText.trim()==="Settings").click()',
      );
      await waitFor(
        "document.body.innerText.includes('Break-glass Access')",
        "Settings navigation",
      );
    };
    active = true;
    try {
      await settings();
      await press("Break-glass Access");
      await check("access", "Denied by Lee: Duplicate");
      await check("active", "Live: ");
      await press("End now");
      await check("ended", "Waiting for a decision", "Active elevations");
      latest("POST", "/access-requests/live/revoke", null);
      await press("Approve");
      await check("approved", "Validate a customer restoration", "Repair the staging database");
      latest("POST", "/access-requests/pending%2F1/approve", null);
      await press("Deny");
      await check("denied", "Nothing is waiting.");
      latest("POST", "/access-requests/pending%2F2/deny", null);
      await press("Request access");
      assert.equal(await enabled("Request"), false);
      assert.ok(await run(() => document.getElementById("access-permission-0").disabled));
      await field("resources:write");
      await field("access-reason", "Discard this draft");
      await press("Cancel");
      await check("request-cancel", "Request access", "For how long");
      latest("POST", "/access-requests/pending%2F2/deny", null);
      await press("Request access");
      assert.equal(await value("access-reason"), "");
      assert.equal(await run(() => document.getElementById("access-permission-1").checked), false);
      await field("resources:write");
      await press("2h");
      await field("access-reason", " short ");
      assert.equal(await enabled("Request"), false);
      const reason = 'Restore "prod" from snapshot';
      await field("access-reason", reason);
      await press("Request");
      await check("refused", "Request rejected");
      assert.equal(await value("access-reason"), reason);
      await press("Request");
      await check("requested", reason, "Request rejected");
      latest("POST", "/access-requests", {
        permissions: ["resources:write"],
        reason,
        durationMinutes: 120,
      });
      await press("Withdraw");
      await check("withdrawn", "Nothing is waiting.");
      latest("POST", "/access-requests/own/withdraw", null);
      await press("Credential Hygiene");
      await check("report", "Review the 90-day report");
      await press("30d");
      await check("report-failed", "Audit report unavailable");
      await press("365d");
      await check(
        "history",
        "This organization has no audit history yet",
        "Audit report unavailable",
      );
      await press("180d");
      await check("longer", "Review the 180-day report");
      assert.deepEqual(
        reads.filter((path) => path.startsWith("/credential-hygiene")),
        [90, 30, 365, 180].map((n) => "/credential-hygiene?windowDays=" + n),
      );
      await press("Fix");
      await waitFor(
        "!!document.getElementById('team-invite-email')",
        "Open team from audit finding",
      );
      for (const [title, entry] of [
        ["Unused API key", "Create API Key"],
        ["Unused SSH key", "Generate Key"],
      ]) {
        await press("Credential Hygiene");
        await check("report-key", "3 findings (1 high, 1 medium, 1 low)");
        await run((title) => {
          [...document.querySelectorAll("button")]
            .find((b) => b.innerText.trim() === "Fix" && b.parentElement.innerText.includes(title))
            .click();
        }, title);
        await check("review-key", entry, "3 findings");
      }
      await press("On-call");
      await check("now", "Escalates to lee@example.invalid");
      await press("Platform");
      await check("shifts", "NEXT SHIFTS", "No upcoming shifts.");
      const previewReads = () =>
        reads.filter((path) => path === "/on-call/schedules/ops%2F1/shifts?count=8").length;
      assert.equal(previewReads(), 1, "Opening a schedule should make one preview request");
      await press("Platform");
      await check("collapsed", "Arrange cover", "NEXT SHIFTS");
      await press("Platform");
      await check("reopened", "NEXT SHIFTS", "No upcoming shifts.");
      assert.equal(previewReads(), 2, "Reopening a schedule should refresh the preview");
      await press("Arrange cover");
      await press("Save cover");
      await check("missing", "Choose who is covering.");
      await field("Who is covering", "lee");
      await field("From", "2027-05-02T08:00");
      await field("Until", "2027-05-01T09:00");
      await press("Save cover");
      await check("window", "The cover must end after it starts.");
      await field("Until", "2027-05-04T09:00");
      await press("Save cover");
      await check("cover", "Weekend cover", "Save cover");
      const stamps = await run(() =>
        ["2027-05-02T08:00", "2027-05-04T09:00"].map((date) => new Date(date).toISOString()),
      );
      latest("POST", "/on-call/overrides", {
        scheduleId: "ops/1",
        userId: "lee",
        startsAt: stamps[0],
        endsAt: stamps[1],
        reason: null,
      });
      await press("Cancel");
      await check("cancel", "NEXT SHIFTS", "Weekend cover");
      latest("DELETE", "/on-call/overrides/cover%2F1", null);
      await press("Edit");
      await field("rotation-name", "Platform support");
      await field("rotation-days", "2");
      await field("rotation-live");
      await press("lee@example.invalid");
      await press("1Ada Chen");
      await press("Ada Chen");
      await press("Save");
      await check("rotation", "Platform support", "Rotation is live");
      latest("PATCH", "/on-call/schedules/ops%2F1", {
        name: "Platform support",
        rotationDays: 2,
        enabled: false,
        timezone: "Europe/London",
        handoffTime: "09:00",
        startDate: "2027-05-01",
        participantUserIds: ["lee", "ada"],
      });
      await press("Delete");
      await check("deleted", "No rotations yet.");
      latest("DELETE", "/on-call/schedules/ops%2F1", null);
      await press("New rotation");
      await field("rotation-name", "Discard this draft");
      await press("Cancel");
      await check("rotation-cancel", "No rotations yet.", "Rotation is live");
      latest("DELETE", "/on-call/schedules/ops%2F1", null);
      await press("New rotation");
      assert.equal(await value("rotation-name"), "");
      await press("Save");
      await check("missing-name", "A name is required.");
      await field("rotation-name", "Weekend primary");
      await field("rotation-zone", "UTC");
      await field("rotation-start", "2027-06-01");
      await press("Save");
      await check("missing-members", "Add at least one person to the rotation.");
      await press("Ada Chen");
      await press("Save");
      await check("created", "Weekend primary", "Rotation is live");
      latest("POST", "/on-call/schedules", {
        name: "Weekend primary",
        timezone: "UTC",
        handoffTime: "09:00",
        startDate: "2027-06-01",
        rotationDays: 7,
        enabled: true,
        participantUserIds: ["ada"],
      });
      await check("events", "Demo responder · retrying (3 failed attempts)");
      await field("Show who is on call", "stale");
      await wait("Blocked provider preview", fixture.pending);
      await field("Show who is on call", "ops/a");
      await check(
        "external",
        "Weekend responder (level 2) · not an Infrawrench member, so no push",
      );
      fixture.resume();
      await delay(160);
      await check("latest", "Weekend responder", "Stale responder");
      await field("Show who is on call", "");
      await check("cleared-source", "Demo responder", "Weekend responder");
      assert.equal(
        await run(() => document.getElementById("paging-secret-demo/1").type),
        "password",
      );
      await field("Webhook signing secret", "fixture-only");
      await press("Save secret");
      await check("secret-rejected", "Secret rejected");
      await press("Save secret");
      await check("secret", "Forget secret", "Secret rejected");
      latest("PUT", "/paging-providers/demo%2F1/settings", {
        inboundEnabled: true,
        webhookSecret: "fixture-only",
      });
      assert.equal(await value("paging-secret-demo/1"), "");
      await press("Forget secret");
      await check("forgot", "Save secret", "Forget secret");
      latest("PUT", "/paging-providers/demo%2F1/settings", {
        inboundEnabled: true,
        webhookSecret: null,
      });
      await press("Sync now");
      await check("synced", "Reconciled 2 incidents.");
      latest("POST", "/paging-providers/demo%2F1/sync", null);
      await field("paging-mirror-demo/1");
      await check("mirror-off", "Demo responder", "Sync now");
      latest("PUT", "/paging-providers/demo%2F1/settings", { inboundEnabled: false });
      await field("paging-mirror-demo/1");
      await check("mirror-on", "Sync now", "Forget secret");
      latest("PUT", "/paging-providers/demo%2F1/settings", { inboundEnabled: true });
      await press("Approvals");
      await check("inbox", "Approval needed: Publish report");
      await press("Monthly summary");
      await waitFor("!!document.getElementById('workflow-list-search')", "Open workflow workspace");
      await settings();
      await press("Approvals");
      await check("returned", "Approval needed: Publish report");
      await press("Deny");
      await check("conflict", "Already decided", "Approval needed: Publish report");
      latest("POST", "/workflow-approvals/review-17/deny", null);
      await press("Approve");
      await check("empty", "Nothing waiting.", "Already decided");
      latest("POST", "/workflow-approvals/retry%2F1/approve", null);
      assert.ok(reads.filter((path) => path === "/workflow-approvals?status=pending").length >= 3);
      console.log("Browser access, hygiene, rotations, paging and workflow decisions passed");
    } finally {
      active = false;
      fixture.resume();
    }
  }
  return { route, replay };
};
