const assert = require("node:assert/strict");

// This settings suite runs through the isolated session protocol only. All
// endpoints, account ids, keys, usage and billing numbers are synthetic.
module.exports = () => {
  let active = false;
  const sourceKinds = structuredClone(
    require("./organization.json")["/ai-attribution/source-kinds"].sourceKinds,
  );
  sourceKinds.push({
    kind: "plugin",
    pluginId: "fixture",
    pluginName: "Fixture",
    sourceKindId: "logs",
    label: "Request logs",
    description: "Synthetic request inventory",
    locationLabel: "Log bucket",
    queriesBillable: true,
    accounts: [
      { id: "one/slow", name: "First" },
      { id: "two", name: "Second" },
      { id: "third", name: "Restricted" },
      { id: "empty", name: "No logs" },
    ],
    maxHistoryDays: 14,
    acceptsPrefix: true,
  });
  const plugin = sourceKinds.at(-1);
  sourceKinds.push({
    ...plugin,
    sourceKindId: "not-connected",
    label: "Unconnected logs",
    accounts: [],
  });
  sourceKinds.push({
    ...plugin,
    sourceKindId: "single",
    label: "Only one account",
    accounts: [plugin.accounts[1]],
  });
  const sources = [];
  const dimensions = [];
  const writes = [];
  const reads = [];
  const dimensionFailure = Promise.withResolvers();
  let reject;
  let resume;
  let sourceSerial = 0;
  const latest = (operation, body = null) => assert.deepEqual(writes.at(-1), { operation, body });
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\/org\/green\/ai-attribution\//, "");
    if (path === url.pathname) return;
    const method = req.method;
    const operation = method + " " + path;
    const body = method === "POST" || method === "PUT" ? await req.json() : null;
    if (method === "GET") reads.push(url.search);
    else writes.push({ operation, body });
    if (reject === operation) {
      reject = undefined;
      if (operation === "POST dimensions") await dimensionFailure.promise;
      return Response.json({ error: "Attribution setting denied" }, { status: 403 });
    }
    if (operation === "GET sources") return Response.json({ sources });
    if (operation === "GET source-kinds") return Response.json({ sourceKinds });
    if (operation === "GET dimensions") return Response.json({ dimensions });
    if (operation === "GET stats")
      return Response.json({
        sources: [
          {
            sourceId: "synthetic",
            name: "Synthetic logs",
            requests: 30,
            matchedRequests: 25,
            ambiguousRequests: 1,
            unmatchedRequests: 4,
            coveragePercent: 92.77,
            degradedDays: 1,
            truncatedDays: 2,
          },
        ],
        providers: [
          {
            provider: "Example provider",
            currency: "USD",
            billedAmount: 40,
            attributedAmount: 38,
            unattributedAmount: 2,
          },
        ],
      });
    if (operation === "GET spend") {
      const dimension = url.searchParams.get("dimension");
      return Response.json({
        tagKey: "caller:" + dimension,
        rows: [
          { value: "Spend for " + dimension, amount: 11.25, currency: "USD" },
          { value: "", amount: 4.5, currency: "USD" },
        ],
      });
    }
    if (operation === "GET locations") {
      const account = url.searchParams.get("accountId");
      if (account === "empty") return Response.json({ locations: [] });
      if (account === "third")
        return Response.json({ error: "Location access denied" }, { status: 403 });
      if (account === "one/slow")
        await new Promise((resolve) => {
          resume = resolve;
        });
      return Response.json({
        locations: [
          { id: "archive", label: "Archive", location: { bucket: "archive" } },
          {
            id: "active-" + account,
            label: "Active " + account,
            detail: "Example region",
            location: { bucket: account, region: "test" },
            recommended: true,
          },
        ],
      });
    }
    if (operation === "POST dimensions") {
      dimensions.push({ ...body, id: "dim/" + body.key });
      return Response.json(dimensions.at(-1));
    }
    if (operation === "POST sources") {
      const { apiKey, ...values } = body;
      sources.push({
        ...values,
        pluginId: values.kind === "plugin" ? "fixture" : null,
        id: "source/" + ++sourceSerial,
        hasApiKey: Boolean(apiKey),
        observedMetadataKeys: { segment: 8, region: 1 },
      });
      return Response.json(sources.at(-1));
    }
    if (operation === "PUT sources/source%2F1") {
      const { apiKey, ...values } = body;
      Object.assign(sources[0], values);
      return Response.json(sources[0]);
    }
    if (operation === "POST sources/source%2F1/recollect") return Response.json({ ok: true });
    if (operation === "DELETE dimensions/dim%2Fteam") {
      dimensions.splice(
        dimensions.findIndex((d) => d.key === "team"),
        1,
      );
      return new Response(null, { status: 204 });
    }
    return Response.json({ error: "Unknown synthetic operation " + operation }, { status: 404 });
  }
  async function replay(evaluate, waitFor) {
    const { press, field, check, run, wait, delay } = require("./ui-replay.cjs")(evaluate, "ai");
    const state = (id) =>
      run((id) => {
        const field = document.getElementById(id);
        return field
          ? {
              value: field.value,
              disabled: field.disabled,
              type: field.type,
              checked: field.checked,
            }
          : null;
      }, id);
    const header = async (label) => {
      await run((label) => {
        const button = [...document.querySelectorAll("button")].findLast(
          (b) => b.innerText.replace(/\s+/g, " ").trim() === label,
        );
        if (!button) throw Error("Missing " + label);
        button.click();
      }, label);
      await delay(125);
    };
    active = true;
    try {
      await evaluate(
        '[...document.querySelectorAll("button")].findLast(el=>el.innerText.trim()==="Settings").click()',
      );
      await waitFor('document.body.innerText.includes("AI Attribution")', "Settings");
      await press("AI Attribution");
      await check("stats", "partial on 3 days");
      await check("coverage", "92.8%");
      await check("rate", "83.3%");
      await field("ai-range", "7");
      await wait("Seven days", () => {
        const params = new URLSearchParams(reads.at(-1));
        return Date.parse(params.get("to")) - Date.parse(params.get("from")) === 6 * 86400000;
      });
      await header("Add source");
      const kind = "ai-source-kind";
      await field(kind, "litellm::litellm");
      await field("source-url", "https://proxy.example.test");
      await field("source-key", "fixture-only");
      assert.equal((await state("source-key")).type, "password");
      await field("source-lookback", "31");
      assert.equal(
        await run(
          () =>
            [...document.querySelectorAll("button")].find(
              (b) => b.innerText.trim() === "Add source",
            ).disabled,
        ),
        true,
      );
      await field("source-lookback", "14");
      await field("source-daily");
      reject = "POST sources";
      await press("Add source");
      await check("failed", "Attribution setting denied");
      assert.equal((await state("source-lookback")).value, "14");
      assert.equal((await state("source-key")).value, "fixture-only");
      await press("Add source");
      await check("added", "Not collected yet", "Attribution setting denied");
      const expected = {
        kind: "litellm",
        name: "LiteLLM",
        sourceKindId: "litellm",
        location: {},
        accountId: null,
        enabled: false,
        lookbackDays: 14,
        baseUrl: "https://proxy.example.test",
      };
      latest("POST sources", { ...expected, apiKey: "fixture-only" });
      assert.equal(await state("source-key"), null);
      await press("Edit LiteLLM");
      assert.equal((await state(kind)).disabled, true);
      assert.equal((await state("source-key")).value, "");
      await field("source-name", "Renamed");
      await press("Save");
      await check("edited", "Renamed", "Source saved");
      latest("PUT sources/source%2F1", { ...expected, name: "Renamed" });
      await press("Re-collect");
      await check("recollect", "Not collected yet", "scheduled");
      assert.equal(writes.at(-1).operation, "POST sources/source%2F1/recollect");
      assert.match(writes.at(-1).body.from, /^\d{4}-\d{2}-\d{2}$/);
      await header("Add dimension");
      await field("dimension-label", "Cost Center");
      assert.equal((await state("dimension-key")).value, "cost-center");
      await field("dimension-key", "TEAM");
      assert.equal((await state("dimension-key")).value, "team");
      await field("dimension-metadata", " custom ");
      await press("Add");
      await check("metadata", "custom");
      await field("dimension-metadata", "custom");
      await press("Add");
      assert.equal((await state("dimension-metadata")).value, "");
      await press("Remove custom");
      await press("segment");
      await field("dimension-metadata", "engineer");
      await run(() =>
        document
          .getElementById("dimension-metadata")
          .dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
          ),
      );
      await wait(
        "Metadata keyboard add",
        async () => (await state("dimension-metadata")).value === "",
      );
      await press("Remove engineer");
      await press("Remove segment");
      await header("Team");
      // Both forms are allowed at once. Reject one write, then verify that a
      // successful retry closes only the saved form and retains the report range.
      await header("Add source");
      await field(kind, "litellm::litellm");
      await field("source-url", "https://pending.example.test");
      await field("source-key", "unsubmitted-fixture");
      reject = "POST dimensions";
      await press("Save");
      await wait("Dimension pending", () =>
        run(() =>
          [...document.querySelectorAll("button:disabled")].some(
            (b) => b.innerText.trim() === "Saving…",
          ),
        ),
      );
      assert.equal(writes.filter((w) => w.operation === "POST dimensions").length, 1);
      dimensionFailure.resolve();
      await check("dimension-failure", "Attribution setting denied");
      assert.equal((await state("dimension-label")).value, "Team");
      assert.equal((await state("source-key")).value, "unsubmitted-fixture");
      await press("Save");
      await check(
        "preset",
        "Metadata keys: team, team_id, user_api_key_team_alias",
        "Dimension saved",
      );
      latest("POST dimensions", {
        key: "team",
        label: "Team",
        metadataKeys: ["team", "team_id", "user_api_key_team_alias"],
      });
      await check("team-spend", "Spend for team", "Attribution setting denied");
      assert.equal(await state("dimension-label"), null);
      assert.equal(
        (await state("source-url"))?.value,
        "https://pending.example.test",
        "Saving the dimension discarded the pending source",
      );
      assert.equal((await state("source-key")).value, "unsubmitted-fixture");
      assert.equal((await state("ai-range")).value, "7");
      assert.equal(
        writes.some((w) => w.body?.apiKey === "unsubmitted-fixture"),
        false,
      );
      await header("Cancel");
      assert.equal(await state("source-key"), null);
      await header("Add dimension");
      await press("Feature");
      await press("Save");
      await check("feature", "caller:feature");
      await field("ai-dimension", "feature");
      await check("by-feature", "Spend for feature", "Spend for team");
      await field("ai-range", "90");
      await wait(
        "range with spend",
        () =>
          new URLSearchParams(reads.at(-1)).get("dimension") === "feature" &&
          reads.slice(-2).every((query) => {
            const p = new URLSearchParams(query);
            return Date.parse(p.get("to")) - Date.parse(p.get("from")) === 89 * 86400000;
          }),
      );
      await header("Add source");
      await field(kind, "litellm::litellm");
      await field("source-key", "never-submit");
      await field(kind, "");
      assert.equal(await state("source-key"), null);
      await field(kind, "plugin:fixture:not-connected");
      await check("no-account", "Connect an account of this provider first.");
      assert.equal(await state("ai-source-account"), null);
      await field(kind, "plugin:fixture:single");
      await check("single-account", "Active two (recommended) · Example region");
      assert.equal((await state("ai-source-account")).value, "two");
      assert.equal((await state("ai-source-location")).value, "active-two");
      await field(kind, "plugin:fixture:logs");
      assert.equal((await state("ai-source-account")).value, "");
      assert.equal(await state("ai-source-location"), null);
      await field("ai-source-account", "empty");
      await check("empty", "Nothing to pick from in this account yet.");
      await field("ai-source-account", "third");
      await check("access", "Location access denied");
      await field("ai-source-account", "one/slow");
      await wait("pending locations", () => Boolean(resume));
      await field("ai-source-account", "two");
      await check("second-account", "Active two (recommended)", "Location access denied");
      assert.equal((await state("ai-source-location")).value, "active-two");
      resume();
      resume = undefined;
      await delay(220);
      assert.equal((await state("ai-source-location")).value, "active-two");
      await field("ai-source-location", "archive");
      assert.equal((await state("ai-source-location")).value, "archive");
      await field("ai-source-location", "");
      assert.equal(await state("ai-source-prefix"), null);
      await field("ai-source-location", "active-two");
      await field("ai-source-prefix", "logs/requests/");
      await press("Add source");
      await check("plugin-added", "Request logs · two/logs/requests/");
      assert.equal((await state("ai-range")).value, "90");
      assert.equal((await state("ai-dimension")).value, "feature");
      latest("POST sources", {
        kind: "plugin",
        name: "Request logs",
        sourceKindId: "logs",
        enabled: true,
        lookbackDays: 7,
        accountId: "two",
        location: { bucket: "two", region: "test", prefix: "logs/requests/" },
      });
      // A different edit target must not keep the previous row's identifiers,
      // unsaved metadata or write-only key.
      await press("Edit Renamed");
      await field("source-key", "discard-when-switching");
      await press("Edit Request logs");
      assert.equal(await state("source-key"), null);
      assert.equal((await state("ai-source-account")).value, "two");
      await wait(
        "Existing location",
        async () => (await state("ai-source-location"))?.value === "active-two",
      );
      assert.equal((await state("ai-source-prefix")).value, "logs/requests/");
      await header("Add source");
      assert.equal((await state(kind)).value, "");
      await field(kind, "litellm::litellm");
      assert.equal((await state("source-key")).value, "");
      assert.equal((await state("source-url")).value, "");
      await header("Cancel");
      await press("Edit Team");
      await field("dimension-metadata", "discard-when-switching");
      await press("Edit Feature");
      assert.equal((await state("dimension-metadata")).value, "");
      assert.equal((await state("dimension-key")).value, "feature");
      await header("Add dimension");
      assert.equal((await state("dimension-label")).value, "");
      assert.equal((await state("dimension-key")).value, "");
      await header("Cancel");
      await press("Delete Team");
      await check("removed", "Spend for feature", "Metadata keys: team, team_id");
      latest("DELETE dimensions/dim%2Fteam");
      console.log(
        "Browser AI coverage, metadata, source retries, editor resets, write-only keys and account locations passed",
      );
    } finally {
      dimensionFailure.resolve();
      resume?.();
      active = false;
    }
  }
  return { route, replay };
};
