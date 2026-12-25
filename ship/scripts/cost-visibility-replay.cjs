const assert = require("node:assert/strict");

// The Electron renderer stores only this fixture's changes in sessionStorage.
// Ship web uses an in-memory stub with the same owners, filters and failures.
module.exports = async (evaluate, capture, selectEvidence) => {
  const { run, wait, press, check, field, scrollPanelEnd } = require("./ui-replay.cjs")(
    evaluate,
    "scope",
    capture,
  );
  if (selectEvidence && !(await run(() => window.__comparisonSettings === true))) {
    throw Error("Scope replay requires simulated settings");
  }
  const choose = (name, fieldLabel, selector, labels, value) =>
    selectEvidence ? selectEvidence(name, selector, labels, value) : field(fieldLabel, value);
  const saveDisabled = () =>
    run(
      () =>
        [...document.querySelectorAll("button")].find((b) => b.innerText === "Save scope")
          ?.disabled,
    );
  const kind = 'select:has(option[value="api_key"]):has(option[value="member"])';
  const warning = "A scope with nothing picked hides all costs from this principal.";
  const restricted = "Engineering → Platform or Example services";
  await wait("Empty scopes", (text) => text.includes("No scopes yet."));
  await press("Add a scope");
  await check("new", warning);
  assert.equal(await saveDisabled(), true);
  await choose(
    "scope-roles",
    "Role",
    'select:has(option[value="role-admin"])',
    ["Choose…", "Admin", "Member", "Reviewer"],
    "role-admin",
  );
  assert.equal(await saveDisabled(), false);
  await check("role", warning);
  await choose("scope-kinds", "Applies to", kind, ["Role", "Member", "API key"], "member");
  assert.equal(await saveDisabled(), true);
  await choose(
    "scope-members",
    "Member",
    'select:has(option[value="other"])',
    ["Choose…", "Sam Example (sam@example.test)"],
    "other",
  );
  await check("member", warning);
  await field("Applies to", "api_key");
  assert.equal(await saveDisabled(), true);
  await choose(
    "scope-keys",
    "API key",
    'select:has(option[value="test-key"])',
    ["Choose…", "Release metrics (example…)"],
    "test-key",
  );
  await check("key", warning);
  await field("Applies to", "role");
  assert.equal(await saveDisabled(), true);
  await field("Role", "role-admin");
  await choose(
    "scope-filters",
    "Saved filter (optional)",
    'select:has(option[value="filter-a"])',
    ["None", "Production"],
    "filter-a",
  );
  await check("filter", "Will see: Filtered by Production", warning);
  await press("Save scope");
  await wait("Scope list after save", (text) => text.includes("Add a scope"));
  await check("saved", "Filtered by Production", "Save scope");
  await press("Edit");
  await check("edit", "Will see: Filtered by Production");
  assert.equal(await run((selector) => document.querySelector(selector)?.disabled, kind), true);
  await press("Cancel");
  await press("Remove");
  await check("removed", "No scopes yet.", "Filtered by Production");
  await press("Add a scope");
  await field("Role", "role-admin");
  await field("Engineering → Platform");
  await field("Example services");
  await check("targets", "Will see: " + restricted, warning);
  await press("Save scope");
  await check("retry", "Could not save scope");
  await scrollPanelEnd("Save scope");
  await check("retry-bottom", "Will see: " + restricted);
  await press("Save scope");
  await wait("Scope list after retry", (text) => text.includes("Add a scope"));
  await check("combined", restricted, "Save scope");
  if (selectEvidence) {
    const [saved] = await run(() => JSON.parse(sessionStorage.getItem("fixture-scopes")));
    assert.equal(saved.principalKind, "role");
    assert.equal(saved.principalId, "role-admin");
    assert.deepEqual(saved.costCentreIds, ["platform"]);
    assert.deepEqual(saved.accountIds, ["example"]);
    assert.equal(saved.savedFilterId, null);
    await run(() => sessionStorage.removeItem("fixture-scopes"));
  }
};
