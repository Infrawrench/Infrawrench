const assert = require("node:assert/strict");

// Only the isolated web fixture calls these handlers. Keep all of
// the writes in memory and release a delayed request before leaving a suite.
module.exports = () => {
  const fixtures = structuredClone(require("./organization.json"));
  const tags = fixtures["/tag-keys"];
  const git = fixtures["/git"];
  const writes = [];
  const exportsRequested = [];
  const accounts = [
    { pluginId: "provider", products: ["infrastructure"] },
    { pluginId: "provider", products: null },
  ];
  const plugins = [
    { id: "provider", preflight: { capabilities: [{ id: "costs" }, { id: "credits" }] } },
  ];
  const env = tags.keys.find((row) => row.key === "env");
  tags.keys.push({ ...env, key: "project/one" }, { ...env, key: "project/two" });
  let active = false;
  let failure;
  let release;
  function rejectNext(operation, error, hold = false) {
    failure = { operation, error, hold };
  }
  const resume = () => {
    release?.();
    release = undefined;
  };

  async function route(req) {
    if (!active) return;
    const path = new URL(req.url).pathname.replace(/^\/api\/org\/green/, "");
    const operation = req.method + " " + path;
    if (operation === "GET /config/export") {
      exportsRequested.push(new URL(req.url).searchParams.get("sections"));
    }
    const body = req.method === "GET" ? null : await req.json();
    if (body) writes.push({ operation, body });
    if (operation === failure?.operation) {
      const { error, hold } = failure;
      failure = undefined;
      if (hold)
        await new Promise((resolve) => {
          release = resolve;
        });
      return Response.json({ error }, { status: 409 });
    }
    if (req.method === "GET") {
      if (path === "/config/export") return Response.json({ version: 1, budgets: [] });
      if (path === "/accounts") return Response.json(accounts);
      if (path === "/accounts/plugins") return Response.json(plugins);
      if (path in fixtures) return Response.json(fixtures[path]);
      return;
    }
    switch (operation) {
      case "PUT /products":
        return Response.json(body);
      case "PUT /git/namespace":
        git.namespace = {
          defaultVisibility: "private",
          ...git.namespace,
          ...body,
          url: "https://example.invalid/" + body.slug,
        };
        return Response.json(git.namespace);
      case "PUT /git/settings":
        Object.assign(git.namespace, body);
        return Response.json(git.namespace);
      case "PUT /tag-keys/settings":
        tags.settings = body;
        return Response.json(body);
      case "POST /config/plan":
      case "POST /config/apply": {
        const create = body.document.budgets?.length ? 1 : 0;
        return Response.json({
          mode: body.mode,
          applied: path.endsWith("/apply"),
          changes: create
            ? [{ section: "budgets", action: "create", name: "Monthly", key: "monthly" }]
            : [],
          counts: { create, update: 0, delete: 0, unchanged: 0 },
          unresolved: [],
        });
      }
      default:
        return Response.json({ error: "Unexpected settings operation" }, { status: 400 });
    }
  }

  async function replay(evaluate, waitFor) {
    const { run, press, field, check, wait, delay } = require("./ui-replay.cjs")(
      evaluate,
      "policies",
    );
    const state = (id) =>
      run((id) => {
        const el = document.getElementById(id);
        return el
          ? {
              disabled: el.disabled,
              value: el.value,
              checked: el.checked ?? el.getAttribute("aria-checked"),
            }
          : null;
      }, id);
    const disabled = (label) =>
      run(
        (label) =>
          [...document.querySelectorAll("button")].find(
            (b) => b.innerText.trim() === label || b.getAttribute("aria-label") === label,
          )?.disabled,
        label,
      );
    const latest = (operation, body) => assert.deepEqual(writes.at(-1), { operation, body });
    const held = () => wait("Expected pending settings request", () => !!release);
    active = true;
    try {
      await evaluate(
        '[...document.querySelectorAll("button")].findLast(el=>el.innerText.trim()==="Settings").click()',
      );
      await waitFor('document.body.innerText.includes("Break-glass Access")', "Settings");
      await press("Apps");
      await check("connections", "1 connection lacks permissions for this app.");
      assert.equal((await state("app-toggle-costs")).checked, "true");
      rejectNext("PUT /products", "Apps are read only", true);
      await press("app-toggle-costs");
      await held();
      assert.equal((await state("app-toggle-security")).disabled, true);
      resume();
      await check("apps-error", "Apps are read only");
      assert.equal((await state("app-toggle-costs")).checked, "true");
      latest("PUT /products", { disabled: ["costs"] });
      await press("app-toggle-costs");
      await check("apps-off", "Spend, budgets", "connection lacks permissions");
      assert.equal((await state("app-toggle-costs")).checked, "false");
      await press("app-toggle-costs");
      await check("apps-on", "1 connection lacks permissions", "Apps are read only");
      latest("PUT /products", { disabled: [] });

      rejectNext("GET /git/repositories", "Cannot load the repository list");
      await press("Git");
      await check("git-repositories", "Cannot load the repository list");
      await press("Apps");
      await check("apps-return", "1 connection lacks permissions");
      await press("Git");
      await check("git", "Namespace");
      await field("git-namespace", "settings");
      await check("git-protected", "That name is reserved");
      assert.equal((await state("git-save-name")).disabled, true);
      await field("git-namespace", "short");
      await check("git-short", "need Pro");
      assert.equal((await state("git-save-name")).disabled, true);
      assert.equal(writes.length, 3);
      await field("git-namespace", "example-team");
      rejectNext("PUT /git/namespace", "Name is already in use", true);
      await press("git-save-name");
      await held();
      assert.equal((await state("git-namespace")).disabled, true);
      resume();
      await check("git-denied", "Name is already in use");
      latest("PUT /git/namespace", { slug: "example-team" });
      assert.equal((await state("git-namespace")).value, "example-team");
      await press("git-save-name");
      await check("claimed", "New repositories", "Name is already in use");
      assert.equal((await state("git-default-visibility")).value, "private");
      await field("git-namespace", "draft-rename");
      rejectNext("PUT /git/settings", "Cannot change visibility", true);
      await field("git-default-visibility", "public");
      await held();
      assert.equal((await state("git-default-visibility")).disabled, true);
      resume();
      await check("git-visibility-denied", "Cannot change visibility");
      assert.equal((await state("git-default-visibility")).value, "private");
      await field("git-default-visibility", "public");
      await check("git-public", "New repositories", "Cannot change visibility");
      latest("PUT /git/settings", { defaultVisibility: "public" });
      assert.equal((await state("git-default-visibility")).value, "public");
      assert.equal((await state("git-namespace")).value, "draft-rename");

      await press("Config as Code");
      await check("config", "Download infrawrench.json");
      const sections = await run(() =>
        Array.from(
          document.querySelectorAll('input[id^="config-section-"]:checked'),
          (el) => el.id,
        ),
      );
      assert.equal(sections.length, 11);
      await run((ids) => ids.forEach((id) => document.getElementById(id).click()), sections);
      await wait("disabled empty export", async () => await disabled("Copy JSON"));
      assert.equal(await disabled("Download infrawrench.json"), true);
      await field("config-section-budgets");
      assert.equal(await disabled("Copy JSON"), false);
      assert.equal(await disabled("Preview changes"), true);
      // Capture the synthetic export inside the page, never the system clipboard.
      await run(() => {
        const original = document.execCommand;
        document.execCommand = (command) => {
          if (command !== "copy") return false;
          window.configCopyText = document.activeElement.value;
          return true;
        };
        window.restoreConfigCopy = () => {
          document.execCommand = original;
          delete window.configCopyText;
          delete window.restoreConfigCopy;
        };
      });
      try {
        rejectNext("GET /config/export", "Export unavailable", true);
        await press("Copy JSON");
        await held();
        assert.equal(await disabled("Copy JSON"), true);
        assert.equal(await disabled("Working…"), true);
        assert.equal(await disabled("Choose file…"), false);
        resume();
        await check("export-denied", "Export unavailable");
        assert.equal(await run(() => window.configCopyText), undefined);
        await press("Copy JSON");
        await check("copied", "Copied", "Export unavailable");
        assert.deepEqual(exportsRequested, ["budgets", "budgets"]);
        const copied = await run(() => window.configCopyText);
        assert.equal(copied.endsWith("\n"), true);
        assert.deepEqual(JSON.parse(copied), { version: 1, budgets: [] });
        await check("copy-reset", "Copy JSON", "Copied");
      } finally {
        await run(() => window.restoreConfigCopy());
      }
      const doc = { version: 1, budgets: [{ name: "Monthly" }] };
      const documentText = JSON.stringify(doc);
      const before = writes.length;
      await field("config-import-input", "[]");
      await press("Preview changes");
      await check("invalid-document", "Expected a config document object at the top level.");
      assert.equal(writes.length, before);
      await field("config-import-input", JSON.stringify({ version: 1 }));
      await press("Preview changes");
      await check("no-change", "Already up to date");
      assert.equal(await disabled("Already up to date"), true);
      await field("config-import-input", documentText);
      rejectNext("POST /config/plan", "Preview was denied");
      await press("Preview changes");
      await check("plan-error", "Preview was denied", "Already up to date");
      await press("Preview changes");
      await check("merge", "Apply 1 change", "Preview was denied");
      latest("POST /config/plan", { document: doc, mode: "merge" });
      await field("config-import-input", "{}");
      await field("config-import-input", documentText);
      await check("stale-plan", "Preview changes", "Apply 1 change");
      await press("Preview changes");
      await check("second-preview", "Apply 1 change");
      await field("config-prune");
      await check("prune", "Preview changes", "Apply 1 change");
      assert.equal(
        writes.some((entry) => entry.operation === "POST /config/apply"),
        false,
      );
      await press("Preview changes");
      await check("replacement", "Apply 1 change");
      latest("POST /config/plan", { document: doc, mode: "replace" });
      rejectNext("POST /config/apply", "Apply failed", true);
      await press("Apply 1 change");
      await held();
      assert.equal(await disabled("Apply 1 change"), true);
      resume();
      await check("apply-failed", "Apply failed");
      latest("POST /config/apply", { document: doc, mode: "replace" });
      assert.equal(await disabled("Apply 1 change"), false);
      await press("Apply 1 change");
      await check("applied", "Applied.", "Apply 1 change");
      latest("POST /config/apply", { document: doc, mode: "replace" });

      rejectNext("GET /tag-keys", "Tag keys unavailable");
      await press("Tag Keys");
      await check("tag-load-error", "Tag keys unavailable");
      await press("Retry");
      await check("tag-load", "Suggested from your data");
      assert.equal(await disabled("Save tag keys"), true);
      assert.equal(await disabled("Move owner up"), true);
      assert.equal(await disabled("Move owner down"), true);
      await field("hide-pattern", "*");
      await check("lone-wildcard", "A lone * would hide every tag key.");
      assert.equal(await disabled("Hide"), true);
      await field("hide-pattern", "aws:*");
      await press("Hide");
      assert.equal((await state("hide-pattern")).value, "");
      assert.equal(await disabled("Save tag keys"), true);
      await press("Hide project/* (2 keys)");
      await check("suggestion", "Hidden by project/*", "Suggested from your data");
      await press("Discard changes");
      await check("discard", "Suggested from your data", "Hidden by project/*");
      await field("tag-search", "ENV");
      await field("tag-filter", "visible");
      await press("Pin");
      await check("pinned", "Discard changes");
      assert.equal(await disabled("Move env up"), false);
      await press("Move env up");
      assert.equal(await disabled("Move env up"), true);
      await field("hide-pattern", "owner");
      await press("Hide");
      await field("tag-filter", "hidden");
      await check("filtered", "Discard changes", "Unhide");
      await field("tag-search", "owner");
      await check("hidden", "Unhide");
      rejectNext("PUT /tag-keys/settings", "Tag key change rejected", true);
      await press("Save tag keys");
      await held();
      assert.equal(await disabled("Discard changes"), true);
      assert.equal((await state("hide-pattern")).disabled, true);
      resume();
      await check("failed-save", "Tag key change rejected");
      const draft = { preferred: ["env"], hidden: ["aws:*", "owner"] };
      latest("PUT /tag-keys/settings", draft);
      assert.equal(await disabled("Save tag keys"), false);
      await press("Save tag keys");
      await check("saved", "Saved", "Tag key change rejected");
      assert.equal((await state("tag-search")).value, "owner");
      assert.equal((await state("tag-filter")).value, "hidden");
      assert.equal(await disabled("Saved"), true);
      latest("PUT /tag-keys/settings", draft);

      await press("Unhide");
      rejectNext("PUT /tag-keys/settings", "Stale tag keys failure", true);
      await press("Save tag keys");
      await held();
      await press("Config as Code");
      await check("leave", "Download infrawrench.json");
      await press("Tag Keys");
      await check("return", "Suggested from your data");
      resume();
      await delay(240);
      await check("stale-save", "Hidden by aws:*", "Stale tag keys failure");
      assert.equal(await disabled("Save tag keys"), true);
      assert.equal((await state("tag-search")).value, "");
      assert.deepEqual(tags.settings, draft);

      // The separate forge replay starts from its own unclaimed namespace.
      // Refresh the shared sidebar destination before handing control back.
      git.namespace = null;
      await run(() =>
        [...document.querySelectorAll("button")]
          .findLast((button) => button.innerText.trim() === "Git")
          .click(),
      );
      await check("unclaimed", "Namespace", "New repositories");
      assert.equal((await state("git-namespace")).value, "");
      console.log("Browser app permissions, Git, configuration preview and tag key drafts passed");
    } finally {
      resume();
      active = false;
    }
  }
  return { route, replay };
};
