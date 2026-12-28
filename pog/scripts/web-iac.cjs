const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");

module.exports = () => {
  const data = structuredClone(require("./tools.json"));
  const { states } = data["/iac/states"];
  const [first, second] = states,
    account = second.accountId;
  const report = data["/iac/reconciliation"],
    plan = data["POST /iac/import-plan"];
  let active = false,
    stale = false,
    mismatch = true,
    deny = true,
    invalid = true,
    planMode = "normal";
  let releaseUpload;
  const uploads = [],
    plans = [],
    reads = [],
    deletes = [];
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/org/green/")) return;
    const path = url.pathname.slice("/api/org/green".length);
    const fail = (error) => Response.json({ error }, { status: 409 });
    if (path === "/accounts")
      return Response.json([{ id: account, pluginId: "aws", displayName: "Production" }]);
    if (path === "/iac/states" && req.method === "GET") return Response.json({ states });
    if (path === "/iac/states" && req.method === "POST") {
      const input = await req.json();
      uploads.push(input);
      if (invalid) {
        invalid = false;
        return fail("Unsupported state version");
      }
      if (uploads.length === 2)
        await new Promise((resolve) => {
          releaseUpload = resolve;
        });
      const state = {
        ...first,
        id: "50000000-0000-4000-8000-000000000059",
        label: input.label,
        accountId: input.accountId,
      };
      states.unshift(state);
      return Response.json({ state }, { status: 201 });
    }
    if (path.startsWith("/iac/states/") && req.method === "DELETE") {
      const id = path.split("/").at(-1);
      deletes.push(id);
      if (deny) {
        deny = false;
        return fail("State locked");
      }
      const index = states.findIndex((s) => s.id === id);
      if (index === -1) return fail("Unknown state");
      states.splice(index, 1);
      return Response.json({ ok: true });
    }
    if (path === "/iac/reconciliation") {
      const state = states.find((s) => s.id === url.searchParams.get("stateId"));
      if (!state) return fail("Unknown state");
      reads.push(state.id);
      if (mismatch) {
        mismatch = false;
        return Response.json({ ...report, state: second });
      }
      if (state === second) {
        if (stale) await delay(600);
        return Response.json({ ...report, state, resources: [], underivable: [], stateOnly: [] });
      }
      return Response.json({ ...report, state });
    }
    if (path === "/iac/import-plan" && req.method === "POST") {
      plans.push(await req.json());
      if (planMode === "error") return fail("Import plan unavailable");
      if (planMode === "empty") return Response.json({ ...plan, hcl: "", exported: [] });
      return Response.json(plan);
    }
  }
  async function replay(evaluate, wait) {
    const { button, click, ready } = require("./web-cards.cjs")(evaluate, wait);
    const { check, press, field, run } = require("./ui-replay.cjs")(evaluate, "iac");
    active = true;
    if (!(await evaluate(`!!${button("IaC")}`))) await click("Infrastructure");
    await click("IaC");
    await check("identity", "another state", "Payments network");
    await press("Retry");
    await check("reload", "Coverage gaps");
    await require("./iac-replay.cjs")(evaluate);
    assert.deepEqual(plans, [{ resourceIds: ["standby", "testing"] }]);
    assert.equal(uploads.length, 0);
    const lineage = "fixture-draft-only-c86fd378";
    const source = JSON.stringify({ version: 4, resources: [], lineage });
    await run((source) => {
      const choose = HTMLInputElement.prototype.click;
      const copy = document.execCommand,
        download = HTMLAnchorElement.prototype.click;
      const files = [new Uint8Array(8388609), new Uint8Array([255]), source, '{"version":1}'];
      window.restoreIac = () => {
        HTMLInputElement.prototype.click = choose;
        HTMLAnchorElement.prototype.click = download;
        document.execCommand = copy;
        delete window.finishIacFile;
        delete window.blockIacCopy;
      };
      HTMLInputElement.prototype.click = function () {
        if (this.type !== "file") return choose.call(this);
        const list = new DataTransfer();
        list.items.add(new File([files.shift()], "production.live.tfstate"));
        this.files = list.files;
        const finish = () => this.dispatchEvent(new Event("change"));
        if (files.length) finish();
        else window.finishIacFile = finish;
      };
      HTMLAnchorElement.prototype.click = function () {
        window.planFilename = this.download;
      };
      document.execCommand = (cmd) => {
        if (cmd !== "copy" || window.blockIacCopy) return false;
        window.planText = document.activeElement.value;
        return true;
      };
    }, source);
    try {
      const disabled = () => evaluate(button("Upload") + ".disabled");
      const paste = "Paste a .tfstate or the output of `terraform show -json`";
      assert.equal(await disabled(), true);
      await press("State document");
      await check("limit", "8 MiB");
      await press("State document");
      await check("invalid", "Could not read");
      await press("State document");
      await ready("iac-label", "production.live");
      await ready("iac-document", source);
      await field("Scope", account);
      await press("State document");
      assert.equal(await disabled(), true);
      await press("Cancel");
      await check("cancel", "Upload state", "State document");
      assert.equal(
        await run(
          (marker) =>
            [location.href, history.state, localStorage, sessionStorage].some((value) =>
              JSON.stringify(value)?.includes(marker),
            ),
          lineage,
        ),
        false,
      );
      await press("Upload state");
      await run(() => window.finishIacFile());
      await check("draft", "No file chosen");
      await ready("iac-label", "production.live");
      await ready("iac-document", source);
      await ready("iac-scope", account);
      assert.equal(uploads.length, 0);
      await field(paste, "");
      assert.equal(await disabled(), true);
      await field(paste, source);
      await field("Label", "   ");
      assert.equal(await disabled(), true);
      await field("Label", "production.live");
      await press("Upload");
      await check("denied", "Unsupported state version");
      assert.deepEqual(uploads[0], {
        label: "production.live",
        accountId: account,
        document: source,
      });
      await field("Label", "  Replacement  ");
      await field("Scope", "");
      const enter = () =>
        run(() =>
          document
            .getElementById("iac-label")
            .dispatchEvent(
              new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
            ),
        );
      await enter();
      await check("pending", "Parsing…");
      assert.equal(
        await run(() =>
          ["iac-label", "iac-scope", "iac-file", "iac-document", "iac-state"].every(
            (id) => document.getElementById(id).disabled,
          ),
        ),
        true,
      );
      assert.equal(await evaluate(button("Cancel") + ".disabled"), true);
      await enter();
      await delay(100);
      assert.equal(uploads.length, 2);
      releaseUpload();
      await check("upload", "Coverage gaps", "Unsupported state version");
      assert.deepEqual(uploads[1], { label: "Replacement", accountId: null, document: source });
      await press("Upload state");
      await ready("iac-label", "");
      await ready("iac-document", "");
      await ready("iac-scope", "");
      assert.equal(await disabled(), true);
      await press("Cancel");
      const fresh = states[0].id;
      await ready("iac-state", fresh);
      assert.equal(reads.at(-1), fresh);
      await press("Delete this state");
      await check("locked", "State locked");
      await press("Delete this state");
      await ready("iac-state", first.id);
      await check("deleted", "Coverage gaps", "State locked");
      assert.deepEqual(deletes, [fresh, fresh]);
      const unmanaged = () =>
        run(() =>
          [...document.querySelectorAll("button")]
            .find((el) => el.innerText.includes("absent from state"))
            .click(),
        );
      const statusColumn = () =>
        run(() => {
          const cell = [...document.querySelectorAll("[role=columnheader]")].find(
            (el) => el.textContent === "STATUS",
          ).parentElement;
          const { left, width } = cell.getBoundingClientRect();
          return { left, width };
        });
      const initial = await statusColumn();
      await press("2 fields differ");
      await check("expand", "Legacy");
      const expanded = await statusColumn();
      assert.ok(expanded.width > initial.width, "Expanded drift needs room for both values");
      await unmanaged();
      await check("filter", "Testing", "Legacy");
      assert.ok(
        (await statusColumn()).left < initial.left,
        "Visible columns should resize when wide rows are filtered out",
      );
      await unmanaged();
      await check("restore", "Legacy");
      assert.deepEqual(await statusColumn(), expanded);
      await press("2 fields differ");
      await field("Select Testing", "");
      await check("one", "Generate import blocks (1)");
      for (const [mode, expected] of [
        ["error", "Import plan unavailable"],
        ["empty", "Nothing to adopt"],
      ]) {
        planMode = mode;
        await press("Generate import blocks (1)");
        await check(mode, expected);
        assert.deepEqual(plans.at(-1), { resourceIds: ["testing"] });
        for (const label of ["Copy HCL", "Download imports.tf"])
          assert.equal(await evaluate(button(label) + ".disabled"), true);
        await press("Close");
      }
      planMode = "normal";
      await field("State", second.id);
      await check("different", "Nothing in this category", "Generate import blocks");
      await field("State", first.id);
      await check("first", "Payments network");
      stale = true;
      await field("State", second.id);
      await field("State", first.id);
      await delay(750);
      await check("latest", "Payments network", "Nothing in this category");
      await press("Select all 2 unmanaged");
      await press("Generate import blocks (2)");
      await check("export", "No import ID available");
      await run(() => (window.blockIacCopy = true));
      await press("Copy HCL");
      await check("clipboard-blocked", "Couldn’t copy");
      await run(() => (window.blockIacCopy = false));
      await press("Copy HCL");
      await check("copy", "Copied", "Couldn’t copy");
      assert.equal(await evaluate("window.planText"), plan.hcl);
      await press("Download imports.tf");
      assert.equal(await evaluate("window.planFilename"), "imports.tf");
      await check("copied-reset", "Copy HCL", "Copied");
      await press("Close");
      stale = false;
      await press("Delete this state");
      await ready("iac-state", second.id);
      await check("last", "Nothing in this category", "Payments network");
      await press("Delete this state");
      await check("no-states", "No state uploaded yet.", "Delete this state");
      assert.equal(await evaluate("!!document.getElementById('iac-state')"), false);
      assert.deepEqual(deletes, [fresh, fresh, first.id, second.id]);
      await press("Upload state");
      await field("Label", "First state");
      await field(paste, source);
      await press("Upload");
      await check("first-upload", "Payments network", "No state uploaded yet.");
      assert.deepEqual(uploads.at(-1), { label: "First state", accountId: null, document: source });
      await press("Payments network");
      await wait(
        'location.href.includes("/resource/")&&location.href.includes("type=vpc")',
        "Resource navigation",
      );
    } finally {
      releaseUpload?.();
      await evaluate("window.restoreIac()");
      active = false;
    }
    console.log(
      "Browser Terraform drafts, file bounds, delayed reads, empty states, state selection, drift and import plans passed",
    );
  }
  return { route, replay };
};
