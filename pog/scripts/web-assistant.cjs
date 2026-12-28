const assert = require("node:assert/strict");
module.exports = function assistant(history, canvas) {
  const root = "/chat/conversations/agent";
  const turns = [];
  let release;
  const events = (data) => new TextEncoder().encode("data: " + JSON.stringify(data) + "\r\n\r\n");
  const append = (role, content) => {
    const id = "m" + history.messages.length;
    history.messages.push({ role, id, content, conversationId: "agent" });
    return id;
  };
  function proposal() {
    const spec = {
      version: 1,
      blocks: [{ id: "overview", kind: "text", text: "**Draft overview**" }],
    };
    const changes = { name: "Proposed title", canvasId: "draft", spec };
    const questions = {
      questions: [
        {
          id: "unit",
          type: "selection",
          prompt: "Which view?",
          options: [
            { id: "team", label: "Team" },
            { id: "space", label: "Workspace" },
          ],
        },
        { id: "range", type: "text", prompt: "Which date range?" },
      ],
    };
    const tools = [
      { type: "tool_use", id: "write", name: "write_cost_canvas", input: changes },
      { type: "tool_use", id: "ask", name: "ask_question", input: questions },
      { type: "tool_use", id: "secret", name: "write_workflow_secret", input: {} },
    ];
    const messageId = append("assistant", [{ type: "text", text: "## Proposed report" }, ...tools]);
    history.pendingActions = tools.slice(0, 2).map((b) => ({
      messageId,
      id: b.id,
      conversationId: "agent",
      toolName: b.name,
      toolInput: b.input,
      toolUseId: b.id,
      status: "pending",
      summary: "Add an overview",
    }));
    history.pendingSecretRequests = [
      {
        messageId,
        toolUseId: "secret",
        id: "api",
        name: "api",
        title: "Store test input",
        status: "pending",
        conversationId: "agent",
      },
    ];
  }
  async function route(key, body) {
    if (key === "POST " + root + "/messages") {
      turns.push(body);
      const stream = new ReadableStream({
        start(controller) {
          const send = (data) => controller.enqueue(events(data));
          if (body.resume) {
            append("assistant", [{ type: "text", text: "All done." }]);
            send({ type: "text_delta", delta: "All done." });
            send({ type: "turn_end", hasPending: false });
            controller.close();
            return;
          }
          if (body.text === "At the cap") {
            send({ type: "spend_blocked", monthlyCapMicros: 2500000, freeTier: true });
            controller.close();
            return;
          }
          append("user", [{ type: "text", text: body.text }]);
          if (body.text === "Show next steps") {
            const first = "## First step";
            const second = "**Second step**";
            const tool = { type: "tool_use", name: "list_projects", id: "read", input: {} };
            append("assistant", [{ type: "text", text: first }, tool]);
            append("user", [
              { type: "tool_result", tool_use_id: tool.id, content: "Found one project" },
            ]);
            send({ type: "text_delta", delta: first });
            send({ type: "tool_use_start", toolUseId: tool.id, name: tool.name });
            send({ type: "tool_executed", toolUseId: tool.id });
            send({ type: "turn_end", hasPending: false });
            send({ type: "text_delta", delta: second });
            release = () => {
              append("assistant", [{ type: "text", text: second }]);
              send({ type: "turn_end", hasPending: false });
              controller.close();
            };
            return;
          }
          send({ type: "text_delta", delta: "## Mid" });
          send({ type: "text_delta", delta: "stream\n\n**Live**" });
          send({ type: "tool_use_start", toolUseId: "query", name: "get_costs" });
          release = () => {
            send({ type: "tool_executed", toolUseId: "query" });
            proposal();
            send({ type: "turn_end", hasPending: true });
            controller.close();
          };
        },
      });
      return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
    }
    if (key === "POST " + root + "/pending/write") {
      const action = history.pendingActions[0];
      if (body.action === "approve") {
        action.status = "executed";
        canvas().spec = action.toolInput.spec;
        canvas().updatedAt = "2026-12-17T00:00:00Z";
      } else action.status = "rejected";
      action.result = action.status;
      return Response.json({ ok: true, allResolved: false });
    }
    if (key === "POST " + root + "/pending/ask/answer") {
      history.pendingActions[1].status = "executed";
      history.pendingActions[1].result = "Team, last 7 days";
      return Response.json({ ok: true, allResolved: false });
    }
    if (key === "POST " + root + "/secret-requests/api") {
      assert.deepEqual(body, { value: "fake-only" });
      history.pendingSecretRequests[0].status = "stored";
      return Response.json({ ok: true, allResolved: true });
    }
  }
  async function replay(evaluate, wait, last) {
    const { field, click, ready, fill, button, has } = require("./web-cards.cjs")(evaluate, wait);
    const text = (label) => wait(has(label), "Missing " + label);
    await click("Build canvas");
    await text("Midstream");
    await text("get_costs");
    await wait(
      "Array.from(document.querySelectorAll('strong,b')).some(x=>x.innerText==='Live')",
      "Markdown not rendered while streaming",
    );
    assert.deepEqual(turns, [{ text: "Build a review" }]);
    release();
    await text("Pending approval");
    await text("Preview proposed");
    await click("Preview proposed");
    await text("Draft overview");
    await text("Show current");
    assert.equal(last("POST /cost-canvases/preview").includeChartData, false);
    await click("Show current");
    await text("This canvas has no blocks");
    await click("Approve");
    await text("Done");
    await text("Draft overview");
    assert.deepEqual(last("POST " + root + "/pending/write"), { action: "approve" });
    assert.equal(turns.length, 1, "Another question is still pending");
    await text("Which view?");
    assert.equal(await evaluate(button("Submit") + ".disabled"), true);
    const choice = (label) => button(label, "document.querySelector('[role=radiogroup]')");
    await fill("other-ask-unit", "Alternate grouping");
    await wait(
      choice("Other") + ".getAttribute('aria-checked')==='true'",
      "Typing did not select Other",
    );
    await evaluate("{const option=" + choice("Team") + "; option.focus(); option.click()}");
    await wait(
      choice("Team") + ".getAttribute('aria-checked')==='true'",
      "Team selection was lost",
    );
    await ready("other-ask-unit", "");
    await fill("answer-ask-range", "last 7 days");
    await click("Submit");
    await text("Answered");
    await text("Team, last 7 days");
    assert.equal(
      await evaluate("!!" + field("answer-ask-range")),
      false,
      "Resolved question remained editable",
    );
    assert.deepEqual(last("POST " + root + "/pending/ask/answer"), {
      answers: [
        { questionId: "unit", optionId: "team" },
        { questionId: "range", text: "last 7 days" },
      ],
    });
    assert.equal(turns.length, 1, "The secret request is still pending");
    await ready("secret-api", "");
    assert.equal(await evaluate(field("secret-api") + ".type"), "password");
    await fill("secret-api", "fake-only");
    await evaluate(
      field("secret-api") +
        '.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))',
    );
    await text("Stored");
    await text("All done.");
    assert.deepEqual(turns, [{ text: "Build a review" }, { resume: true }]);
    assert(!JSON.stringify(history).includes("fake-only"));
    assert.equal(await evaluate(has("fake-only")), false);
    await click("Hide assistant");
    await click("Edit with AI");
    await text("All done.");
    await ready("chat-message-input", "");
    await fill("chat-message-input", "Draft");
    const newline = await evaluate(
      field("chat-message-input") +
        '.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",shiftKey:true,bubbles:true,cancelable:true}))',
    );
    assert.equal(newline, true, "Shift+Enter should leave the composer editable");
    await ready("chat-message-input", "Draft");
    await fill("chat-message-input", "");
    assert.equal(turns.length, 2, "Reopening sent a second prompt");
    await fill("chat-message-input", "   ");
    assert.equal(
      await evaluate(button("Send") + ".disabled"),
      true,
      "Blank prompt was submittable",
    );
    await fill("chat-message-input", "Show next steps");
    await click("Send");
    await text("Second step");
    assert.equal(await evaluate(field("chat-message-input") + ".disabled"), true);
    assert.equal(await evaluate(field("chat-model") + ".disabled"), true);
    const checkOrder = async () => {
      const transcript = await evaluate("document.body.innerText");
      assert.equal(transcript.split("First step").length, 2, "First step missing or duplicated");
      assert.equal(transcript.split("Second step").length, 2, "Second step missing or duplicated");
      assert(transcript.indexOf("First step") < transcript.indexOf("list_projects"));
      assert(transcript.indexOf("list_projects") < transcript.indexOf("Second step"));
    };
    await checkOrder();
    release();
    await ready("chat-message-input", "");
    await ready("chat-model", "claude-sonnet-5-5");
    await checkOrder();
    await fill("chat-message-input", "At the cap");
    await evaluate(
      field("chat-message-input") +
        '.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))',
    );
    await text("Free-tier chat limit reached ($2.50/month)");
    await ready("chat-message-input", "At the cap");
    assert.deepEqual(turns.slice(2), [{ text: "Show next steps" }, { text: "At the cap" }]);
    assert(!JSON.stringify(history).includes("At the cap"), "Rejected message was persisted");
    console.log(
      "Browser live Markdown, proposed canvas, approval, questions, write-only field, resume and reopen passed",
    );
  }
  return { route, replay };
};
