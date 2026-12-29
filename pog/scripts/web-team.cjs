const assert = require("node:assert/strict");
const draft = require("./team-replay.cjs");

module.exports = () => {
  const data = structuredClone(require("./organization.json"));
  const checklist = structuredClone(require("./tools.json")["/offboardings/off-1"]);
  const writes = [];
  const unexpected = [];
  let active = false;
  let invitationsOffline = true;
  let catalog = "";
  let defaultsPending;
  let defaultsDenied = false;
  let rejectRevoke = true;
  let rejectAssignment = true;
  let rejectRemoval = true;
  let rejectDefault = true;
  let rejectEdit = true;
  let rejectStart = true;
  const invitations = (data["/team/invitations"] = [
    { id: "accepted", acceptedAt: "2026-01-01", email: "accepted@example.test" },
  ]);
  const members = data["/team/members"];
  const roles = data["/team/roles"];
  const reviewer = roles.find((r) => r.id === "role-reviewer");
  const fail = (status, error, details = {}) => Response.json({ error, ...details }, { status });
  const done = () => new Response(null, { status: 204 });

  async function route(req) {
    if (!active) return;
    const path = new URL(req.url).pathname.replace(/^\/api\/org\/green/, "");
    const method = req.method;
    const key = method + " " + path;
    if (method === "GET") {
      if (invitationsOffline && path === "/team/invitations") {
        invitationsOffline = false;
        return fail(503, "Could not load invitations");
      }
      if (catalog === "offline" && path === "/team/permissions")
        return Response.json({ message: "Role permissions unavailable" }, { status: 503 });
      if (catalog === "partial" && path === "/team/roles")
        return Response.json([{ ...reviewer, permissions: null }]);
      if (catalog === "no-dashboards" && path === "/dashboards/role-defaults") {
        defaultsPending = Promise.withResolvers();
        await defaultsPending.promise;
        defaultsDenied = true;
        return fail(403, "No dashboard access");
      }
      if (path === "/offboardings/off-1") return Response.json(checklist);
      if (path in data) return Response.json(data[path]);
      return;
    }
    if (!/^\/(team|dashboards\/role-defaults|offboardings)\b/.test(path)) return;
    const body = method === "DELETE" ? null : await req.json();
    writes.push({ method, path, body });
    switch (key) {
      case "POST /team/invitations":
        if (body.email === "upgrade@example.test") return fail(402, "Plan required");
        if (body.email === "prepaid@example.test")
          return fail(409, "Limit", {
            code: "seat_limit_reached",
            seatCount: 2,
            canAddSeat: false,
          });
        if (!body.addSeat)
          return fail(409, "Limit", { code: "seat_limit_reached", seatCount: 2, canAddSeat: true });
        invitations.push({
          id: "pending/2",
          email: body.email,
          roleName: reviewer.name,
          expiresAt: "2026-01-03T12:00:00Z",
          acceptedAt: null,
        });
        return Response.json({ ok: true });
      case "DELETE /team/invitations/pending%2F2":
        if (rejectRevoke) {
          rejectRevoke = false;
          return fail(503, "Invitation revocation unavailable");
        }
        invitations.pop();
        return done();
      case "PATCH /team/members/other/role":
        if (rejectAssignment) {
          rejectAssignment = false;
          return fail(403, "Role change denied");
        }
        members[1].roleId = body.roleId;
        members[1].roleName = "Member";
        return done();
      case "DELETE /team/members/other":
        if (rejectRemoval) {
          rejectRemoval = false;
          return fail(409, "Member removal denied");
        }
        members.splice(1, 1);
        return done();
      case "POST /offboardings":
        if (rejectStart) {
          rejectStart = false;
          return fail(403, "Offboarding denied");
        }
        return Response.json({ offboarding: checklist });
      case "PUT /dashboards/role-defaults/role-owner":
        if (rejectDefault) {
          rejectDefault = false;
          return fail(403, "Cannot see this dashboard");
        }
        return done();
      case "DELETE /dashboards/role-defaults/role-owner":
        return done();
      case "PATCH /team/roles/role-reviewer":
        if (rejectEdit) {
          rejectEdit = false;
          return fail(403, "Permission denied");
        }
        Object.assign(reviewer, body);
        return Response.json(reviewer);
      case "POST /team/roles":
        roles.push({ ...body, id: "created", isSystem: false, systemKey: null });
        return Response.json(roles.at(-1));
      case "DELETE /team/roles/role-reviewer":
        return fail(409, "Role is assigned to one or more members.");
      case "DELETE /team/roles/created":
        roles.pop();
        return done();
      default:
        unexpected.push(key);
        return fail(400, "Unexpected team change");
    }
  }

  async function replay(evaluate, waitFor, debug) {
    const { atSize, pointerTarget } = require("./web-input.cjs")(evaluate, debug);
    const { press, check, field, run, wait } = require("./ui-replay.cjs")(evaluate, "team");
    const value = (id) => run((id) => document.getElementById(id)?.value, id);
    const announced = (message) =>
      waitFor(
        `[...document.querySelectorAll('[role="alert"]')].some(el=>el.innerText.trim()===${JSON.stringify(message)})`,
        "Missing role alert " + message,
      );
    const latest = (method, path, body = null) =>
      assert.deepEqual(writes.at(-1), { method, path, body });
    const roleAction = (label) =>
      run(
        (label) =>
          [...document.querySelectorAll("button")]
            .filter((b) => b.innerText.trim() === label)
            .at(-1)
            .click(),
        label,
      );
    active = true;
    try {
      await evaluate(
        '[...document.querySelectorAll("button")].findLast(el=>el.innerText.trim()==="Settings").click()',
      );
      await waitFor('document.body.innerText.includes("Break-glass Access")', "Settings");
      await press("Team");
      await draft(evaluate, "settings-team");
      await check("invite-error", "Could not load invitations");
      await announced("Could not load invitations");
      await press("Retry");
      await check("invite-retry", "Members (2)", "Could not load invitations");
      assert.equal(await value("team-invite-email"), "lee@example.test");
      assert.equal(await value("team-invite-role"), "role-reviewer");
      assert.equal(writes.length, 0);
      await check("no-accepted", "Members (2)", "accepted@example.test");
      await field("Invite email address", "upgrade@example.test");
      await press("Invite");
      await check("plan", "Upgrade to Pro");
      await field("Invite email address", "prepaid@example.test");
      await press("Invite");
      await check("capacity", "All 2 prepaid seats", "Add seat and invite");
      await field("Invite email address", "lee@example.test");
      await press("Invite");
      await check("offer", "$50/month");
      const invite = { email: "lee@example.test", roleId: "role-reviewer" };
      latest("POST", "/team/invitations", invite);
      await press("Cancel");
      assert.equal(writes.length, 3);
      await press("Invite");
      await check("retry", "Add seat and invite");
      await press("Add seat and invite");
      await check("invited", "Pending invitations (1)", "accepted@example.test");
      latest("POST", "/team/invitations", { ...invite, addSeat: true });
      assert.equal(await value("team-invite-email"), "");
      assert.equal(await value("team-invite-role"), "role-reviewer");
      await press("Revoke");
      await announced("Invitation revocation unavailable");
      await check("revocation-failed", "Pending invitations (1)");
      await press("Revoke");
      await check("revoked", "Members (2)", "Pending invitations");
      latest("DELETE", "/team/invitations/pending%2F2");
      await atSize(805, 675, async () => {
        const role = 'document.getElementById("team-role-other")';
        await evaluate(role + '.scrollIntoView({block:"center"})');
        await pointerTarget(role, "Member role beside offboarding actions");
      });
      await field("Role for sam@example.test", "role-member");
      await announced("Role change denied");
      assert.equal(await value("team-role-other"), "role-reviewer");
      await field("Role for sam@example.test", "role-member");
      await wait(
        "Changed role",
        async () =>
          members[1].roleId === "role-member" && (await value("team-role-other")) === "role-member",
      );
      latest("PATCH", "/team/members/other/role", { roleId: "role-member" });
      await press("Remove");
      await check("remove", "Remove member");
      const before = writes.length;
      await press("Cancel");
      assert.equal(writes.length, before);
      await press("Remove");
      await press("Remove member");
      await announced("Member removal denied");
      await check("removal-failed", "Sam Example", "Remove member");
      await press("Remove");
      await press("Remove member");
      await check("removed", "Members (1)", "Sam Example");
      latest("DELETE", "/team/members/other");
      const beforeReads = writes.length;
      catalog = "offline";
      await press("Roles");
      await check("roles-error", "Role permissions unavailable", "New role");
      await announced("Role permissions unavailable");
      catalog = "partial";
      await press("Retry");
      await check("partial-role", "Couldn’t load roles.", "Edit");
      await announced("Couldn’t load roles.");
      catalog = "no-dashboards";
      await press("Retry");
      await check("roles-without-defaults", "Reviewer", "Default dashboard");
      await wait("Optional dashboard request", () => defaultsPending);
      await press("Edit");
      await field("role-name", "Temporary role draft");
      defaultsPending.resolve();
      await wait("Dashboard request resolved", () => defaultsDenied);
      await check("roles-access", "Wildcard or custom permission", "No dashboard access");
      assert.equal(await value("role-name"), "Temporary role draft");
      await press("Cancel");
      await check("roles-available", "New role", "Default dashboard");
      assert.equal(writes.length, beforeReads);
      await press("Team");
      await check("back-to-team", "Members (1)");
      catalog = "";
      await press("Roles");
      await draft(evaluate, "settings-roles");
      const owner = "role-default-dashboard-role-owner";
      await field(owner, "ops");
      await check("rejected-default", "Cannot see this dashboard");
      await announced("Cannot see this dashboard");
      assert.equal(await value(owner), "");
      await field(owner, "ops");
      await check("new-default", "Reviewer", "Cannot see this dashboard");
      latest("PUT", "/dashboards/role-defaults/role-owner", { dashboardId: "ops" });
      assert.equal(await value(owner), "ops");
      await field(owner, "");
      latest("DELETE", "/dashboards/role-defaults/role-owner");
      await press("Delete");
      await check("confirm", 'Delete the role "Reviewer"? This cannot be undone.');
      assert.equal(await run(() => document.activeElement?.innerText), "Cancel");
      await press("Cancel");
      latest("DELETE", "/dashboards/role-defaults/role-owner");
      await press("Delete");
      await press("Delete");
      await check("in-use", "Role is assigned");
      await announced("Role is assigned to one or more members.");
      await press("Cancel");
      await press("Edit");
      await field("role-name", "  Auditors  ");
      await field("role-description", "  Review logs  ");
      await field("role-extra-permission", " logs:* ");
      await press("Add");
      await press("Save");
      await check("save-error", "Permission denied");
      await announced("Permission denied");
      assert.equal(await value("role-name"), "  Auditors  ");
      await press("Save");
      await check("saved", "Auditors", "Permission denied");
      latest("PATCH", "/team/roles/role-reviewer", {
        name: "Auditors",
        description: "Review logs",
        permissions: ["accounts:read", "resources:read", "logs:*"],
      });
      await press("New role");
      await field("role-name", " ");
      await press("Save");
      await check("invalid", "Name is required");
      await announced("Name is required");
      await field("role-name", " New role test ");
      await press("Save");
      await check("created", "New role test", "Name is required");
      latest("POST", "/team/roles", { name: "New role test", description: null, permissions: [] });
      await roleAction("Delete");
      await check("new-role-delete", "This cannot be undone");
      await press("Delete");
      await check("deleted", "Auditors", "New role test");
      latest("DELETE", "/team/roles/created");
      await press("Team");
      await check("team", "Members (1)");
      await press("Start offboarding");
      await check("denied", "Offboarding denied");
      await press("Start offboarding");
      await check("checklist", "Team membership");
      latest("POST", "/offboardings", { email: "ada@example.test" });
      assert.deepEqual(unexpected, []);
      await press("Home");
      console.log(
        "Browser Team and Roles drafts, catalog retries, invited seats, defaults, protected actions and offboarding passed",
      );
    } finally {
      defaultsPending?.resolve();
      active = false;
    }
  }
  return { route, replay };
};
