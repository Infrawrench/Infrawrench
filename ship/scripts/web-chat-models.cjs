const assert = require("node:assert/strict");

// The session harness intercepts every request. Delay creation, history and a
// model update independently to exercise each native select's disabled state.
module.exports = () => {
  const sonnet = "claude-sonnet-5-5";
  const opus = "claude-opus-5-5";
  const root = "/api/org/green/chat/conversations";
  const legacy = { id: "older", title: "Archived model test", model: "fixture-v1" };
  const created = { id: "created", title: "Select test", model: opus };
  const writes = [];
  let active = false;
  const creation = Promise.withResolvers();
  const history = Promise.withResolvers();
  const denied = Promise.withResolvers();
  const previous = Promise.withResolvers();
  let reject = true;
  let previousDone = false;

  async function route(req) {
    if (!active) return;
    const path = new URL(req.url).pathname;
    if (req.method === "GET") {
      if (path === "/api/org/green/chat/spend") return Response.json({ monthToDateMicros: 0 });
      if (path === root) return Response.json({ conversations: [created, legacy] });
      if (path === root + "/created") {
        await history.promise;
        return Response.json({ conversation: created, messages: [] });
      }
      if (path === root + "/older") return Response.json({ conversation: legacy, messages: [] });
      return;
    }
    if (path !== root && !path.startsWith(root + "/")) return;
    const body = await req.json();
    writes.push([req.method, path.slice(root.length), body]);
    if (req.method === "POST" && path === root) {
      await creation.promise;
      return Response.json(created);
    }
    if (req.method === "PATCH" && path === root + "/created" && reject) {
      reject = false;
      await denied.promise;
      return Response.json({ error: "Change denied" }, { status: 403 });
    }
    if (req.method === "PATCH" && path === root + "/created" && body.model === opus) {
      await previous.promise;
      previousDone = true;
      return Response.json({ error: "Rejected on the previous conversation" }, { status: 403 });
    }
    if (req.method === "PATCH" && [root + "/created", root + "/older"].includes(path)) {
      const row = path === root + "/created" ? created : legacy;
      row.model = body.model;
      return Response.json({ ok: true });
    }
    return Response.json({ error: "Unexpected chat request" }, { status: 400 });
  }

  async function replay(evaluate, wait) {
    const { field, ready, click, button, fill } = require("./web-cards.cjs")(evaluate, wait);
    const { run, wait: until } = require("./ui-replay.cjs")(evaluate, "chat-models");
    const menu = (id) =>
      run((id) => {
        const select = document.getElementById(id);
        return {
          label: select.getAttribute("aria-label"),
          value: select.value,
          choices: [...select.options].map((o) => [o.value, o.label, o.disabled]),
        };
      }, id);
    const choices = [
      [sonnet, "Claude Sonnet 5.5", false],
      [opus, "Claude Opus 5.5", false],
    ];
    const picker = "new-chat-model",
      conversation = "chat-model";
    const locked = (id) => wait(field(id) + "?.disabled===true", id + " should be disabled");
    active = true;
    try {
      await click("CHAT");
      await ready(picker, sonnet);
      assert.deepEqual(await menu(picker), {
        label: "Model for new chats",
        value: sonnet,
        choices,
      });
      assert.match(await evaluate(field(picker) + ".title"), /default for most chats/);
      await fill(picker, opus);
      await ready(picker, opus);
      await wait(
        field(picker) + ".title.includes('multi-step infrastructure work')",
        "Model tooltip did not change",
      );
      await click("New chat");
      await locked(picker);
      assert.equal(await evaluate(button("New chat") + ".disabled"), true);
      creation.resolve();
      await locked(conversation);
      assert.deepEqual(writes, [["POST", "", { model: opus }]]);
      history.resolve();
      await ready(conversation, opus);
      assert.deepEqual(await menu(conversation), { label: "Model", value: opus, choices });
      await fill(conversation, opus);
      await fill(conversation, sonnet);
      await locked(conversation);
      denied.resolve();
      await ready(conversation, opus);
      await wait(
        "[...document.querySelectorAll('[role=alert]')].some(x=>x.innerText.includes('Couldn’t change the model.'))",
        "Rejected switch was not announced",
      );
      await fill(conversation, sonnet);
      await ready(conversation, sonnet);
      await wait(
        "!document.body.innerText.includes('Couldn’t change the model.')",
        "Failed update persisted after retry",
      );
      // Switch tabs during a second update. A rejected response belongs to the
      // previous conversation and must neither roll back nor alert on this one.
      await fill(conversation, opus);
      await locked(conversation);
      await until("pending model update", () => writes.length === 4);
      await click(legacy.title);
      await ready(conversation, legacy.model);
      previous.resolve();
      await until("previous update completed", () => previousDone);
      await ready(conversation, legacy.model);
      assert.equal(
        await evaluate("document.body.innerText.includes('Couldn’t change the model.')"),
        false,
      );
      assert.deepEqual(await menu(conversation), {
        label: "Model",
        value: legacy.model,
        choices: [...choices, [legacy.model, legacy.model + " (legacy)", false]],
      });
      await fill(conversation, opus);
      await ready(conversation, opus);
      assert.deepEqual((await menu(conversation)).choices, choices);
      await click("CHAT");
      await ready(picker, sonnet);
      assert.deepEqual(writes, [
        ["POST", "", { model: opus }],
        ["PATCH", "/created", { model: sonnet }],
        ["PATCH", "/created", { model: sonnet }],
        ["PATCH", "/created", { model: opus }],
        ["PATCH", "/older", { model: opus }],
      ]);
      await click("Home");
      console.log(
        "Browser chat model creation, loading locks, denied switch, retry, stale completion and legacy options passed",
      );
    } finally {
      active = false;
      creation.resolve();
      history.resolve();
      denied.resolve();
      previous.resolve();
    }
  }
  return { route, replay };
};
