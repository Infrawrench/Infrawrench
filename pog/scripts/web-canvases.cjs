const assert = require("node:assert/strict");
const samples = require("./tools.json");

module.exports = () => {
  const data = structuredClone(samples);
  const root = "/cost-canvases",
    base = root + "/board";
  const board = data[base];
  data[root] = [board];
  const conversation = "/chat/conversations/agent";
  const history = {
    conversation: { id: "agent", title: "Build a canvas", model: "claude-sonnet-5-5" },
    messages: [],
    pendingActions: [],
    pendingSecretRequests: [],
  };
  const writes = [],
    reads = [];
  let pendingRefresh;
  let active = false,
    attempt = 0,
    rejectRename = true;
  const assistant = require("./web-assistant.cjs")(history, () => data[root + "/draft"]);
  const ok = () => Response.json({ ok: true });
  const reject = (error) => Response.json({ error }, { status: 409 });
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\/org\/green/, "");
    const key = req.method + " " + path;
    if (req.method === "GET") {
      reads.push(path);
      if (path === root + "/draft/notifications") return Response.json([]);
      if (path === "/dashboards") return Response.json([{ id: "ops", name: "Operations" }]);
      if (path === base + "/pdf") return new Response("%PDF-1.4\nCanvas\n");
      if (path === "/chat/conversations")
        return Response.json({ conversations: [history.conversation] });
      if (path === conversation) return Response.json(history);
      if (path === "/chat/spend") return Response.json({ monthToDateMicros: 1250000 });
      if (Object.hasOwn(data, path)) return Response.json(data[path]);
      return;
    }
    const body = req.method === "DELETE" ? null : await req.json();
    if (path.startsWith(conversation + "/")) {
      if (!path.includes("secret-requests")) writes.push([key, body]);
      return (await assistant.route(key, body)) ?? reject("Unexpected conversation request");
    }
    writes.push([key, body]);
    if (key === "POST " + base + "/run" && pendingRefresh) await pendingRefresh.promise;
    if (key === "POST " + root + "/draft") {
      if (attempt++ === 0) return reject("Draft rejected");
      const created = {
        ...board,
        id: "draft",
        name: "New analysis",
        prompt: body.prompt,
        description: null,
        conversationId: "agent",
        spec: { version: 1, blocks: [] },
      };
      data[root].push(created);
      data[root + "/draft"] = created;
      return Response.json(created);
    }
    if (key === "POST " + root + "/draft/run")
      return Response.json({
        canvasId: "draft",
        blocks: data[root + "/draft"].spec.blocks,
        ranAt: board.createdAt,
      });
    if (key === "POST " + root + "/preview")
      return Response.json({ canvasId: null, blocks: body.spec.blocks, ranAt: board.createdAt });
    if (key === "POST " + base + "/conversation") return Response.json({ conversationId: "agent" });
    if (key === "PUT " + base) {
      if (body.name === "Cloud review" && rejectRename) {
        rejectRename = false;
        return reject("Name already in use");
      }
      Object.assign(board, body, { updatedAt: new Date().toISOString() });
      return Response.json(board);
    }
    if (key === "DELETE " + base) {
      data[root] = data[root].filter((c) => c.id !== board.id);
      return ok();
    }
    if (key === "POST /dashboards/widgets") {
      board.placements = [
        { dashboardName: "Operations", dashboardId: "ops", widgetId: "placement" },
      ];
      return Response.json({ ...body, id: "placement" });
    }
    if (key === "DELETE /dashboards/widgets/placement") {
      board.placements = [];
      return ok();
    }
    if (key === "POST " + base + "/notifications") {
      const item = { ...body, id: "delivery" };
      data[base + "/notifications"].push(item);
      return Response.json(item);
    }
    if (Object.hasOwn(data, key)) return Response.json(data[key]);
    return reject("Unexpected canvas call " + key);
  }
  async function replay(evaluate, wait, debug) {
    const { atSize, pointerTarget } = require("./web-input.cjs")(evaluate, debug);
    const { has, field, button, click, fill, ready, saved, close } = require("./web-cards.cjs")(
      evaluate,
      wait,
    );
    const dialog = 'document.querySelector("[role=dialog]")';
    const waitText = (label) => wait(has(label), "Missing " + label);
    const last = (key) => writes.findLast(([k]) => k === key)?.[1];
    const start = async (label) => {
      const target = `[...document.querySelectorAll("button")].find(el=>el.innerText.trim().startsWith(${JSON.stringify(label)}))`;
      await wait(`${target}?.disabled===false`, "Missing " + label);
      await evaluate(target + ".click()");
    };
    const enter = (input, mod = false) =>
      evaluate(
        `${field(input)}.dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,cancelable:true,key:"Enter",metaKey:${mod}}))`,
      );
    active = true;
    if (!(await evaluate(`!!${button("Canvases")}`))) await click("Costs");
    await click("Canvases");
    await ready("canvas-prompt", "");
    await waitText("9 blocks");
    assert.equal(await evaluate(button("Build canvas") + ".disabled"), true);
    await start("Monthly AI spend");
    await ready(
      "canvas-prompt",
      "Monthly AI spend by team for the last 6 months, with cost per active user",
    );
    await start("Cloud spend overview");
    await waitText("Provider breakdown");
    await waitText("No anomalies in this window.");
    await waitText("GBP, EUR");
    await waitText("vs previous period");
    await waitText("Delivery");
    const runs = () => writes.filter(([k]) => k === "POST " + base + "/run").length;
    assert.deepEqual(last("POST " + base + "/run"), { includeChartData: false });
    const before = runs();
    await click("Refresh");
    await wait(`!${has("Refreshing…")}`, "Refresh did not settle");
    assert.equal(runs(), before + 1);
    await click("Rename");
    await ready("canvas-name", board.name);
    await fill("canvas-name", " Cloud   review ");
    await enter("canvas-name");
    await waitText("Name already in use");
    await click("Rename", dialog);
    await saved("canvas-name");
    await waitText("Cloud review");
    assert.equal(board.name, "Cloud review");
    assert.equal(board.description, "Weekly cost review across providers");
    assert.deepEqual(Object.keys(last("PUT " + base)).sort(), ["description", "name", "spec"]);
    await click("Dashboards");
    await click("Add", dialog);
    await wait(`${button("Remove", dialog)}?.disabled===false`, "Could not pin");
    const placement = last("POST /dashboards/widgets");
    assert.deepEqual(placement.config, { version: 1, canvasId: "board" });
    assert.equal(placement.kind, "cost_canvas");
    await click("Remove", dialog);
    await click("Done", dialog);
    await wait(`!${dialog}`, "Placement dialog still open");
    assert.equal(board.placements.length, 0);
    await click("New schedule");
    await ready("delivery-cadence", "weekly");
    await wait(field("delivery-attach") + "?.checked", "No PDF attachment option");
    await fill("delivery-emails", "reader@example.test");
    await click("Create", dialog);
    await saved("delivery-emails");
    assert.equal(last("POST " + base + "/notifications").attachPdf, true);
    await click("Edit", `${button("Move down")}.closest("[id=canvas-board]")`);
    await ready("chart-title", "Cloud spend by provider");
    await fill("chart-title", "Spend by vendor");
    await click("Save", dialog);
    await saved("chart-title");
    await waitText("Spend by vendor");
    assert.equal(board.spec.blocks.find((b) => b.id === "trend").title, "Spend by vendor");
    assert.equal(await evaluate(button("Move up") + ".disabled"), true);
    const move = button("Move down");
    const remove = button("Remove", move + ".parentElement");
    // A move is saved before the refreshed blocks are drawn. The previous
    // first block must not still accept a delete in that interval.
    pendingRefresh = Promise.withResolvers();
    try {
      await click("Move down");
      await waitText("Refreshing…");
      assert.equal(await evaluate(remove + ".disabled"), true);
    } finally {
      pendingRefresh.resolve();
      pendingRefresh = undefined;
    }
    await wait(
      `${move}?.disabled===false&&${move}.closest(".relative").innerText.includes("Provider spend")`,
      "Block move didn't settle",
    );
    assert.equal(board.spec.blocks[0].id, "spend0");
    await click("Remove", button("Move down") + ".parentElement");
    await wait(
      `${move}?.disabled===false&&document.querySelectorAll('#canvas-board button[aria-label="Move down"]').length===8`,
      "Block removal didn't settle",
    );
    assert.equal(
      board.spec.blocks.some((b) => b.id === "spend0"),
      false,
    );
    await click("All canvases");
    await waitText("8 blocks");
    await fill("canvas-prompt", "  Build a review  ");
    assert.equal(await enter("canvas-prompt"), true);
    assert.equal(attempt, 0);
    assert.equal(await enter("canvas-prompt", true), false);
    await waitText("Draft rejected");
    assert.deepEqual(last("POST " + root + "/draft"), { prompt: "Build a review" });
    await assistant.replay(evaluate, wait, last);
    await atSize(805, 675, async () => {
      await pointerTarget(button("Star New analysis"), "Star canvas with chat open");
      await pointerTarget(button("Download PDF"), "Canvas PDF download");
      await pointerTarget(field("chat-message-input"), "Assistant message");
    });
    await close();
    active = false;
    console.log(
      "Browser canvas blocks, edits, placement, schedule attachments, validation and keyboard submission passed",
    );
  }
  return { route, replay };
};
