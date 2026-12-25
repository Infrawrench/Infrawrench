const assert = require("node:assert/strict");

module.exports = () => {
  const fixtures = structuredClone(require("./organization.json"));
  const profile = fixtures["/api/profile"];
  profile.identities = [{ provider: "GoogleOAuth" }, { provider: "GitHubOAuth" }];
  profile.emailVerified = false;
  profile.lastSignInAt = "2026-01-02T10:00:00Z";
  const requests = [];
  const failures = [];
  const factors = fixtures["/api/profile/mfa"];
  const sessions = fixtures["/api/profile/sessions"];
  let active = false;
  let deleted = false;
  let blocked = true;
  let challenge = 0;
  let next = 0;
  let reads = 0;
  const firstRead = Promise.withResolvers();

  async function route(req) {
    if (!active) return;
    const path = new URL(req.url).pathname;
    if (!path.startsWith("/api/profile")) return;
    const method = req.method;
    const key = method + " " + path;
    requests.push(key);
    try {
      if (method === "GET") {
        if (path === "/api/profile") {
          reads++;
          if (reads === 1) {
            await firstRead.promise;
            return Response.json({ error: "Unavailable" }, { status: 503 });
          }
          if (reads === 3)
            return Response.json({ message: "Profile reload unavailable" }, { status: 503 });
          if (reads === 5)
            return Response.json({ error: "Email refresh unavailable" }, { status: 503 });
        }
        if (path === "/api/profile/deletion-preview" && blocked) {
          return Response.json({
            blockers: [{ name: "Shared team", memberCount: 3 }],
            organizationsToDelete: [],
          });
        }
        assert.ok(path in fixtures, path);
        return Response.json(fixtures[path]);
      }
      if (key === "PATCH /api/profile") {
        const body = await req.json();
        assert.deepEqual(body, { firstName: "Ada", lastName: "Example-Smith" });
        if (requests.filter((k) => k === key).length === 1)
          return Response.json({ error: "Save rejected" }, { status: 400 });
        Object.assign(profile, body);
        return new Response(null, { status: 204 });
      }
      if (key === "POST /api/profile/send-verification-email") {
        if (requests.filter((k) => k === key).length === 1)
          return Response.json({ error: "Wait before resending" }, { status: 429 });
        return new Response(null, { status: 204 });
      }
      if (key === "POST /api/profile/password-reset")
        return Response.json({ message: "Cannot create reset link" }, { status: 403 });
      if (key === "POST /api/profile/email-change") {
        const { newEmail } = await req.json();
        if (newEmail === "taken@example.test")
          return Response.json({ error: "Address taken" }, { status: 409 });
        assert.ok(["updated@example.test", "verified@example.test"].includes(newEmail));
        return Response.json({ newEmail, expiresAt: "2026-01-06T09:30:00Z" });
      }
      if (key === "POST /api/profile/email-change/confirm") {
        const { code } = await req.json();
        if (code === "000000") return Response.json({ error: "Code rejected" }, { status: 400 });
        profile.emailVerified = true;
        if (code === "012345") {
          profile.email = "updated@example.test";
          return Response.json({ email: profile.email });
        }
        assert.equal(code, "012346");
        profile.email = "verified@example.test";
        return new Response(null, { status: 204 });
      }
      if (method === "DELETE") {
        if (path === "/api/profile") {
          assert.equal(blocked, false);
          deleted = true;
          return new Response(null, { status: 204 });
        }
        const rows = path.includes("/mfa/") ? factors : sessions;
        const index = rows.findIndex((row) => path.endsWith("/" + row.id));
        assert.ok(index >= 0 && !rows[index].current);
        rows.splice(index, 1);
        return new Response(null, { status: 204 });
      }
      if (key === "POST /api/profile/sessions/revoke-others") {
        sessions.splice(1);
        return Response.json({ ok: true });
      }
      if (key === "POST /api/profile/mfa") {
        assert.ok(next < 2, "Enrollment must only run on an explicit click");
        const factorId = "new-" + ++next;
        factors.push({
          id: factorId,
          type: "totp",
          totpUser: "New device",
          createdAt: "2026-01-02T10:00:00Z",
        });
        return Response.json({
          factorId,
          challengeId: "challenge-" + ++challenge,
          secret: "EXAMPLEONLY",
        });
      }
      if (key.endsWith("/challenge"))
        return Response.json({ challengeId: "challenge-" + ++challenge });
      if (key.endsWith("/verify")) {
        const input = await req.json();
        assert.equal(input.challengeId, "challenge-" + challenge);
        if (input.code === "000000") return Response.json({ error: "Try again" }, { status: 400 });
        assert.equal(input.code, "012345");
        return Response.json({ ok: true });
      }
      throw Error(key);
    } catch (error) {
      failures.push(error.message);
      return Response.json({ error: "Unexpected profile request" }, { status: 400 });
    }
  }

  async function replay(evaluate, wait) {
    active = true;
    const { press, check, field } = require("./ui-replay.cjs")(evaluate, "profile");
    await evaluate(
      `[...document.querySelectorAll("button")].findLast(el=>el.innerText.trim()==="Settings").click()`,
    );
    const announcement = (role, text) =>
      wait(
        `[...document.querySelectorAll('[role="${role}"]')].some(el=>el.innerText.trim()===${JSON.stringify(text)})`,
        "Missing " + role + " announcement for " + text,
      );
    try {
      await announcement("status", "Loading…");
      assert.equal(await evaluate('!!document.getElementById("profile-first-name")'), false);
    } finally {
      firstRead.resolve();
    }
    await announcement("alert", "Unavailable");
    assert.equal(await evaluate('!!document.getElementById("profile-first-name")'), false);
    assert.deepEqual(requests, ["GET /api/profile"]);
    await press("Retry");
    await check("overview", "Firefox on Linux", "Unavailable");
    assert.equal(
      await evaluate(`document.querySelector('label[for="profile-first-name"]')?.control?.value`),
      "Ada",
    );
    assert.equal(await evaluate(`document.querySelector('#ui-language')?.options?.length`), 6);
    await check("providers", "Comes from Google / GitHub, where you sign in.");
    await check("connected", "Google, GitHub");
    await press("Resend verification email");
    await check("resend-limited", "Wait before resending");
    await announcement("alert", "Wait before resending");
    await press("Resend verification email");
    await check("resent", "Verification email sent", "Wait before resending");
    await announcement("status", "Verification email sent");
    await press("Change password");
    await check("reset-error", "Cannot create reset link");
    await announcement("alert", "Cannot create reset link");
    await field("profile-last-name", "Example-Smith");
    await press("Save changes");
    await announcement("alert", "Save rejected");
    assert.equal(
      await evaluate('document.getElementById("profile-last-name").value'),
      "Example-Smith",
    );
    await press("Save changes");
    await announcement("alert", "Profile reload unavailable");
    assert.equal(
      await evaluate('document.getElementById("profile-last-name").value'),
      "Example-Smith",
    );
    await press("Save changes");
    await announcement("status", "Saved");
    assert.equal(
      await evaluate('document.body.innerText.includes("Profile reload unavailable")'),
      false,
    );
    assert.equal(reads, 4);
    await field("profile-first-name", "Unsaved draft");
    await press("Change email");
    await check("warning", "You sign in with a connected account.");
    await field("New email address", "taken@example.test");
    await press("Send confirmation code");
    await check("taken", "Address taken");
    await announcement("alert", "Address taken");
    await field("New email address", "updated@example.test");
    await press("Send confirmation code");
    await check("pending", "Enter the code we sent to updated@example.test", "Address taken");
    await field("Confirmation code", "000000");
    await press("Confirm new email");
    await check("wrong-code", "Code rejected");
    await announcement("alert", "Code rejected");
    await press("Use a different address");
    await check("reset", "New email address", "Code rejected");
    await press("Send confirmation code");
    await check("again", "Confirmation code");
    assert.equal(await evaluate('document.getElementById("change-email-code").value'), "");
    await field("Confirmation code", "01 2 345");
    await wait(
      'document.getElementById("change-email-code").value==="012345"',
      "Confirmation code spacing",
    );
    await press("Confirm new email");
    await check("confirmed", "updated@example.test", "Change email address");
    await announcement("alert", "Email refresh unavailable");
    await check("verified-address", "Verified", "Resend verification email");
    assert.equal(
      await evaluate('document.getElementById("profile-first-name").value'),
      "Unsaved draft",
    );
    await press("Change email");
    await field("New email address", "verified@example.test");
    await press("Send confirmation code");
    await check("next-code", "Enter the code we sent to verified@example.test");
    await field("Confirmation code", "012346");
    await press("Confirm new email");
    await check("confirmed-again", "verified@example.test", "Change email address");
    await check("blocked", "Shared team", "Email refresh unavailable");
    assert.equal(reads, 6);
    assert.equal(requests.filter((k) => k === "GET /api/profile/sessions").length, 1);
    assert.equal(
      await evaluate('document.getElementById("profile-first-name").value'),
      "Unsaved draft",
      "Changing email must not discard an unsaved first name",
    );
    const disabled = `[...document.querySelectorAll("button")].findLast(b=>b.innerText.trim()==="Delete account")?.disabled`;
    assert.ok(await evaluate(disabled));
    assert.equal(
      await evaluate(
        `document.querySelectorAll('button').length>0 && document.body.innerText.includes("This device")`,
      ),
      true,
    );
    await press("Sign out");
    await check("single", "This device", "Firefox on Linux");
    assert.ok(requests.includes("DELETE /api/profile/sessions/other"));
    sessions.push({
      id: "more",
      current: false,
      userAgent: "Safari/13 (iPad)",
      authMethod: "password",
      createdAt: "2026-01-03T12:15:00Z",
    });
    await press("Remove");
    await check("removed", "No authenticator apps yet.");
    await check("loaded", "Safari on iOS");
    await press("Sign out other sessions");
    await check("others", "This device", "Safari on iOS");
    assert.ok(requests.includes("POST /api/profile/sessions/revoke-others"));
    await press("Add authenticator app");
    await check("enroll", "Six-digit code");
    await press("Close");
    await check("cancelled", "Active sessions", "Six-digit code");
    assert.equal(factors.length, 0);
    assert.ok(requests.includes("DELETE /api/profile/mfa/new-1"));

    await press("Add authenticator app");
    await check("second", "Six-digit code");
    await field("totp-code", "000000");
    await press("Turn on two-factor");
    await check("retry", "Try again");
    assert.ok(requests.includes("POST /api/profile/mfa/new-2/challenge"));
    await field("totp-code", "0a1b2c3d4e5f6");
    await wait(`document.getElementById("totp-code").value==="012345"`, "Code normalization");
    blocked = false;
    await press("Turn on two-factor");
    await check("verified", "New device", "Six-digit code");
    assert.equal(factors.length, 1);
    assert.ok(!requests.includes("DELETE /api/profile/mfa/new-2"));
    assert.equal(await evaluate(`JSON.stringify(localStorage).includes("EXAMPLEONLY")`), false);
    await press("Delete account");
    await field("confirm-delete-input", "updated@example.test");
    assert.ok(await evaluate(disabled), "The previously confirmed address is no longer current");
    await field("confirm-delete-input", "verified@example.test ");
    assert.ok(await evaluate(disabled));
    assert.equal(deleted, false);
    await field("confirm-delete-input", "verified@example.test");
    assert.equal(await evaluate(disabled), false);
    await press("Cancel");
    assert.equal(deleted, false);
    assert.deepEqual(failures, []);
    await press("Home");
    active = false;
    console.log(
      "Browser profile retry, draft preservation, session revocation, enrollment, challenge renewal and exact confirmation passed",
    );
  }
  return { route, replay };
};
