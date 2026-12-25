const assert = require("node:assert/strict");

module.exports = () => {
  const org = require("./organization.json");
  const links = [
    {
      id: "platform/a",
      platform: "example",
      label: "Example",
      effectiveScopes: ["accounts:read", "resources:read"],
      providers: [{ id: "aws", displayName: "AWS" }],
    },
    { id: "revoked", label: "Removed platform", revokedAt: "2026-01-01" },
  ];
  const agents = [
    {
      id: "agent/a",
      label: "Reports",
      linkId: "platform/a",
      scopes: ["accounts:read", "resources:read"],
      providers: [],
    },
    { id: "agent/b", label: "Review" },
    { id: "agent/c", label: "Removed agent", linkId: "platform/a", revokedAt: "2026-01-01" },
    { id: "agent/d", label: "Historical registration", revokedAt: "2026-01-01" },
  ];
  const writes = [];
  let active = false;
  let failRead = true;
  let failure = "Could not save registration";
  let release;

  async function route(req) {
    if (!active) return;
    const path = new URL(req.url).pathname.replace(/^\/api\/org\/green/, "");
    const method = req.method;
    if (method === "GET") {
      if (path === "/agent-registrations") return Response.json(agents);
      if (path === "/agent-links") {
        if (failRead) {
          failRead = false;
          return Response.json({ error: "Platform list is unavailable" }, { status: 503 });
        }
        return Response.json(links);
      }
      if (path in org) return Response.json(org[path]);
      return;
    }
    if (!/^\/agent-(registrations|links)\//.test(path)) return;
    const body = method === "PATCH" ? await req.json() : null;
    writes.push({ method, path, body });
    if (method === "PATCH" && path === "/agent-registrations/agent%2Fa") {
      if (failure) {
        const error = failure;
        failure = "";
        await new Promise((resolve) => {
          release = resolve;
        });
        return Response.json({ error }, { status: 409 });
      }
      Object.assign(agents[0], body);
      return Response.json(agents[0]);
    }
    if (method === "DELETE") {
      const items = path.startsWith("/agent-links/") ? links : agents;
      const target = items.find((row) => encodeURIComponent(row.id) === path.split("/").at(-1));
      if (target && !target.revokedAt) {
        target.revokedAt = "2026-12-01";
        return new Response(null, { status: 204 });
      }
    }
    return Response.json({ error: "Unexpected credential mutation" }, { status: 400 });
  }

  async function replay(evaluate) {
    const { run, press, field, check, wait, delay } = require("./ui-replay.cjs")(
      evaluate,
      "agent-credentials",
    );
    const state = (id) =>
      run((id) => {
        const el = document.getElementById(id);
        return el && { checked: el.checked, disabled: el.disabled };
      }, id);
    const revoke = (index) =>
      run(
        (index) =>
          [...document.querySelectorAll("button")]
            .filter((b) => b.innerText.trim() === "Revoke")
            [index].click(),
        index,
      );
    const resume = () => {
      release?.();
      release = undefined;
    };
    active = true;
    try {
      await press("Linked to this organization");
      await check("error", "Platform list is unavailable");
      await press("Retry");
      await check("loaded", "Edit scopes", "Removed platform");
      await check("history", "Historical registration", "Removed agent");
      await press("Edit scopes");
      await check("edit", "Scopes for Reports");
      await field("agent-provider-aws");
      assert.equal(await state("agent-scope-accounts:read"), null);
      assert.deepEqual(await state("agent-scope-resources:read"), {
        checked: true,
        disabled: false,
      });
      await field("agent-provider-aws");
      assert.deepEqual(await state("agent-scope-accounts:read"), {
        checked: true,
        disabled: false,
      });
      await field("agent-scope-resources:read");
      await press("Cancel");
      await check("cancelled", "Edit scopes", "Scopes for Reports");
      assert.equal(writes.length, 0);

      await press("Edit scopes");
      await field("AWS");
      await press("Save");
      await wait("Saving registration", () => !!release);
      await check("busy", "Saving…");
      assert.deepEqual(await state("agent-provider-aws"), { checked: true, disabled: true });
      assert.deepEqual(await state("agent-scope-resources:read"), {
        checked: true,
        disabled: true,
      });
      resume();
      await check("denied", "Could not save registration");
      assert.deepEqual(await state("agent-provider-aws"), { checked: true, disabled: false });
      await press("Save");
      await check("saved", "Only: AWS", "Could not save registration");
      const patch = {
        method: "PATCH",
        path: "/agent-registrations/agent%2Fa",
        body: { scopes: ["resources:read"], providers: ["aws"] },
      };
      assert.deepEqual(writes, [patch, patch]);

      failure = "Stale visit";
      await press("Edit scopes");
      await field("agent-provider-aws");
      await press("Save");
      await wait("Held registration", () => !!release);
      await press("Roles");
      await check("departed", "New role", "Scopes for Reports");
      await press("Agent Credentials");
      await check("returned", "Only: AWS");
      await press("Edit scopes");
      resume();
      await delay(220);
      await check("stale", "Scopes for Reports", "Stale visit");
      assert.deepEqual(await state("agent-provider-aws"), { checked: true, disabled: false });
      await press("Cancel");
      await revoke(1);
      await check("agent", "This platform has not made any agents yet.");
      await revoke(0);
      await check("platform", "No platforms are connected.");
      await revoke(0);
      await check("registration", "Historical registration", "unclaimed");
      assert.deepEqual(
        writes.slice(3).map((w) => w.path),
        [
          "/agent-registrations/agent%2Fa",
          "/agent-links/platform%2Fa",
          "/agent-registrations/agent%2Fb",
        ],
      );
      assert.ok(writes.slice(3).every((w) => w.method === "DELETE"));
      await press("Home");
      console.log(
        "Browser Agent Credentials catalog, scoped edits, retries, stale visits and revocation passed",
      );
    } finally {
      resume();
      active = false;
    }
  }
  return { route, replay };
};
