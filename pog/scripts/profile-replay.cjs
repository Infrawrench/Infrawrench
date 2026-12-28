const assert = require("node:assert/strict");
const uiReplay = require("./ui-replay.cjs");

// The renderer builds each request. The synthetic transport is scoped to
// this page and never delivers a real email or changes an account.
module.exports = async function profile(evaluate, capture) {
  const { run, wait, press, field, check } = uiReplay(evaluate, "profile", capture);
  assert.equal(await evaluate("window.__comparisonSettings === true"), true);
  await run((user) => {
    window.__profileFixture = { offline: true, writes: [] };
    window.__organizationReplay = (method, path, body) => {
      if (path !== "/api/profile" && path !== "/api/profile/email-change") return;
      const fixture = window.__profileFixture;
      if (method === "GET" && path === "/api/profile") {
        if (fixture.offline) throw Error("Unavailable");
        return structuredClone(user);
      }
      fixture.writes.push({ method, path, body });
      if (method === "PATCH" && path === "/api/profile") {
        Object.assign(user, body);
        return structuredClone(user);
      }
      if (method === "POST" && path === "/api/profile/email-change")
        return { newEmail: body.newEmail, expiresAt: "2026-12-15T12:00:00Z" };
      throw Error("Unexpected profile request");
    };
  }, require("./organization.json")["/api/profile"]);
  const reload = async () => {
    await press("Apps");
    await wait("Apps opened", (t) => t.includes("An app that is off"));
    if (await evaluate("window.__profileFixture.offline")) {
      await check("apps", "Automation");
    }
    await press("General");
  };
  const change = async (last) => {
    await field("profile-last-name", last);
    await press("Save changes");
    await wait("Profile save", (t) => t.includes("Saved"));
    assert.equal(await run(() => document.getElementById("profile-last-name")?.value), last);
  };
  try {
    await reload();
    await check("error", "Unavailable", "Save changes");
    await run(() => {
      window.__profileFixture.offline = false;
    });
    // GeneralSection reloads the profile when revisited.
    await reload();
    await check("retry", "Firefox on Linux", "Unavailable");
    await change("Example-Smith");
    await capture("profile-saved");
    await change("Example");
    await press("Change email");
    await check("email", "Send confirmation code");
    await field("New email address", "test@example.test");
    await press("Send confirmation code");
    await check("confirmation", "Confirm new email");
    assert.equal(
      await run(() =>
        [...document.querySelectorAll("button:disabled")].some(
          (b) => b.innerText === "Confirm new email",
        ),
      ),
      true,
    );
    await press("Use a different address");
    assert.equal(await run(() => document.getElementById("new-email")?.value), "test@example.test");
    await press("Close");
    await wait("Email dialog closed", (text) => !text.includes("Send confirmation code"));
    assert.deepEqual(await evaluate("window.__profileFixture.writes"), [
      {
        method: "PATCH",
        path: "/api/profile",
        body: { firstName: "Ada", lastName: "Example-Smith" },
      },
      { method: "PATCH", path: "/api/profile", body: { firstName: "Ada", lastName: "Example" } },
      {
        method: "POST",
        path: "/api/profile/email-change",
        body: { newEmail: "test@example.test" },
      },
    ]);
  } finally {
    await evaluate("delete window.__organizationReplay;delete window.__profileFixture");
  }
};
