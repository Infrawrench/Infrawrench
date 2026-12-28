const assert = require("node:assert/strict");
const ui = require("./ui-replay.cjs");

// The hidden Electron window is already at the usage table. Drive the same
// reset, validated form and corrected request used by the native replay.
module.exports = async function hosting(evaluate, capture) {
  assert.equal(await evaluate("window.__comparisonSettings === true"), true);
  const { field, press, run, check } = ui(evaluate, "hosting", capture);
  const settings = require("./organization.json")["/hosting/settings"];
  await run((baseline) => {
    window.__hostingWrites = [];
    window.__organizationReplay = (method, path, body) => {
      if (path !== "/api/org/fixture/hosting/settings") return;
      if (method !== "PUT") throw Error("Unexpected hosting request");
      window.__hostingWrites.push(body);
      return { ...baseline, limits: body };
    };
  }, settings);
  const top = () =>
    run(() => {
      let area = document.getElementById("hosting-neon-min-cu");
      while (area && !["auto", "scroll"].includes(getComputedStyle(area).overflowY))
        area = area.parentElement;
      if (!area) throw Error("Hosting scroll area missing");
      area.scrollTop = 0;
    });
  try {
    const snapStart = () =>
      run(
        () =>
          [...document.querySelectorAll("label")]
            .find((label) => label.innerText.includes("Enable Lambda SnapStart"))
            .querySelector("input").checked,
      );
    await field("hosting-neon-suspend", "120");
    await field("Enable Lambda SnapStart caching");
    assert.equal(await snapStart(), false);
    await capture("hosting-bottom");
    await press("Reset to defaults");
    await top();
    assert.equal(await evaluate('document.getElementById("hosting-neon-suspend").value'), "300");
    assert.equal(await snapStart(), true);
    assert.deepEqual(await evaluate("window.__hostingWrites"), []);
    await capture("hosting-reset");
    await field("hosting-neon-min-cu", "4");
    await press("Save hosting limits");
    await check("invalid", "Neon minimum compute cannot exceed maximum compute");
    assert.deepEqual(await evaluate("window.__hostingWrites"), []);
    await field("hosting-neon-max-cu", "8");
    await field("hosting-neon-suspend", "120");
    await field("hosting-neon-budget", "12.34");
    await field("Enable Lambda SnapStart caching");
    await press("Save hosting limits");
    await top();
    await check("saved", "Hosting limits saved.", "Neon minimum compute");
    assert.deepEqual(await evaluate("window.__hostingWrites"), [
      {
        ...settings.limits,
        neonMinCu: 4,
        neonMaxCu: 8,
        neonSuspendTimeoutSeconds: 120,
        neonMonthlyBudgetCents: 1234,
        awsSnapStartEnabled: false,
      },
    ]);
  } finally {
    await evaluate("delete window.__hostingWrites; delete window.__organizationReplay");
  }
};
