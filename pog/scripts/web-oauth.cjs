const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");

// Run through the compiled shell with a simulated sign-in window. No provider
// navigation, saved session or credential is involved.
module.exports = (initial = false) => {
  const account = {
    id: "test-connector",
    pluginId: "github",
    displayName: "Demo connection",
    oauthStatus: "reconnect_required",
  };
  const sidebar = { ...account, id: "sidebar-connector", displayName: "Other connection" };
  const sidebarWrites = [];
  const writes = [],
    starts = [],
    previews = [];
  let active = initial,
    available = true,
    deny = true,
    denySave = true;
  const credentials = { token: "stored-fixture", host: "github.com", owner: "demo", caCert: "" };
  async function route(req) {
    if (!active) return;
    const path = new URL(req.url).pathname.replace(/^\/api\/org\/green/, "");
    if (path === "/accounts/plugins")
      return Response.json([
        {
          id: "github",
          oauth: available
            ? {
                access: "full",
                refresh: "none",
                tokenField: "token",
                docsUrl: "https://example.invalid/docs",
              }
            : null,
        },
      ]);
    if (path === "/provider-oauth/github/authorize") {
      assert.equal(req.method, "POST");
      starts.push(await req.json());
      if (deny) {
        deny = false;
        return Response.json({ error: "Do not expose sealed-fixture" }, { status: 403 });
      }
      return Response.json({ url: "https://example.invalid/consent" });
    }
    if (path === "/accounts/credential-options") {
      const body = await req.json();
      previews.push(body.credentials);
      return Response.json({
        options: [
          { value: "demo", label: "demo" },
          { value: "sample", label: "sample" },
        ],
      });
    }
    if (path === "/accounts") {
      if (req.method === "GET") return Response.json([account, sidebar]);
      const body = await req.json();
      writes.push({ kind: "add", ...body });
      return Response.json({ id: "connected" });
    }
    if (path === "/accounts/test-connector/detail") return Response.json({ account });
    if (path === "/accounts/test-connector/resources") return Response.json([]);
    if (path === "/accounts/sidebar-connector/credentials") {
      if (req.method === "GET") return Response.json({ ...credentials, caCert: "existing-cert" });
      assert.equal(req.method, "PUT");
      sidebarWrites.push(await req.json());
      sidebar.oauthStatus = "connected";
      return Response.json({ ok: true });
    }
    if (path === "/accounts/test-connector/credentials") {
      if (req.method === "GET") return Response.json(credentials);
      assert.equal(req.method, "PUT");
      const body = await req.json();
      if (denySave) {
        denySave = false;
        return Response.json({ error: "Do not expose temporary-fixture" }, { status: 403 });
      }
      writes.push({ kind: "edit", ...body });
      Object.assign(credentials, body.credentials);
      delete credentials.__oauth;
      account.oauthStatus = body.credentials.__oauth ? "connected" : null;
      return Response.json({ ok: true });
    }
  }
  async function replay(evaluate, wait) {
    active = true;
    const { field, press, check, run } = require("./ui-replay.cjs")(evaluate, "connections");
    const { button } = require("./web-cards.cjs")(evaluate, wait);
    const done = () => wait('!document.querySelector("[role=dialog]")', "Dialog remained open");
    const noSecrets = async () =>
      assert.equal(
        await run(() =>
          [
            document.body.innerHTML,
            location.href,
            JSON.stringify(localStorage),
            JSON.stringify(sessionStorage),
            ...Array.from(document.querySelectorAll("input,textarea"), (e) => e.value),
          ].some((t) => /(temporary|sealed|stored)-fixture/.test(t)),
        ),
        false,
      );
    await run(() => {
      window.__realOpen = window.open;
      window.__signin = [];
      window.open = () => {
        const entry = {
          closed: false,
          close() {
            entry.closed = true;
          },
          location: {
            replace(url) {
              entry.target = url;
            },
          },
        };
        window.__signin.push(entry);
        return entry;
      };
    });
    const result = async (accountId) => {
      await wait(
        "window.__signin.at(-1)?.target==='https://example.invalid/consent'",
        "Sign-in did not start",
      );
      await run((id) => {
        const type = "infrawrench:provider-oauth";
        const channel = new BroadcastChannel(type);
        channel.postMessage({
          type,
          pluginId: "github",
          ok: true,
          ...(id ? { accountId: id } : {}),
          accountName: "New team",
          credentials: {
            token: "temporary-fixture",
            __oauth: "sealed-fixture",
            owner: "demo",
            host: "github.com",
          },
        });
        channel.close();
      }, accountId);
    };
    const closed = () =>
      wait("window.__signin.every(s=>s.closed)", "Provider window was left open");
    await wait("!!" + button("Manage accounts"), "No workspace");
    await press("Manage accounts");
    await press("Add account");
    await field("add-account-plugin-search", "GitHub");
    await press("GitHub");
    await check("available", "Connect with GitHub");
    await check("warning", "GitHub only offers full-access tokens");
    await press("Connect with GitHub");
    await check("denied", "Could not start sign-in");
    await closed();
    await noSecrets();
    await press("Connect with GitHub");
    await check("pending", "Finish signing in to GitHub");
    await press("Cancel sign-in");
    await closed();
    await check("stopped", "Connect with GitHub", "Finish signing in");
    await press("Connect with GitHub");
    await result("unrelated");
    await check("wrong", "sign-in response was invalid");
    await noSecrets();
    await press("Connect with GitHub");
    await result();
    await check("fresh", "Connected to GitHub");
    assert.equal(await evaluate('document.getElementById("add-account-name").value'), "New team");
    await noSecrets();
    await delay(575);
    assert.ok(
      previews.some((row) => row.token === "temporary-fixture"),
      "New token should load identity options",
    );
    await press("Use a token instead");
    await check("manual", "Connect with GitHub", "Connected to GitHub");
    assert.equal(await evaluate('document.getElementById("add-account-field-token").value'), "");
    await field("Account name", "Chosen team");
    await press("Connect with GitHub");
    await result();
    await check("again", "Connected to GitHub");
    await press("Add account");
    await done();
    assert.equal(writes.length, 1);
    assert.equal(writes[0].displayName, "Chosen team");
    assert.equal(writes[0].credentials.__oauth, "sealed-fixture");
    assert.equal(writes[0].credentials.token, "temporary-fixture");
    assert.ok(starts.every((body) => body.returnTo === "web" && !body.accountId));
    await press("Manage accounts");
    await press("Demo connection");
    await check("warning", "Reconnect GitHub");
    const detailAction =
      '[...document.querySelectorAll("[role=status] button")].find(b=>b.innerText.trim()==="Reconnect")';
    const reconnectDetail = async () => {
      await wait(detailAction + "?.disabled===false", "Reconnect banner did not load");
      await evaluate(detailAction + ".click()");
    };
    await reconnectDetail();
    await result(account.id);
    await check("denied-save", "Could not save the new connection");
    await noSecrets();
    await reconnectDetail();
    await result(account.id);
    await check("saved", "Update credentials", "Reconnect GitHub");
    assert.deepEqual(starts.at(-1), { accountId: account.id, returnTo: "web" });
    assert.equal(writes.length, 2);
    // A different account can be reconnected from the sidebar. Changing the
    // route closes the window and an unrelated grant must not reach either PUT.
    const badge = "Reconnect Other connection";
    await wait("!!" + button(badge), "Missing sidebar reconnect badge");
    await press(badge);
    await check("sidebar-pending", "Reconnecting…");
    assert.equal(await evaluate(button(badge) + ".disabled"), true);
    await press("Home");
    await closed();
    assert.equal(sidebarWrites.length, 0);
    await press("Manage accounts");
    await press("Demo connection");
    await wait("!!" + button(badge), "Sidebar did not recover after cancellation");
    await press(badge);
    await result(account.id);
    await check("sidebar-mismatch", "sign-in response was invalid");
    assert.equal(sidebarWrites.length, 0);
    await press(badge);
    await result(sidebar.id);
    await wait("!" + button(badge), "Sidebar remained disconnected after success");
    assert.equal(await evaluate("location.pathname"), "/org/green/accounts/" + account.id);
    assert.deepEqual(starts.at(-1), { accountId: sidebar.id, returnTo: "web" });
    assert.equal(writes.length, 2);
    assert.equal(sidebarWrites.length, 1);
    assert.equal(sidebarWrites[0].credentials.caCert, "existing-cert");
    assert.equal(sidebarWrites[0].credentials.__oauth, "sealed-fixture");
    await noSecrets();
    await closed();
    await press("Update credentials");
    await check("chip", "Connected via OAuth");
    await press("Reconnect");
    await check("connecting", "Reconnecting…");
    await press("Cancel");
    await done();
    await closed();
    await press("Update credentials");
    await check("restart", "Connected via OAuth");
    await press("Reconnect");
    await result(account.id);
    await check("confirm", "Save to apply the new connection.");
    await noSecrets();
    await press("Save credentials");
    await done();
    assert.equal(writes.length, 3);
    assert.equal(writes.at(-1).credentials.__oauth, "sealed-fixture");
    available = false;
    await press("Update credentials");
    await check("no-client", "Connected via OAuth");
    await press("Use a token instead");
    assert.equal(await evaluate(button("Save credentials") + ".disabled"), true);
    await field("Personal Access Token", "manual-fixture");
    await press("Save credentials");
    await done();
    assert.equal(writes.at(-1).credentials.token, "manual-fixture");
    assert.equal("__oauth" in writes.at(-1).credentials, false);
    assert.ok(previews.every((row) => !("__oauth" in row)));
    await noSecrets();
    await closed();
    await run(() => {
      window.open = window.__realOpen;
      delete window.__signin;
      delete window.__realOpen;
    });
    active = false;
    console.log("Browser sign-in, credential editor and scoped sidebar reconnect passed");
  }
  return { replay, route };
};
