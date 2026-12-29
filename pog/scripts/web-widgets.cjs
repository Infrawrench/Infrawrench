const assert = require("node:assert/strict");
const fixtures = require("./tools.json");

module.exports = () => {
  const renders = [];
  const writes = [];
  const graph = structuredClone(fixtures["/custom-graphs/load"]);
  const data = structuredClone(fixtures["/dashboards/ops"]);
  const graphs = structuredClone(fixtures["/custom-graphs"]);
  let failPin = true;
  const dimensions = [];
  let active = false;
  return {
    async route(req) {
      if (!active) return;
      const path = new URL(req.url).pathname.replace(/^\/api\/org\/green/, "");
      if (path === "/dashboards/ops" && req.method === "GET") return Response.json(data);
      if (path === "/custom-graphs/typings") return new Response(fixtures[path]);
      if (path === "/custom-graphs/check") {
        const { source } = await req.json();
        const hasErrors = source.includes("broken");
        writes.push(["check", source]);
        return Response.json({
          hasErrors,
          diagnostics: hasErrors
            ? [{ line: 1, column: 5, code: 2304, category: "error", message: "Unknown variable" }]
            : [],
        });
      }
      if (path === "/custom-graphs/load" || path === "/custom-graphs/new") {
        if (req.method === "PUT") {
          const body = await req.json();
          writes.push(["update", body]);
          Object.assign(graph, body);
        }
        if (req.method === "DELETE") {
          writes.push(["delete", path]);
          return Response.json({ ok: true });
        }
        return Response.json(graph);
      }
      if (path === "/custom-graphs") {
        if (req.method === "GET") return Response.json(graphs);
        const created = await req.json();
        writes.push(["create", created]);
        graphs.push({ ...created, id: "new" });
        return Response.json(graphs.at(-1));
      }
      if (path === "/dashboards/widgets/widget-load" && req.method === "PATCH") {
        const size = await req.json();
        dimensions.push(size);
        if (size.gridH === 3)
          return Response.json({ error: "Cannot resize card" }, { status: 409 });
        Object.assign(data.widgets[0], size);
        return Response.json(data.widgets[0]);
      }
      if (path === "/dashboards/widgets") {
        const widget = await req.json();
        writes.push(["pin", widget]);
        if (failPin) {
          failPin = false;
          return Response.json({ error: "Could not pin graph" }, { status: 409 });
        }
        return Response.json({ ...widget, id: "new-widget" });
      }
      if (path.startsWith("/custom-graphs/") && path.endsWith("/render") && req.method === "POST") {
        const reply = structuredClone(fixtures["POST " + path]);
        const body = await req.json();
        renders.push([path.split("/")[2], body]);
        for (const c of reply.spec.controls)
          if (Object.hasOwn(body.controls ?? {}, c.id)) c.value = body.controls[c.id];
        if (body.trigger === "refresh") reply.spec.notice = "Updated by timer";
        if (body.button) reply.spec.notice = "Pressed " + body.button;
        if (body.controls?.query === "failed")
          return Response.json({ error: "Graph temporarily unavailable" }, { status: 503 });
        return Response.json(reply);
      }
    },
    async replay(evaluate, wait, debuggerSession) {
      const click = async (label) => {
        const selector = `Array.from(document.querySelectorAll("button")).find(el=>!el.disabled && [el.innerText.trim(),el.title,el.getAttribute("aria-label")].includes(${JSON.stringify(label)}))`;
        await wait("!!" + selector, "Missing " + label);
        await evaluate(selector + ".click()");
      };
      active = true;
      // Drive only graph refresh timers, leaving Chromium's own intervals alone.
      await evaluate(`{
        const make=window.setInterval,clear=window.clearInterval;
        const timers=window.graphTimers=new Map();
        window.setInterval=function(fn,ms,...args){
          const id=make.call(this,fn,ms,...args);
          if(ms===60000)timers.set(id,fn);
          return id;
        };
        window.clearInterval=function(id){timers.delete(id);return clear.call(this,id)};
        window.restoreTimers=()=>{window.setInterval=make;window.clearInterval=clear};void 0;
      }`);
      await click("Operations");
      const has = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`;
      const field = (id) => `document.getElementById("wg-widget-${id}")`;
      const ready = async (id, value) =>
        wait(
          `${field(id)}?.value===${JSON.stringify(value)}&&!${field(id)}.disabled`,
          id + " did not update",
        );
      await wait(
        has("99.92 %") +
          " && " +
          has("/checkout") +
          " && " +
          has("Daily p95") +
          " && !" +
          has("Running graph"),
        "Charts did not load",
      );
      assert.equal(renders.length, 7);
      assert.ok(renders.every(([, body]) => JSON.stringify(body) === '{"trigger":"manual"}'));
      await evaluate(`{
        const chart=document.querySelector('[aria-label="Request latency line chart"]');
        chart.focus();
        chart.dispatchEvent(new KeyboardEvent("keydown",{key:"End",bubbles:true}));
      }`);
      await wait(has("11 ms") + " && " + has("8 ms"), "Missing keyboard tooltip");
      await evaluate(
        `document.querySelector('[aria-label="Request latency line chart"]').dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))`,
      );
      await wait("!" + has("11 ms"), "Tooltip stayed open");
      await evaluate(
        `{ const el=${field("load-range")};el.value="30";el.dispatchEvent(new Event("change",{bubbles:true})); }`,
      );
      await ready("load-range", "30");
      await wait(has("Daily p95") + " && graphTimers.size===1", "No refresh timer");
      assert.deepEqual(renders.at(-1), [
        "load",
        { controls: { range: "30", compare: true }, trigger: "interaction" },
      ]);
      await evaluate(field("load-compare") + ".click()");
      await wait(
        `!${field("load-compare")}?.checked && graphTimers.size===1 && !${field("load-compare")}.disabled`,
        "Checkbox stayed on",
      );
      await evaluate("graphTimers.values().next().value()");
      await wait(has("Updated by timer"), "Refresh failed");
      assert.deepEqual(renders.at(-1), [
        "load",
        { controls: { range: "30", compare: false }, trigger: "refresh" },
      ]);
      await evaluate(field("load-refresh") + ".click()");
      await wait(has("Pressed refresh"), "Button was not forwarded");
      assert.deepEqual(renders.at(-1), [
        "load",
        { controls: { range: "30", compare: false }, trigger: "interaction", button: "refresh" },
      ]);

      const edit = async (id, value, submit) =>
        evaluate(`{
        const el=${field("uptime-" + id)};el.focus();el.value=${JSON.stringify(value)};
        el.dispatchEvent(new Event("input",{bubbles:true}));
        ${submit ? 'el.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))' : "el.blur()"};
      }`);
      const count = renders.length;
      await edit("query", "", true);
      await ready("uptime-query", "");
      await edit("period", "12", false);
      await ready("uptime-period", "12");
      await evaluate(field("uptime-reset") + ".click()");
      const confirm = `document.querySelector('[role="dialog"][aria-label="Reset?"]')`;
      await wait("!!" + confirm, "Dangerous button did not ask for confirmation");
      await evaluate(confirm + '.querySelector("button").click()');
      await wait("!" + confirm, "Confirmation did not close");
      assert.equal(renders.length, count + 2);
      await evaluate(field("uptime-reset") + ".click()");
      await wait("!!" + confirm, "Second confirmation did not open");
      await evaluate(confirm + '.querySelectorAll("button")[1].click()');
      await wait(has("Pressed reset"), "Confirmed button did not run");
      assert.deepEqual(renders.at(-1), [
        "uptime",
        { trigger: "interaction", controls: { period: 12, query: "" }, button: "reset" },
      ]);
      await edit("query", "failed", false);
      await wait(has("Graph temporarily unavailable"), "Server failure missing");
      await edit("query", "recovered", false);
      await wait(
        has("99.92 %") + " && !" + has("Graph temporarily unavailable"),
        "Recovery failed",
      );
      const resize = "document.querySelector('button[aria-label^=\"Resize Request latency\"]')";
      const size = (w, h) =>
        wait(
          resize + '.ariaLabel.includes("now ' + w + " columns wide, " + h + ' rows tall")',
          "Missing card size " + w + " x " + h,
        );
      const key = async (k) =>
        evaluate(
          resize +
            '.dispatchEvent(new KeyboardEvent("keydown",{key:' +
            JSON.stringify(k) +
            ",bubbles:true,cancelable:true}))",
        );
      // The card previews a resize immediately and can combine changes while
      // a save is pending. Exercise separate saves before testing rollback.
      const waitForResize = async (count) => {
        for (let i = 0; i < 120 && dimensions.length < count; i++)
          await new Promise((r) => setTimeout(r, 25));
        assert.equal(dimensions.length, count, "Expected a resize request");
      };
      await size(2, 1);
      await key("ArrowRight");
      await size(3, 1);
      await waitForResize(1);
      await key("ArrowDown");
      await size(3, 2);
      await waitForResize(2);
      await key("ArrowDown");
      await wait(has("Cannot resize card"), "Failure was not reported");
      await size(3, 2);
      const [x, y] = await evaluate(
        "(()=>{const b=" +
          resize +
          ';b.scrollIntoView({block:"center"});const r=b.getBoundingClientRect();return [r.x+10,r.y+10]})()',
      );
      const pointer = (type, dx, dy) =>
        debuggerSession.sendCommand("Input.dispatchMouseEvent", {
          type,
          x: x + dx,
          y: y + dy,
          button: "left",
          buttons: type === "mouseReleased" ? 0 : 1,
          clickCount: 1,
        });
      await pointer("mousePressed", 0, 0);
      await pointer("mouseMoved", -245, -166);
      await size(2, 1);
      assert.equal(dimensions.length, 3, "Dragging should only preview a resize");
      await pointer("mouseReleased", -245, -166);
      await waitForResize(4);
      assert.deepEqual(dimensions, [
        { gridW: 3, gridH: 1 },
        { gridW: 3, gridH: 2 },
        { gridW: 3, gridH: 3 },
        { gridW: 2, gridH: 1 },
      ]);
      await size(2, 1);
      const { press, field: fill } = require("./ui-replay.cjs")(evaluate, "widgets");
      const source = 'document.getElementById("custom-graph-source")';
      await press("Edit graph script");
      await wait(source + '?.value.includes("graph.controls.select")', "Source did not load");
      await fill("Graph name", 'Proxy "latency"');
      await fill("Graph TypeScript source", "broken");
      const before = renders.length;
      await press("Save & preview");
      await wait(has("1:5 TS2304 Unknown variable"), "Server diagnostic missing");
      assert.deepEqual(writes, [["check", "broken"]]);
      assert.equal(renders.length, before);
      const draft = 'graph.render({chart:{type:"stat",value:9}});\n';
      await fill("Graph TypeScript source", draft);
      await press("Save & preview");
      await wait('!!document.querySelector("#graph-preview-range")', "Preview did not render");
      assert.deepEqual(writes.slice(1), [
        ["check", draft],
        ["update", { source: draft, name: 'Proxy "latency"' }],
      ]);
      await press("Refresh");
      await wait(
        'document.querySelector("[role=dialog]")?.innerText.includes("Compare")',
        "Missing preview controls",
      );
      assert.deepEqual(renders.at(-1), [
        "load",
        { trigger: "interaction", controls: { range: "7", compare: true }, button: "refresh" },
      ]);
      await press("Close editor");

      await evaluate(
        `[...document.querySelectorAll("button")].find(b=>b.innerText.replace(/\\s/g,"")==="+Add").click()`,
      );
      await press("Custom graph");
      await wait(has("Daily p95 latency by service"), "Graph list missing");
      await press("Delete Request latency");
      await press("Cancel");
      assert.ok(!writes.some(([k]) => k === "delete"));
      await fill("New graph name", "  Analytics  ");
      await press("Create");
      await wait(has("Could not pin graph"), "Pin failure hidden");
      await press("Analytics");
      await wait("!" + has("Add a custom graph"), "Could not retry pin");
      assert.equal(writes.filter(([k]) => k === "create").length, 1);
      const created = writes.find(([k]) => k === "create")[1];
      assert.equal(created.name, "Analytics");
      assert.ok(created.source.includes("graph.render"));
      assert.deepEqual(writes.at(-1), [
        "pin",
        {
          dashboardId: "ops",
          kind: "custom_graph",
          config: { version: 1, graphId: "new" },
          title: "Analytics",
        },
      ]);
      await click("Home");
      await wait(
        "graphTimers.size===0 && !" + has("Request latency"),
        "Dashboard refresh leaked after navigation",
      );
      await evaluate("restoreTimers()");
      active = false;
      console.log(
        "Dashboard charts, keyboard tooltips, typed controls, confirmation, recovery and refresh cleanup passed",
      );
    },
  };
};
