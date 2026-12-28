const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const { secretForm, rotateSecret, deleteSecret } = require("./workflow-replay.cjs");

// Local execution is a scripted DebugSession in the disposable renderer.
// The source text is an input to the editor, never an executable program.
module.exports = async function localWorkflow(controls) {
  const {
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
  } = controls;
  const openEditor = async () => {
    await press("+ New");
    await wait(
      "Starter editor",
      (text) => text.includes("Run history") && text.includes("infra.log"),
    );
    await wait("Monaco lines", () =>
      run(() => !!document.querySelector(".monaco-editor .view-line")),
    );
  };
  await openEditor();
  const starter = await edit();
  assert.ok(starter.includes('infra.log("hello from your workflow")'));
  await frame("editor", "Run history");
  await field("Search workflows", "no-such-workflow");
  await frame("search-empty", "No workflows match your search.");
  await field("Search workflows", " Untitled ");
  await frame("search-match", "Untitled workflow", "No workflows match your search.");
  await field("Search workflows", "");
  await choose("trigger-menu", "Trigger", ["Manual", "Cron"], "cron");
  await frame("cron", "Next:");
  await choose(
    "presets",
    "Schedule preset",
    [
      "Every minute",
      "Every 5 minutes",
      "Every 15 minutes",
      "Every 30 minutes",
      "Hourly",
      "Every 6 hours",
      "Daily at midnight",
      "Daily at 9am",
      "Weekly (Mon 9am)",
      "Monthly (1st)",
      "Custom…",
    ],
    "*/5 * * * *",
  );
  assert.equal(
    await run(() => document.querySelector('[aria-label="Cron expression"]').value),
    "*/5 * * * *",
  );
  await field("Cron expression", "0 9 * * 1-5");
  const timezone = "Timezone (IANA name, defaults to UTC)";
  await field(timezone, "Unknown/Zone");
  await frame("invalid-zone", "Unknown timezone");
  await field(timezone, "Europe/London");
  await frame("preview", "Europe/London");
  await edit(starter.trimEnd() + "\nawait infra.output({ trigger: infra.event.kind });");
  await press("+ Add metric");
  await frame("metrics", "Metrics");
  await save([]);
  assert.equal((await state()).metricDefs[0].key, "metric1");
  await frame("saved", "Europe/London");
  await run(() => window.__workflowFixture.scheduled());
  // Same-row selection is the panel's normal history reload after an
  // out-of-band scheduled result arrives.
  await controls.select("Untitled workflow");
  await frame("scheduled", "Schedule");
  await field("Trigger", "manual");
  await save([]);
  await execute("success");
  await frame("result", "shown above");
  await edit("throw Error('fixture failure')");
  await execute("failure");
  await frame("error", "Error: fixture failure");
  await olderLogs();
  await frame("older-logs", "Hide logs");
  await press("Run history", true);
  await frame("history-collapsed", "Run history", "Hide logs");
  await edit("infra.log('working'); while (true) {}");
  await press("Run");
  await frame("running", "Stop");
  await press("Stop");
  await frame("canceled", "canceled");
  await openEditor();
  await frame("new", "Run history");
  await edit("const a = 3;\nconst b = 4;\n\ninfra.log(a);\nawait infra.output(a+b);");
  await breakpoint(page, run, wait, true);
  await frame("breakpoint", "Run history");
  await press("Run");
  await frame("paused", "Paused : 4");
  await press("Step");
  await frame("step", "Paused : 5");
  await press("Resume");
  await frame("resumed", "success");
  await breakpoint(page, run, wait, false);
  await edit(
    "const n=await infra.prompt({kind:'number',message:'How many replicas?'}); await infra.output(n+1);",
  );
  await press("Run");
  await frame("question", "Workflow input");
  await run(() => {
    const input = document.querySelector("[role=dialog] input,dialog input");
    if (!input) throw Error("No number prompt");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "6");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Submit");
  await frame("answered", "success", "Workflow input");
  const remaining = await run(() => window.__workflowFixture.snapshot().slice(1));
  if (remaining.length !== 1) throw Error("Expected two local workflows");
  await press("Delete");
  await wait("Workflow removed", () =>
    run(() => window.__workflowFixture.events.includes("removed")),
  );
  assert.deepEqual(await run(() => window.__workflowFixture.snapshot()), remaining);
  await frame("deleted", "Select or create a workflow.", "Run history");

  // Native's local-secret sequence starts from a separate empty profile.
  // Reload the in-memory transport and discard the previous disposable tab.
  await run(() => {
    localStorage.removeItem("infrawrench-workspace-tabs");
    history.replaceState(null, "", "#/workflows");
  });
  const loaded = new Promise((resolve) => page.once("did-finish-load", resolve));
  page.reload();
  await loaded;
  await ready();
  await openEditor();
  await execute("success");
  await frame("starter", "shown above");
  await secretForm(controls, false);
  await edit(
    "infra.log(infra.secrets.stripe.apiKey); await infra.output(infra.secrets.stripe.apiKey.length);",
  );
  await execute("success");
  await frame("local-result", "[REDACTED]");
  await rotateSecret(controls, false);
  await execute("success");
  await deleteSecret(controls);
};

async function breakpoint(page, run, wait, on) {
  const point = await run(() => {
    const editor = window.monaco.editor.getEditors().find((el) => el.getDomNode()?.isConnected);
    editor.revealLineInCenter(4);
    const rect = editor.getDomNode().getBoundingClientRect();
    const layout = editor.getLayoutInfo();
    const line = editor.getScrolledVisiblePosition({ lineNumber: 4, column: 1 });
    return {
      x: Math.round(rect.left + layout.glyphMarginLeft + layout.glyphMarginWidth / 2),
      y: Math.round(rect.top + line.top + line.height / 2),
    };
  });
  for (const type of ["mouseMove", "mouseDown", "mouseUp"]) {
    page.sendInputEvent({ type, ...point, button: "left", clickCount: 1 });
    await delay(40);
  }
  await wait("Monaco breakpoint", () =>
    run((expected) => !!document.querySelector(".iw-wf-breakpoint-glyph") === expected, on),
  );
}
