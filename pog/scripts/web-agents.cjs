const assert = require("node:assert/strict");

module.exports = () => {
  const credentials = require("./web-agent-credentials.cjs")();
  const data = structuredClone(require("./tools.json"));
  const writes = [];
  const prefix = "/api/org/green";
  let active = false,
    saveFails = true,
    refreshFails = false,
    repoReads = 0;
  async function route(req) {
    if (!active) return credentials.route(req);
    const url = new URL(req.url);
    if (!url.pathname.startsWith(prefix + "/")) return;
    const path = url.pathname.slice(prefix.length);
    if (
      !path.startsWith("/agents/") &&
      ![
        "/github/status",
        "/github/repos",
        "/resources/ssh-install/accounts",
        "/github/install-url",
      ].includes(path)
    )
      return;
    if (req.method === "GET") {
      if (path === "/github/install-url") return Response.json({ url: "file:///invalid" });
      if (path === "/github/status") return Response.json({ configured: true });
      if (path === "/github/repos") {
        repoReads++;
        if (refreshFails)
          return Response.json({ error: "Temporarily unavailable" }, { status: 503 });
      }
      if (data[path]) return Response.json(data[path]);
      return Response.json({ error: "Unexpected read " + path }, { status: 400 });
    }
    const body = await req.json().catch(() => null);
    writes.push({ method: req.method, path, body });
    if (path === "/agents/settings" && req.method === "PUT") {
      if (saveFails) {
        saveFails = false;
        return Response.json({ error: "Save denied" }, { status: 403 });
      }
      data[path] = body;
      return Response.json(body);
    }
    if (path === "/agents/sessions" && req.method === "POST") {
      const row = {
        ...data[path][0],
        ...body.settings,
        projectName: body.projectName,
        repo: body.repo,
        id: "new-vm",
        vmResourceId: "created",
      };
      data[path].unshift(row);
      return Response.json(row);
    }
    if (path.startsWith("/agents/sessions/") && req.method === "DELETE") {
      data["/agents/sessions"] = data["/agents/sessions"].filter(
        (row) => row.id !== path.split("/").at(-1),
      );
      return Response.json({ ok: true });
    }
    if (path.endsWith("/open")) return Response.json({ error: "No SSH access" }, { status: 403 });
    if (data[req.method + " " + path]) return Response.json(data[req.method + " " + path]);
    return Response.json({ error: "Unexpected write " + path }, { status: 400 });
  }

  async function replay(evaluate, wait) {
    const { button, click, ready } = require("./web-cards.cjs")(evaluate, wait);
    const { run, press, field, check } = require("./ui-replay.cjs")(evaluate, "agents");
    const idle = () =>
      wait(
        "!document.querySelector('[role=dialog]')&&!!document.getElementById('agent-name')",
        "Session list",
      );
    const enabled = (label) =>
      wait("(" + button(label) + ")?.disabled===false", label + " enabled");
    const submitBlocked = async () =>
      assert.equal(await evaluate(button("Save policy") + ".disabled"), true);
    const open = () => press("AW", true);
    active = true;
    if (!(await evaluate("!!" + button("Agents")))) await click("Automation");
    await click("Agents");
    await check("list", "Retry setup", "Retired");
    assert.equal(await evaluate(button("Local folder") + ".disabled"), true);
    await field("agent-name", "  Fix checkout  ");
    await field("Repository", "example/checkout");
    // Refocusing the host should refresh a changed installation. Form focus
    // alone must not reload the list, and a failed refresh keeps the draft.
    const refocus = () => run(() => window.dispatchEvent(new Event("focus")));
    const before = repoReads;
    await run(() => document.getElementById("agent-name").focus());
    assert.equal(repoReads, before);
    refreshFails = true;
    await refocus();
    for (let i = 0; i < 30 && repoReads === before; i++)
      await new Promise((r) => setTimeout(r, 50));
    assert.equal(repoReads, before + 1);
    await evaluate("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))");
    assert.equal(
      await evaluate("document.getElementById('agent-repo-select')?.value"),
      "example/checkout",
    );
    refreshFails = false;
    data["/github/repos"].repos.push({
      installationId: 17,
      id: 315,
      fullName: "example/added",
      defaultBranch: "main",
    });
    await refocus();
    await wait(
      "!!document.querySelector('#agent-repo-select option[value=\"example/added\"]')",
      "New GitHub repository on focus",
    );
    assert.equal(repoReads, before + 2);
    assert.equal(
      await evaluate("document.getElementById('agent-repo-select').value"),
      "example/checkout",
    );
    assert.equal(await evaluate("document.getElementById('agent-name').value"), "  Fix checkout  ");
    await press("Create");
    await check("added", "Fix checkout");
    assert.equal(writes.at(-1).body.repo, "https://github.com/example/checkout.git");
    assert.equal(writes.at(-1).body.workspaceName, "checkout");
    await press("Delete");
    await check("confirm", "This destroys its VM");
    await press("Cancel");
    assert.equal(writes.length, 1);
    await press("Delete");
    await press("Delete");
    await check("deleted", "Invoice retry", "Fix checkout");
    assert.equal(writes.at(-1).method, "DELETE");
    await field("Repository", "custom");
    await field("Repository Git URL", "https://git.example.com/infra.git");
    await press("Retry setup");
    await check("retry", "No SSH access");
    assert.equal(writes.at(-1).path, "/agents/sessions/agent-4/open");
    await press("Reconcile");
    await check("reconcile", "Fetched agent/retry.");
    await open();
    await check("defaults", "Save defaults");
    const options = await run(() =>
      [...document.querySelectorAll("#agent-defaults button[role=option]")].map((button) => ({
        label: button.getAttribute("aria-label"),
        text: button.innerText.trim().replace(/\s+/g, " "),
      })),
    );
    assert.ok(options.length >= 3);
    for (const { label, text } of options) {
      assert.ok(label && label.trim(), "Missing option name for " + text);
      assert.equal(label.trim().replace(/\s+/g, " "), text);
    }
    await field("Disk size in GB", "250");
    await check("disk", "250 GB");
    await press("Claude Code");
    await press("T3 Code");
    await check("server", "Add policy");
    assert.equal(await evaluate("!!document.getElementById('agent-repo')"), false);
    await field("Search services", "absent");
    await check("filtered", "No matches");
    await field("Search services", "");
    await press("Company", true);
    await check("service", "T3 Code access");
    await press("Tailscale");
    await check("access", "MagicDNS");
    await press("Company", true);
    await check("detach", "None attached", "MagicDNS");
    await press("Add policy");
    await check("policy", "Name the organization users see.");
    assert.equal(await run(() => document.getElementById("policy-connect").disabled), true);
    await field("Example Corp", "Ocean Farm");
    await field("Broadest permission mode", "auto-accept-edits");
    await field("Allow every provider");
    await field("driver-claudeAgent");
    await check("blocked", "does not allow the provider");
    await field("driver-claudeAgent");
    await field("Pin settings for a provider", "codex");
    await field("Binary path", "/opt/codex");
    await press("Add environment variable");
    await field("Variable name", "GATEWAY_URL");
    await field("Variable value", "https://example.test");
    await field("Add a setting", "enableAgentBrowserAccess");
    await field("policy-setting-0", "true");
    await field("Add a setting", "__custom");
    await field("Setting path", "custom.preview");
    await field("Setting value (JSON)", "[");
    await check("invalid", "Enter the value as JSON");
    await field("Setting value (JSON)", "42");
    await field("Updates", "off");
    await press("JSON");
    await wait("!!document.getElementById('agent-policy-json')", "Show JSON");
    const encoded = await run(() => document.getElementById("agent-policy-json").value);
    const policy = JSON.parse(encoded);
    assert.equal(policy.organization, "Ocean Farm");
    assert.equal(policy.settings["enableAgentBrowserAccess"].value, true);
    assert.equal(policy.settings["custom.preview"].value, 42);
    assert.equal(policy.limits.providers.instances.codex.binaryPath, "/opt/codex");
    await field("Policy JSON", "{");
    await check("invalid", "This is not valid JSON.");
    await press("Form");
    await check("invalid", "Fix the JSON");
    await submitBlocked();
    await field("Policy JSON", encoded);
    await press("Form");
    await ready("policy-organization", "Ocean Farm");
    await submitBlocked();
    await field("At their next restart");
    await enabled("Save policy");
    await press("Save policy");
    await check("failed", "Save denied");
    await press("Save policy");
    await idle();
    await check("rollout", "Applied and restarted");
    assert.equal(writes.at(-1).body.restart, false);
    const saved = data["/agents/settings"];
    assert.equal(saved.tool, "claude-code");
    assert.equal(saved.t3Access, "t3-connect");
    assert.equal(saved.fields.diskGb, "250");
    assert.deepEqual(saved.t3Policy, policy);
    await open();
    await press("Edit");
    await check("reopen", "Name shown to users");
    await field("Now, restarting T3 Code");
    await press("Remove policy");
    await press("Keep policy");
    await press("Remove policy");
    await press("Remove policy");
    await idle();
    await check("removed", "Applied and restarted");
    assert.equal(data["/agents/settings"].t3Policy, null);
    assert.equal(writes.at(-1).body.restart, true);
    await open();
    await press("Nibblets");
    await press("Save defaults");
    await check("saved", "Agent defaults saved", "Save defaults");
    await field("Server name", "Fleet");
    await field("Link to this organization");
    await press("Create");
    await check("nibblets", "Fleet");
    const create = writes.at(-1).body;
    assert.equal(create.workspaceName, "nibblets");
    assert.equal(create.repo, "");
    assert.equal(create.nibbletsLink, undefined);
    await field("Link to this organization");
    await check("scopes", "Resources (read)");
    await field("Server name", "Linked");
    await press("Create");
    await check("linked", "Linked\n");
    assert.ok(writes.at(-1).body.nibbletsLink.scopes.includes("resources:read"));
    await press("Restart T3 Code");
    await check("restart", "Applied and restarted");
    assert.deepEqual(writes.at(-1).body, { sessionId: "agent-2", restart: true });
    active = false;
    await credentials.replay(evaluate);
    console.log(
      "Browser Agents defaults, policy edits, validation, rollouts, permissions and VM actions passed",
    );
  }
  return { route, replay };
};
