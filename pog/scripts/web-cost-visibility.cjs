const assert = require("node:assert/strict");
const replayScopes = require("./cost-visibility-replay.cjs");

module.exports = () => {
  const fixtures = structuredClone(require("./organization.json"));
  fixtures["/saved-cost-filters"] = [{ id: "filter-a", name: "Production" }];
  fixtures["/api-keys"].push({
    id: "revoked",
    name: "Old",
    prefix: "old",
    revokedAt: "2026-01-01",
  });
  fixtures["/team/members"].push({ id: "other-owner", role: "owner", email: "owner@example.test" });
  fixtures["/accounts"] = [];
  fixtures["/cost-centres"] = [];
  const scopes = fixtures["/cost-visibility"];
  const writes = [];
  let active = false;
  let reject = false;
  let hold = false;
  let mismatch = false;
  let resume;

  async function route(req) {
    if (!active) return;
    const path = new URL(req.url).pathname.replace(/^\/api\/org\/green/, "");
    if (req.method === "GET") {
      if (Object.hasOwn(fixtures, path)) return Response.json(fixtures[path]);
      return;
    }
    if (req.method === "PUT" && path === "/cost-visibility") {
      const body = await req.json();
      writes.push(body);
      if (reject) {
        reject = false;
        return Response.json({ error: "Could not save scope" }, { status: 409 });
      }
      if (hold) {
        hold = false;
        await new Promise((resolve) => {
          resume = resolve;
        });
        return Response.json({ error: "Permission denied" }, { status: 403 });
      }
      const saved = { ...body, id: "scope", principalLabel: "Admin" };
      if (mismatch) {
        mismatch = false;
        return Response.json({ ...saved, principalKind: "member" });
      }
      scopes.scopes = [saved];
      return Response.json(saved);
    }
    if (req.method === "DELETE" && path === "/cost-visibility/role/role-admin") {
      writes.push(path);
      scopes.scopes = [];
      fixtures["/accounts"] = [{ id: "example", displayName: "Example services" }];
      fixtures["/cost-centres"] = require("./allocation.json")["/cost-centres"];
      reject = true;
      return Response.json({ ok: true });
    }
    return Response.json({ error: "Unexpected scope change" }, { status: 400 });
  }

  async function replay(evaluate, waitFor) {
    const { run, press, field, check, wait } = require("./ui-replay.cjs")(evaluate, "scope");
    const options = () =>
      run(() => [...document.getElementById("scope-principal").options].map((o) => o.value));
    const disabled = (id) => run((id) => document.getElementById(id)?.disabled, id);
    active = true;
    try {
      await run(() =>
        [...document.querySelectorAll("button")]
          .findLast((el) => el.innerText.trim() === "Settings")
          .click(),
      );
      await waitFor('document.body.innerText.includes("Break-glass Access")', "Settings");
      await press("Cost Visibility");
      await replayScopes(evaluate, async (key) => {
        if (key === "scope-role")
          assert.deepEqual(await options(), ["", "role-admin", "role-member", "role-reviewer"]);
        if (key === "scope-member") assert.deepEqual(await options(), ["", "other"]);
        if (key === "scope-key") assert.deepEqual(await options(), ["", "test-key"]);
        if (key === "scope-edit") {
          assert.equal(await disabled("scope-kind"), true);
          assert.equal(await run(() => !!document.getElementById("scope-principal")), false);
        }
      });
      const base = { principalKind: "role", principalId: "role-admin" };
      const combined = {
        ...base,
        accountIds: ["example"],
        costCentreIds: ["platform"],
        savedFilterId: null,
      };
      assert.deepEqual(writes, [
        { ...base, accountIds: [], costCentreIds: [], savedFilterId: "filter-a" },
        "/cost-visibility/role/role-admin",
        combined,
        combined,
      ]);
      await press("Add a scope");
      assert.deepEqual(await options(), ["", "role-member", "role-reviewer"]);
      await press("Cancel");
      await press("Edit");
      await field("Saved filter (optional)", "filter-a");
      await check(
        "combined-filter",
        "Will see: Engineering → Platform or Example services, filtered by Production",
      );
      await run(() => document.querySelector('label[for="scope-account-example"] span').click());
      await check("centre-only", "Will see: Engineering → Platform, filtered by Production");
      hold = true;
      await press("Save scope");
      await wait("In-flight save", () => !!resume);
      assert.equal(
        await run(
          () =>
            [...document.querySelectorAll("button")].find((b) => b.innerText === "Saving…")
              ?.disabled,
        ),
        true,
      );
      resume();
      resume = undefined;
      await check("denied", "Permission denied");
      await check("draft-retained", "Will see: Engineering → Platform, filtered by Production");
      assert.deepEqual(writes[4], { ...combined, accountIds: [], savedFilterId: "filter-a" });
      mismatch = true;
      await press("Save scope");
      await check("wrong-principal", "Couldn’t confirm the scope change.", "Permission denied");
      await check("draft-retained", "Will see: Engineering → Platform, filtered by Production");
      assert.deepEqual(writes[5], writes[4]);
      await press("Cancel");
      assert.equal(writes.length, 6);

      // Existing scopes at the cap must permit removal before replacement.
      const centres = Array.from({ length: 51 }, (_, i) => ({
        id: "c" + i,
        parentId: null,
        name: "Centre " + i,
      }));
      const accounts = Array.from({ length: 201 }, (_, i) => ({
        id: "a" + i,
        displayName: "Account " + i,
      }));
      fixtures["/cost-centres"] = centres;
      fixtures["/accounts"] = accounts;
      scopes.scopes[0].costCentreIds = centres.slice(0, -1).map((c) => c.id);
      scopes.scopes[0].accountIds = accounts.slice(0, -1).map((a) => a.id);
      await press("Apps");
      await press("Cost Visibility");
      await check("at-limit", "Centre 49");
      await press("Edit");
      for (const [prefix, last] of [
        ["scope-centre-c", 50],
        ["scope-account-a", 200],
      ]) {
        assert.equal(await disabled(prefix + last), true);
        assert.equal(await disabled(prefix + "0"), false);
        await field(prefix + "0");
        assert.equal(await disabled(prefix + last), false);
        await field(prefix + last);
        assert.equal(await disabled(prefix + "0"), true);
      }
      await press("Cancel");
      assert.equal(writes.length, 6);
      console.log(
        "Browser cost visibility roles, members, keys, combined scopes, limits, retry and cancellation passed",
      );
    } finally {
      resume?.();
      active = false;
    }
  }
  return { route, replay };
};
