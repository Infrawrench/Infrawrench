const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

// Drive the product controls. Only the disposable Vite renderer installs
// this client. Never send a Run, Save or secret action to the normal host.
module.exports = async function workflowReplay(
  page,
  name,
  capture,
  loadLocalEditor,
  selectEvidence,
) {
  const evaluate = (code) => page.executeJavaScript(code);
  const { run, press, field, wait } = require("./ui-replay.cjs")(evaluate, "workflow");
  const cloud = name === "workflow-cloud";
  const ready = async () => {
    await wait("Workflow client", (text) => text.includes("+ New"));
    if (
      !(await run(
        (cloud, name) =>
          window.__workflowFixture?.cloud === cloud &&
          sessionStorage.getItem("fixture-workflow") === name,
        cloud,
        name,
      ))
    ) {
      throw Error("Use the disposable .parity-local or .parity-cloud workflow renderer");
    }
    await loadLocalEditor(page);
  };
  async function frame(suffix, expected, missing) {
    const key = "workflow-" + suffix;
    if (expected)
      await wait(key, (text) => text.includes(expected) && (!missing || !text.includes(missing)));
    await delay(280);
    const info = await capture(page, key);
    assert.ok(!/(?:first|second|replacement)-test-value|fixture-signature/.test(info.text), key);
    if (suffix === "deleted") assert.equal(info.route, "#/workflows");
    else if (cloud)
      assert.equal(
        info.route,
        suffix === "cloud-list" ? "#/workflows" : "#/workflows?workflow=cloud-one",
      );
    else assert.match(info.route, /^#\/workflows\?workflow=[0-9a-f-]{36}$/);
  }
  const state = () => run(() => window.__workflowFixture.snapshot()[0]);
  const events = () => run(() => window.__workflowFixture.events);
  const save = async (ids) => {
    const before = (await events()).length;
    await press("Save");
    await wait("Workflow save", async () => (await events()).slice(before).includes("saved"));
    assert.deepEqual((await state()).assignedSecretIds, ids);
  };
  const execute = async (status) => {
    const before = (await events()).length;
    await press("Run");
    await wait("Workflow " + status, async () =>
      (await events()).slice(before).includes("manual-" + status),
    );
  };
  const edit = async (source) => {
    const next = await run(
      (source) => {
        const editor = window.monaco.editor.getEditors().find((el) => el.getDomNode()?.isConnected);
        if (!editor) throw Error("No mounted workflow source editor");
        if (source !== undefined) editor.setValue(source);
        return editor.getValue();
      },
      ...(source === undefined ? [] : [source]),
    );
    await delay(190);
    return next;
  };
  const olderLogs = async () => {
    await run(() => {
      const button = [...document.querySelectorAll("tbody button")].find(
        (el) => el.innerText.trim() === "Logs",
      );
      if (!button) throw Error("Missing earlier run");
      button.click();
    });
    await wait("Run logs", (text) => text.includes("Hide logs"));
  };
  // The draggable wrapper has role=button too. Only the nested button
  // selects the workflow and updates the tab's route.
  const select = (label) =>
    run((label) => {
      const row = [...document.querySelectorAll("button")].find(
        (el) => el.getClientRects().length && el.firstElementChild?.innerText === label,
      );
      if (!row) throw Error("No workflow button for " + label);
      row.click();
    }, label);
  const choose = (suffix, name, labels, value) =>
    selectEvidence(
      page,
      "workflow-" + suffix,
      name === "Trigger" ? "label[for] + select" : 'select[aria-label="' + name + '"]',
      labels,
      value,
    );
  const controls = {
    page,
    choose,
    run,
    press,
    field,
    wait,
    state,
    save,
    frame,
    execute,
    edit,
    olderLogs,
    ready,
    select,
  };
  await ready();
  if (cloud) return cloudWorkflow(controls);
  return require("./workflow-local-replay.cjs")(controls);
};

async function cloudWorkflow({
  run,
  choose,
  press,
  field,
  wait,
  state,
  save,
  frame,
  execute,
  olderLogs,
  select,
}) {
  await frame("cloud-list", "Select or create a workflow.");
  await select("Cloud workflow");
  await wait("Cloud editor", (text) => text.includes("infra.log") && text.includes("API_TOKEN"));
  await frame("cloud", "Run history");
  await secretForm({ run, press, field, wait, save, frame }, true);
  await press("Deny");
  await wait("Failed refetch", () => run(() => window.__workflowRefreshFailed === true));
  assert.deepEqual(await run(() => window.__approvalDecision), {
    id: "review-17",
    decision: "deny",
  });
  await frame("decision", "Run history", "Publish report");
  await execute("success");
  await frame("cloud-result", "shown above");
  await olderLogs();
  await frame("cloud-logs", "No changes found");
  await choose("cloud-menu", "Trigger", ["Manual", "Cron", "Git", "Budget"], "git");
  await choose("repos", "Repository", ["Select a repo…", "example/site"], "example/site");
  assert.equal(await run(() => document.querySelector('[aria-label="Branch"]').value), "trunk");
  await frame("repo-selected", "Signing secret");
  await field("Branch", "release");
  await field("Signing secret", "first-fixture-signature");
  await save([]);
  assert.deepEqual((await state()).trigger, {
    kind: "git",
    repo: "example/site",
    provider: "github",
    branch: "release",
    installationId: 17,
    events: ["push"],
  });
  await frame("git", "Signing secret");
  await field("Trigger", "budget");
  await frame("budget", "goes over");
  const production = "00000000-0000-4000-8000-000000000002";
  await choose("budgets", "Budget", ["Select a budget…", "Development", "Production"], production);
  await field("Budget threshold percent", "80");
  await choose("budget-measures", "Budget measure", ["spend so far", "forecast spend"], "forecast");
  await save([]);
  assert.deepEqual((await state()).trigger, {
    kind: "budget",
    budgetId: production,
    percent: 80,
    metric: "forecast",
  });
  await frame("forecast", "month-end forecast");
  await field("Workflow name", "Renamed");
  await save([]);
  assert.equal((await state()).name, "Renamed");
}

async function secretForm({ run, press, field, wait, frame, save }, cloud) {
  const prefix = cloud ? "secret-" : "local-";
  await field("DATABASE_TOKEN", "bad..key");
  await field("Initial value", "first-test-value");
  await press("Add and assign");
  await frame(prefix + "invalid", "Secret names must be JavaScript identifiers");
  if (cloud) {
    await field("DATABASE_TOKEN", "REFUSED");
    await press("Add and assign");
    await frame("secret-refused", "Name taken");
    await field("Initial value", "first-test-value");
  }
  await field("DATABASE_TOKEN", "stripe.apiKey");
  await press("Add and assign");
  await wait("Secret created", () =>
    run(() => window.__workflowFixture.events.includes("created")),
  );
  await frame(prefix + "added", "stripe.apiKey", "Secret names must");
  await save(cloud ? ["existing", "added"] : ["added"]);
  if (!cloud) return;
  await run(() => {
    const label = [...document.querySelectorAll("label")].find((el) =>
      el.innerText.includes("API_TOKEN"),
    );
    label.querySelector("input").click();
  });
  await save(["added"]);
  await rotateSecret({ run, press, field, wait, frame }, true);
  await deleteSecret({ run, press, wait });
  await save([]);
}

async function rotateSecret({ run, press, field, wait, frame }, cloud) {
  await run(() => {
    const buttons = [...document.querySelectorAll("button")].filter(
      (el) => el.innerText.trim() === "Rotate value",
    );
    buttons.at(-1).click();
  });
  const label = "Replacement value for stripe.apiKey";
  await wait("Replacement form", (text) => text.includes(label));
  if (cloud) await frame("secret-rotate", label);
  await field("Replacement value", cloud ? "second-test-value" : "replacement-test-value");
  await press("Save value");
  await wait("Rotated", () => run(() => window.__workflowFixture.events.includes("rotated")));
}

async function deleteSecret({ run, press, wait }) {
  // Chromium paints window.confirm outside capturePage. Exercise both outcomes
  // only for the synthetic secret, without leaving a native dialog onscreen.
  await run(() => {
    window.__fixtureConfirm = window.confirm;
    window.__fixtureDecisions = [];
    window.confirm = (text) => {
      if (text !== 'Delete workflow secret "stripe.apiKey"? It will be unassigned from workflows.')
        return false;
      window.__fixtureDecisions.push(text);
      return window.__fixtureDecisions.length === 2;
    };
  });
  try {
    await press("Delete workflow secret stripe.apiKey");
    const count = () =>
      run(() => window.__workflowFixture.events.filter((e) => e === "deleted").length);
    const canceled = await count();
    assert.equal(canceled, 0);
    await press("Delete workflow secret stripe.apiKey");
    await wait("Secret removed", () =>
      run(() => window.__workflowFixture.events.includes("deleted")),
    );
    const confirmed = await count();
    assert.equal(confirmed, 1);
    const { prompts, cloud } = await run(() => ({
      prompts: window.__fixtureDecisions,
      cloud: window.__workflowFixture.cloud,
    }));
    assert.equal(prompts.length, 2);
    assert.equal(prompts[0], prompts[1]);
    const key = cloud ? "workflow-secret-confirm" : "workflow-local-confirm";
    fs.writeFileSync(
      path.join(process.env.PARITY_OUT, key + ".electron-popup.json"),
      JSON.stringify(
        {
          kind: "confirm",
          prompt: prompts[0],
          outcomes: [
            { confirmed: false, removed: canceled > 0 },
            { confirmed: true, removed: confirmed > 0 },
          ],
        },
        null,
        2,
      ),
    );
  } finally {
    await run(() => {
      window.confirm = window.__fixtureConfirm;
      delete window.__fixtureConfirm;
      delete window.__fixtureDecisions;
    });
  }
}

module.exports.secretForm = secretForm;
module.exports.rotateSecret = rotateSecret;
module.exports.deleteSecret = deleteSecret;
