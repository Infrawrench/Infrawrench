const assert = require("node:assert/strict");

// Local synthetic settings only. Test form behavior without starting a deploy
// or following a real repository URL.
module.exports = () => {
  const fixtures = structuredClone(require("./organization.json"));
  const settings = fixtures["/hosting/settings"];
  const defaults = structuredClone(settings.limits);
  Object.assign(settings.limits, {
    neonMinCu: 1,
    neonMonthlyBudgetCents: 1234,
    awsSnapStartEnabled: false,
  });
  const usage = fixtures["/hosting/usage"];
  usage.lines.push({
    ...usage.lines[0],
    component: "traffic",
    label: "Network transfers",
    totalUnits: 12345,
    includedUnits: 2500,
    unitLabel: "requests",
    estimatedCostMicros: 42,
  });
  fixtures["/hosting/projects"].projects.push({
    ...fixtures["/hosting/projects"].projects[0],
    id: "disabled",
    repositoryFullName: "example/offline",
    productionUrl: "file:///unavailable",
  });
  let active = false,
    unavailable = true;
  const writes = [];
  const save = Promise.withResolvers();
  async function route(req) {
    if (!active) return;
    const path = new URL(req.url).pathname.replace(/^\/api\/org\/green/, "");
    if (!path.startsWith("/hosting/")) return;
    if (req.method === "GET" && Object.hasOwn(fixtures, path)) {
      if (path === "/hosting/usage" && unavailable) {
        unavailable = false;
        return Response.json({ message: "Usage unavailable" }, { status: 503 });
      }
      return Response.json(fixtures[path]);
    }
    const body = await req.json();
    writes.push({ method: req.method, path, body });
    if (req.method !== "PUT" || path !== "/hosting/settings")
      return Response.json({ error: "Unexpected update" }, { status: 400 });
    if (writes.length === 1) {
      await save.promise;
      return Response.json({ error: "Hosting update denied" }, { status: 403 });
    }
    if (writes.length === 2) return Response.json({ limits: { awsMemoryMb: 1024 } });
    settings.limits = { ...body, awsTimeoutSeconds: 55 };
    return Response.json(settings);
  }
  async function replay(evaluate, waitFor) {
    const { press, field, check, run, wait } = require("./ui-replay.cjs")(evaluate, "hosting");
    const value = (id) => run((id) => document.getElementById("hosting-" + id)?.value, id);
    const enter = (id) =>
      run(
        (id) =>
          document
            .getElementById("hosting-" + id)
            .dispatchEvent(
              new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
            ),
        id,
      );
    const live = (role, text) =>
      wait(text, () =>
        run(
          (role, text) =>
            [...document.querySelectorAll('[role="' + role + '"]')].some(
              (el) => el.innerText.trim() === text,
            ),
          role,
          text,
        ),
      );
    active = true;
    try {
      await evaluate(
        '[...document.querySelectorAll("button")].findLast(el=>el.innerText.trim()==="Settings").click()',
      );
      await waitFor('document.body.innerText.includes("Break-glass Access")', "Settings");
      await press("Hosting");
      await live("alert", "Usage unavailable");
      assert.equal(await value("neonMinCu"), undefined);
      await press("Retry");
      await check("loaded", "Managed hosting usage (2026-12)", "Usage unavailable");
      await check("estimate", "Estimated: $1.25");
      await check("micro", "<$0.01");
      await check("units", "12,345 requests");
      assert.equal(
        await run(
          () =>
            document.querySelectorAll('[role=table][aria-label="Managed hosting usage"] [role=row]')
              .length,
        ),
        3,
      );
      assert.deepEqual(
        await run(() =>
          [...document.querySelectorAll("button")]
            .filter((button) => button.innerText === "Open site")
            .map((button) => button.disabled),
        ),
        [false, true],
      );
      assert.equal(await value("neonMinCu"), "1");
      assert.equal(await value("neonMonthlyBudgetCents"), "12.34");
      assert.equal(
        await run(() => document.getElementById("hosting-awsSnapStartEnabled").checked),
        false,
      );
      assert.equal(await run(() => document.querySelectorAll('select[id^="hosting-"]').length), 5);
      await field("Min compute (CU)", "4");
      await press("Save hosting limits");
      await live("alert", "Neon minimum compute cannot exceed maximum compute");
      await press("Reset to defaults");
      assert.equal(await value("neonMinCu"), "0.25");
      assert.equal(await value("neonMonthlyBudgetCents"), "");
      await field("Auto-suspend idle (seconds)", "59");
      await enter("neonSuspendTimeoutSeconds");
      await check("invalid-idle", "Neon suspend timeout must be -1");
      await field("Auto-suspend idle (seconds)", "120");
      await field("Monthly AWS cap (USD, optional)", "0.25");
      await press("Save hosting limits");
      await live("alert", "AWS monthly budget must be between $1 and $1,000,000");
      assert.equal(writes.length, 0);
      await field("Monthly AWS cap (USD, optional)", "8.02");
      await field("Default AWS region", "eu-central-1");
      await field("Default preview protection", "repo_members");
      await field("Enable Lambda SnapStart caching");
      await enter("awsMonthlyBudgetCents");
      await check("saving", "Saving...");
      assert.ok(
        await run(
          () =>
            [...document.querySelectorAll("button")].find(
              (button) => button.innerText === "Reset to defaults",
            ).disabled,
        ),
      );
      await enter("awsMonthlyBudgetCents");
      assert.equal(writes.length, 1);
      save.resolve();
      await live("alert", "Hosting update denied");
      assert.equal(await value("awsMonthlyBudgetCents"), "8.02");
      await press("Save hosting limits");
      await live("alert", "Incomplete hosting settings.");
      assert.equal(await value("awsRegion"), "eu-central-1");
      await press("Save hosting limits");
      await live("status", "Hosting limits saved.");
      assert.equal(await value("awsTimeoutSeconds"), "55");
      const update = {
        method: "PUT",
        path: "/hosting/settings",
        body: {
          ...defaults,
          neonSuspendTimeoutSeconds: 120,
          awsMonthlyBudgetCents: 802,
          awsRegion: "eu-central-1",
          defaultPreviewProtection: "repo_members",
          awsSnapStartEnabled: false,
        },
      };
      assert.deepEqual(writes, [update, update, update]);
      await press("Home");
      console.log(
        "Browser Hosting retries, usage, limits, reset, keyboard submit and saved values passed",
      );
    } finally {
      save.resolve();
      active = false;
    }
  }
  return { route, replay };
};
