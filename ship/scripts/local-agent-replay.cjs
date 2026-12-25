const assert = require("node:assert/strict");

// Act only after the in-memory renderer transport is present. The disposable
// renderer contains neither a provisioner nor a real local Agents RPC client.
module.exports = async function localAgents(evaluate, capture) {
  const { run, wait, press, field, check } = require("./ui-replay.cjs")(
    evaluate,
    "local-agents",
    capture,
  );
  const isolated = await run(
    () =>
      sessionStorage.getItem("fixture-local-agents") === "local-agents" &&
      Array.isArray(window.__localAgentFixture?.sessions) &&
      window.__localAgentFixture.created.length === 0 &&
      window.__localAgentFixture.deleted.length === 0,
  );
  assert.equal(isolated, true, "Missing isolated local agent renderer");
  await wait(
    "Empty Agents",
    (text) => text.includes("No agent VMs yet.") && text.includes("Test cloud"),
  );
  const blocked = () =>
    run(
      () =>
        [...document.querySelectorAll("button")].find((b) => b.innerText === "Create")?.disabled,
    );
  assert.equal(await blocked(), true);
  await field("Agent name", "Local review");
  assert.equal(await blocked(), true);
  await field("Repository Git URL", "https://example.invalid/demo.git");
  assert.equal(await blocked(), false);
  await check("start", "Test cloud");
  await press("Create");
  await check("ready", "Local review", "No agent VMs yet.");
  assert.equal(await blocked(), true);
  const request = await run(() => {
    const state = window.__localAgentFixture;
    return {
      count: state.created.length,
      repo: state.created[0].repo,
      id: state.sessions[0].id,
      status: state.sessions[0].status,
    };
  });
  assert.equal(request.count, 1);
  assert.equal(request.repo, "https://example.invalid/demo.git");
  assert.equal(request.status, "up");
  await run(() => {
    const state = window.__localAgentFixture;
    state.confirm = window.confirm;
    state.prompts = [];
    window.confirm = (text) => {
      state.prompts.push(text);
      return state.prompts.length === 2;
    };
  });
  try {
    await press("Delete");
    const first = await run(() => ({
      prompts: window.__localAgentFixture.prompts,
      deleted: window.__localAgentFixture.deleted,
    }));
    assert.deepEqual(first.deleted, []);
    assert.equal(first.prompts.length, 1);
    assert.ok(first.prompts[0].includes('Delete agent "Local review"?'));
    await check("cancelled", "Local review", "No agent VMs yet.");
    await press("Delete");
    await check("empty", "No agent VMs yet.", "Local review");
    const second = await run(() => ({
      prompts: window.__localAgentFixture.prompts,
      deleted: window.__localAgentFixture.deleted,
    }));
    assert.deepEqual(second.prompts, [first.prompts[0], first.prompts[0]]);
    assert.deepEqual(second.deleted, [request.id]);
    return {
      kind: "confirm",
      prompt: first.prompts[0],
      outcomes: [
        { confirmed: false, deleteRequests: first.deleted.length },
        { confirmed: true, deleteRequests: second.deleted.length },
      ],
    };
  } finally {
    await evaluate(
      "window.confirm=window.__localAgentFixture.confirm;delete window.__localAgentFixture.confirm",
    );
  }
};
