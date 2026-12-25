const assert = require("node:assert/strict");

// Shared, non-mutating comparisons against Electron's organization fixture.
// Edits remain in the draft and the trusted-host review is never confirmed.
module.exports = async (evaluate, name, capture) => {
  const { run, field, press, check, wait } = require("./ui-replay.cjs")(evaluate, name, capture);
  switch (name) {
    case "settings-bastions":
      await wait("Bastions", (text) => text.includes("New Bastion"));
      await press("New Bastion");
      await field("bastion-name", "build-egress");
      await check("draft", "Register a bastion");
      assert.equal(await run(() => document.getElementById("bastion-name").value), "build-egress");
      return;
    case "settings-ssh-host-keys":
      await wait("Trust list", (text) => text.includes("Copy fingerprint"));
      await press("Revoke");
      await check("revoke", "Currently trusted fingerprint");
      return;
    case "settings-audit-log":
      await wait("Audit table", (text) => text.includes("No audit events found."));
      await field("audit-entity-filter", "dashboard");
      await check("filtered", "No audit events found.");
      assert.equal(
        await run(() => document.getElementById("audit-entity-filter").value),
        "dashboard",
      );
      return;
    case "settings-session-recordings":
      await wait("Recording policy", (text) => text.includes("Record SSH sessions"));
      await field("Filter by status", "complete");
      await check("filtered", "Recording is off");
      assert.equal(
        await run(() => document.querySelector('select[aria-label="Filter by status"]').value),
        "complete",
      );
      return;
    default:
      throw new Error("Unknown access settings fixture " + name);
  }
};
