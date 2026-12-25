const assert = require("node:assert/strict");
const fixtures = require("./tools.json");
module.exports = () => {
  const matrix = structuredClone(fixtures["/scorecards/overview"]);
  const writes = [];
  let evaluations = 0;
  let gradeReads = 0;
  async function route(req) {
    const path = new URL(req.url).pathname.replace(/^\/api\/org\/green/, "");
    if (!path.startsWith("/scorecards")) return;
    if (req.method === "GET") {
      if (path === "/scorecards/overview") return Response.json(matrix);
      if (path === "/scorecards/org") gradeReads++;
      return Response.json(fixtures[path]);
    }
    const [, , id, op] = path.split("/");
    if (op === "evaluate" && req.method === "POST") {
      evaluations++;
      if (evaluations === 1)
        return Response.json({ error: "Evaluation temporarily unavailable" }, { status: 503 });
      return Response.json(matrix);
    }
    const body = req.method === "DELETE" ? null : await req.json();
    writes.push({ action: req.method + " " + path, body });
    if (path === "/scorecards" && req.method === "POST") {
      const created = { ...body, id: "new-card", isDefault: false, lastEvaluatedAt: null };
      matrix.scorecards.push(created);
      return Response.json(created);
    }
    if (req.method === "PATCH") {
      const card = matrix.scorecards.find((c) => c.id === id);
      return Response.json(Object.assign(card, body));
    }
    if (req.method === "DELETE" && id === "new-card") {
      matrix.scorecards = matrix.scorecards.filter((c) => c.id !== id);
      return new Response(null, { status: 204 });
    }
    return Response.json({ error: "Unexpected scorecard operation" }, { status: 404 });
  }

  async function replay(ui) {
    const { field, press, check, run, wait } = ui;
    const choice = (id) => run((id) => document.getElementById(id)?.value, id);
    const empty = "No service matches these filters.";
    // Re-enter the same link with the keyboard after the initial matrix visit.
    const visible = () =>
      run(() => {
        const field = document.getElementById("score-level").getBoundingClientRect();
        return field.top >= 0 && field.bottom <= window.innerHeight;
      });
    await run(() => {
      const link = Array.from(document.querySelectorAll("button")).find(
        (el) => el.innerText === "Service standards",
      );
      link.scrollIntoView({ block: "center" });
      link.focus({ preventScroll: true });
    });
    await wait("Returned to service standards", async () => !(await visible()));
    await press("Service standards");
    await wait("Reopened score matrix", visible);
    await field("score-tier", "none");
    await check("untiered", "Archive", "Checkout API");
    await field("score-failing", "slo_within_budget");
    await check("empty", empty);
    await field("score-tier", "");
    await field("score-level", "gold");
    await check("level", empty);
    await field("score-filter", "readiness");
    assert.equal(await choice("score-level"), "");
    await field("score-team", "Payments");
    await check("team", "Checkout API", "Pending");
    await field("score-failing", "has_owner");
    await check("no failure", empty);
    await field("score-failing", "");
    await press("Open Checkout API (Production readiness)");
    await check("detail", "Members (2)");
    await press("Scorecards");
    await check("reset", "Pending");
    assert.equal(await choice("score-team"), "");
    await press("Evaluate now");
    await check("unavailable", "Evaluation temporarily unavailable");
    const reads = gradeReads;
    await press("Evaluate now");
    await wait(
      "re-evaluation",
      (s) => gradeReads > reads && !s.includes("Evaluation temporarily unavailable"),
    );
    assert.equal(evaluations, 2);

    await press("Edit");
    await check("editor", "Name override (optional)");
    await field("score-check-has_owner-weight", "0");
    await press("Save");
    await check("invalid", "Weights are whole numbers");
    assert.equal(writes.length, 0);
    await field("score-check-has_owner-weight", "3");
    await field("score-check-has_owner-name", "Team contact");
    await field("card-tier-3");
    await field("card-tier-1");
    await field("score-level-1-color", "#ff3344");
    await field("score-level-1-name", "Starter");
    await press("Add level");
    await field("score-level-4-name", "Top Level");
    assert.equal(await choice("score-level-4-name"), "Top Level");
    await run(() => {
      const el = document.getElementById("score-level-4-name");
      el.focus();
      el.blur();
    });
    await ui.delay(90);
    assert.equal(await choice("score-level-4-key"), "top-level");
    await field("score-level-4-color", "#111111");
    await press("Clear level 4 colour");
    await press("Add check");
    await field("score-check-has_owner-2-weight", "4");
    await field("score-check-type", "required_tags");
    await press("Add check");
    await field("score-check-required_tags-tags", " owner,env, ");
    await press("Save");
    await check("updated", "5 checks · 4 levels · Tier 1, Tier 3");
    assert.equal(writes[0].action, "PATCH /scorecards/readiness");
    const updated = writes[0].body;
    assert.deepEqual(updated.applicableTiers, [1, 3]);
    assert.deepEqual(updated.checks[0], {
      id: "has_owner",
      type: "has_owner",
      weight: 3,
      name: "Team contact",
      params: {},
    });
    assert.equal(updated.checks[3].id, "has_owner-2");
    assert.equal(updated.checks[3].weight, 4);
    assert.deepEqual(updated.checks[4].params, { tags: ["owner", "env"] });
    assert.equal(updated.levels[0].key, "bronze");
    assert.equal(updated.levels[0].color, "#ff3344");
    assert.equal(updated.levels.at(-1).color, null);
    await press("New scorecard");
    await check("fresh", "Name override (optional)");
    assert.equal(await choice("card-name"), "");
    await field("card-name", "Operational excellence");
    await field("card-enabled");
    await field("card-alert");
    await press("Remove check Has an owner");
    await press("Remove level 3");
    await press("Create scorecard");
    await check("created", "Operational excellence");
    assert.equal(writes[1].action, "POST /scorecards");
    const added = writes[1].body;
    assert.equal(added.enabled, false);
    assert.equal(added.alertOnLevelDrop, false);
    assert.equal(
      added.checks.some((c) => c.id === "has_owner"),
      false,
    );
    assert.equal(added.levels.length, 2);
    const remove = () =>
      run(() =>
        Array.from(document.querySelectorAll("button"))
          .filter((el) => el.innerText.trim() === "Delete")
          .at(-1)
          .click(),
      );
    await remove();
    await press("Cancel");
    assert.equal(writes.length, 2);
    await remove();
    await press("Delete");
    await check("deleted", "Production readiness", "Operational excellence");
    assert.equal(writes.at(-1).action, "DELETE /scorecards/new-card");
    console.log(
      "Browser scorecard filters, drill-downs, evaluation, thresholds, names, colours, tier checks and CRUD passed",
    );
  }
  return { route, replay };
};
