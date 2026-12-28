const assert = require("node:assert/strict");

// Exercise the authenticated form in the web session's isolated transport.
// Neither copying nor opening the provider guide may leave this test page.
module.exports = () => {
  const costs = ["costs", "idle-findings", "ai-request-logs"];
  const guide = "https://example.invalid/iam";
  const policy = (ids) =>
    JSON.stringify(
      {
        permissions: ids,
        resource: "long-identifier-".repeat(10),
        statements: Array.from({ length: 30 }, (_, i) => "Rule " + i),
      },
      null,
      2,
    );
  const requests = [],
    checks = [],
    writes = [];
  let active = false,
    release,
    denyTemplate = false;
  const account = { id: "new-fixture", displayName: "Example account", pluginId: "aws" };
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\/org\/green/, "");
    if (path === "/accounts/plugins") return Response.json([{ id: "aws" }]);
    if (path === "/accounts/plugins/aws/policy-template") {
      assert.equal(req.method, "GET");
      assert.deepEqual([...url.searchParams.keys()], ["capabilities"]);
      const ids = url.searchParams.get("capabilities").split(",");
      requests.push(ids);
      if (requests.length === 1)
        await new Promise((resolve) => {
          release = resolve;
        });
      if (denyTemplate) return Response.json({ error: "private-fixture" }, { status: 403 });
      return Response.json({
        template: {
          document: policy(ids),
          instructions: "Apply the selected permissions.",
          helpLink: { label: "Open the IAM console", url: guide },
        },
      });
    }
    if (path === "/accounts/preflight") {
      assert.equal(req.method, "POST");
      checks.push(await req.json());
      return Response.json({
        pluginId: "aws",
        identity: "Test principal",
        checks: costs.map((capabilityId) => ({ capabilityId, status: "ok" })),
      });
    }
    if (path !== "/accounts") return;
    if (req.method === "GET") return Response.json(writes.length > 1 ? [account] : []);
    assert.equal(req.method, "POST");
    writes.push(await req.json());
    if (writes.length === 1) return Response.json({ error: "private-fixture" }, { status: 403 });
    return Response.json({ id: account.id });
  }
  async function replay(evaluate, wait) {
    const { press, field, run, check, delay } = require("./ui-replay.cjs")(
      evaluate,
      "org-account-new",
    );
    const { button, ready } = require("./web-cards.cjs")(evaluate, wait);
    const show = "Generate least-privilege AWS IAM policy (JSON)";
    const hide = "Hide least-privilege template";
    const dialog = 'document.querySelector("[role=dialog]")';
    const preview = () => run(() => document.querySelector("[role=dialog] pre")?.textContent);
    const credentials = {
      accessKeyId: "fixture-id",
      secretAccessKey: "fixture-key",
      region: "us-east-2",
    };
    active = true;
    await run(() => {
      window.__accountTest = { open: window.open, command: document.execCommand };
      document.execCommand = (command) => {
        if (command !== "copy") throw Error("Unexpected editing command");
        window.__accountTest.copy = document.activeElement.value;
        return true;
      };
      window.open = (...args) => {
        window.__accountTest.help = args;
      };
    });
    try {
      await wait("!!" + button("Manage accounts"), "Workspace did not load");
      await press("Manage accounts");
      await press("Add account");
      await field("Search plugins", "Amazon Web");
      await press("Amazon Web Services");
      await field("Account name", "  Example account  ");
      await field("Access Key ID", "  fixture-id  ");
      await field("Secret Access Key", "fixture-key");
      await field("Search Home Region", "Ohio");
      await press("🇺🇸 Ohio, USA us-east-2");
      await press(show);
      await check("pending", "Generating…");
      assert.deepEqual(requests, [["resources", "metrics", ...costs]]);
      await press("Infrastructure");
      await press("Observability");
      await check("narrowed", "Apply the selected permissions.", "Resource inventory");
      assert.deepEqual(requests.slice(1), [["metrics", ...costs], costs]);
      release();
      await delay(150);
      assert.equal(await preview(), policy(costs), "A stale policy replaced the Costs scope");
      assert.equal(await evaluate(button("Costs", dialog) + ".disabled"), true);
      await press("Check credentials");
      await check("checked", "3 of 3 capabilities ready · Test principal");
      assert.deepEqual(checks, [{ pluginId: "aws", credentials }]);
      await field("Secret Access Key", "changed-fixture");
      await check("edited", "Not checked yet", "Test principal");
      await field("Secret Access Key", "fixture-key");
      assert.equal(
        await run(() => {
          const pre = document.querySelector("[role=dialog] pre");
          pre.focus();
          pre.scrollTop = pre.scrollHeight;
          return (
            pre === document.activeElement &&
            pre.scrollTop > 0 &&
            pre.clientHeight <= 224 &&
            pre.scrollWidth === pre.clientWidth
          );
        }),
        true,
        "Policy preview should wrap long tokens and scroll independently",
      );
      await press("Copy");
      assert.equal(await evaluate("window.__accountTest.copy"), policy(costs));
      await press("Open the IAM console");
      assert.deepEqual(await evaluate("window.__accountTest.help"), [
        guide,
        "_blank",
        "noopener,noreferrer",
      ]);
      await press(hide);
      assert.equal(await preview(), undefined);
      await press(show);
      assert.equal(await preview(), policy(costs));
      assert.equal(requests.length, 3, "Reopening refetched an unchanged policy");
      await press(hide);
      await press("Observability");
      assert.equal(requests.length, 3, "A collapsed generator should not fetch");
      denyTemplate = true;
      await press(show);
      await check("failure", "Could not generate a policy template.", "private-fixture");
      assert.equal(await preview(), undefined);
      await press(hide);
      denyTemplate = false;
      await press(show);
      await check("retry", "Apply the selected permissions.");
      assert.equal(await preview(), policy(["metrics", ...costs]));
      await press("Observability");
      await check("scoped", "Apply the selected permissions.", "Metrics & dashboards");
      assert.equal(await preview(), policy(costs));
      await press("Add account");
      await check(
        "denied",
        "Could not add the account. Check credentials and permissions.",
        "private-fixture",
      );
      await ready("add-account-field-secretAccessKey", "fixture-key");
      await press("Add account");
      await wait("!" + dialog, "Successful save left the form open");
      const expected = {
        pluginId: "aws",
        displayName: account.displayName,
        credentials,
        products: ["costs"],
      };
      assert.deepEqual(writes, [expected, expected]);
      await press("Manage accounts");
      await check("added", account.displayName);
      await press("Add account");
      await ready("add-account-plugin-search", "");
      await run(() =>
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
      );
      await wait("!" + dialog, "Escape left the picker open");
      assert.equal(
        await run(() =>
          [
            document.body.innerHTML,
            location.href,
            JSON.stringify(sessionStorage),
            JSON.stringify(localStorage),
          ].some((value) => value.includes("fixture-key")),
        ),
        false,
      );
      console.log(
        "Browser account creation, policy scope, stale response, clipboard, retry and saved credentials passed",
      );
    } finally {
      release?.();
      await run(() => {
        window.open = window.__accountTest.open;
        document.execCommand = window.__accountTest.command;
        delete window.__accountTest;
      });
      active = false;
    }
  }
  return { route, replay };
};
