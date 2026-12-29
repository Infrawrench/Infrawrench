const assert = require("node:assert/strict");

module.exports = (initial = false) => {
  const data = structuredClone(require("./tools.json"));
  const account = { ...data["/accounts/example/detail"].account };
  let active = initial,
    removed = false,
    checked = 0,
    rotates = 0,
    rejectSave = true;
  const credentials = data["/accounts/example/credentials"];
  const writes = [],
    estimates = [];
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\/org\/green/, "");
    if (path === "/accounts") return Response.json(removed ? [] : [account]);
    if (path === "/accounts/example/detail") return Response.json({ account });
    if (path === "/accounts/plugins") return Response.json([{ id: "aws" }]);
    if (path === "/leaked-secrets") {
      if (!url.searchParams.has("accountId")) return Response.json({ leaks: [] });
      assert.equal(url.searchParams.get("accountId"), account.id);
      assert.equal(url.searchParams.get("status"), "open");
      return Response.json({
        leaks: [
          {
            status: "open",
            candidateAccountIds: [account.id],
            tokenTypeLabel: "Demo key",
            repository: "sample/repo",
            path: "ci.yml",
            line: 9,
            matchConfidence: "token-type",
          },
        ],
      });
    }
    if (path === "/accounts/example/resources") {
      assert.equal(url.searchParams.get("topLevelOnly"), "true");
      return Response.json(data[path]);
    }
    if (path === "/resources/cost-estimate") {
      const body = await req.clone().json();
      if (body.accountId !== "example" || body.resourceTypeId !== "ec2-instance") return;
      assert.deepEqual(body, {
        accountId: "example",
        pluginId: "aws",
        resourceTypeId: "ec2-instance",
        fields: {},
      });
      estimates.push(body);
      return Response.json({ estimate: { currency: "USD", monthlyAmount: 0 } });
    }
    if (path === "/resources/create-config") {
      assert.deepEqual(await req.json(), {
        accountId: "example",
        pluginId: "aws",
        resourceTypeId: "ec2-instance",
      });
      return Response.json({
        fields: [
          { key: "name", kind: "text", label: "Instance name", required: true },
          ...Array.from({ length: 10 }, (_, i) => ({
            key: "tag" + i,
            kind: "text",
            label: "Tag " + i,
          })),
          { key: "security", kind: "text", label: "Security group" },
        ],
      });
    }
    if (path === "/tag-policy") return Response.json({ requiredTags: [] });
    if (!path.startsWith("/accounts/example")) return;
    if (req.method === "GET" && path.endsWith("/credentials")) return Response.json(credentials);
    writes.push(req.method + " " + path);
    if (path.endsWith("/credentials") && req.method === "PUT") {
      const { credentials: values } = await req.json();
      assert.equal(values.accessKeyId, "edited");
      assert.equal(values.secretAccessKey, "fixture-saved");
      assert.equal(values.region, "us-west-2");
      if (rejectSave) {
        rejectSave = false;
        return Response.json(
          { error: "Do not expose provider text fixture-saved" },
          { status: 403 },
        );
      }
      Object.assign(credentials, values);
      rotates++;
      return Response.json({ ok: true });
    }
    if (path.endsWith("/preflight") && req.method === "POST") {
      checked++;
      return Response.json({
        pluginId: "aws",
        identity: "Fixture principal",
        checks: [{ id: "resources", status: "ok" }],
      });
    }
    if (path === "/accounts/example" && req.method === "PATCH") {
      const body = await req.json();
      if ("products" in body)
        assert.deepEqual(body, { products: account.products ? null : ["costs"] });
      else assert.deepEqual(body, { displayName: "Development" });
      Object.assign(account, body);
      return Response.json(account);
    }
    if (path === "/accounts/example" && req.method === "DELETE") {
      removed = true;
      return Response.json({ ok: true });
    }
    throw Error("Unexpected account request: " + req.method + " " + path);
  }
  async function replay(evaluate, wait, debuggerSession) {
    const { field, press, check, run } = require("./ui-replay.cjs")(evaluate, "org-tool-account");
    const { button } = require("./web-cards.cjs")(evaluate, wait);
    const modal = 'document.querySelector("[role=dialog]")';
    const done = () => wait("!" + modal, "Account dialog is still open");
    const has = (label) => "document.body.innerText.includes(" + JSON.stringify(label) + ")";
    const clean = async () =>
      assert.equal(
        await run(() =>
          [
            document.body.innerText,
            document.body.innerHTML,
            JSON.stringify(localStorage),
            JSON.stringify(sessionStorage),
            location.href,
            ...Array.from(document.querySelectorAll("input,textarea"), (e) => e.value),
          ].some((t) => t.includes("fixture-saved")),
        ),
        false,
      );
    active = true;
    await wait("!!" + button("Manage accounts"), "Workspace did not load");
    await press("Manage accounts");
    await wait("!!" + button("Production"), "Accounts did not load");
    await press("Production");
    await check("inventory", "Create EC2 Instance");
    await check("account-warning", "Demo key in sample/repo: ci.yml:9.");
    assert.equal(await evaluate("!!" + button("Review in Posture")), true);
    await field("Search sections or resources", "EU-WEST-1");
    await check("filter", "nightly-export", "gateway");
    await field("Search sections or resources", "missing-resource");
    await check("empty", "No sections or resources match");
    await field("Search sections or resources", "");
    await check("reset", "gateway");
    await press("Create EC2 Instance");
    await check("create", "Instance name");
    // DOM .click() bypasses hit testing. A positioned backdrop used to
    // intercept both clicks and wheel events over the unpositioned panel.
    const pointer = (type, x, y, extra) =>
      debuggerSession.sendCommand("Input.dispatchMouseEvent", { type, x, y, ...extra });
    const clickAt = async (x, y) => {
      for (const type of ["mousePressed", "mouseReleased"]) {
        await pointer(type, x, y, { button: "left", clickCount: 1 });
      }
    };
    const clickField = async (id) => {
      const [x, y] = await run((id) => {
        const rect = document.getElementById(id).getBoundingClientRect();
        return [rect.left + rect.width / 2, rect.top + rect.height / 2];
      }, id);
      await clickAt(x, y);
      await wait(`document.activeElement?.id === "${id}"`, "Cannot focus " + id);
    };
    await clickField("resource-field-name");
    const body = 'document.getElementById("resource-create-body")';
    const [x, y] = await run(() => [innerWidth / 2, innerHeight / 2]);
    const wheel = (deltaY) => pointer("mouseWheel", x, y, { deltaX: 0, deltaY });
    await wheel(2000);
    await wait(`${body}.scrollTop > 0`, "Cannot scroll to the last instance field");
    await clickField("resource-field-security");
    assert.equal(await evaluate(modal + ".scrollTop"), 0);
    await wheel(-2000);
    await wait(`${body}.scrollTop === 0`, "Cannot scroll back to the instance name");
    await clickAt(5, 5);
    await done();
    await press("Create EC2 Instance");
    await check("reopen", "Instance name");
    const beforeCancel = estimates.length;
    await press("Cancel");
    await done();
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(estimates.length, beforeCancel, "Resource estimate after Cancel");
    await press("Update credentials");
    await check("credentials", "Save credentials");
    assert.equal(
      await run(() => document.getElementById("edit-account-field-accessKeyId").value),
      "fixture-access",
    );
    await clean();
    await field("Access Key ID", "edited");
    await press("Save credentials");
    await check("denied", "Could not update credentials.");
    await clean();
    await press("Save credentials");
    await done();
    assert.equal(rotates, 1);
    await press("Check credentials");
    await wait("!!" + modal, "Credential checks not opened");
    await press("Check credentials");
    await check("check", "Fixture principal");
    assert.equal(checked, 1);
    await press("Close");
    await done();
    await press("Change apps");
    await press("Infrastructure");
    await press("Observability");
    await check("costs", "Cost reporting", "Resource inventory");
    await press("Save");
    await done();
    await check("notice", "Connected for Costs only", "Create EC2 Instance");
    await press("Change apps");
    await press("Infrastructure");
    await press("Observability");
    await press("Save");
    await done();
    await check("restored", "Create EC2 Instance");
    await press("Rename");
    await field("Account name", "Development");
    await press("Save");
    await check("renamed", "Development", "Production");
    await press("Remove");
    await field("Type Development to confirm", "Development ");
    assert.equal(await evaluate("(" + button("Delete account", modal) + ").disabled"), true);
    await field("Type Development to confirm", "Development");
    await press("Delete account");
    await done();
    await wait(
      'location.pathname==="/org/green/home" && !' + has("Development"),
      "Deleted account remained active",
    );
    assert.ok(removed);
    assert.equal(writes.length, 7);
    active = false;
    console.log(
      "Browser account inventory, create form, stored check, rotation, app changes, rename and exact-name removal passed",
    );
  }
  return { route, replay };
};
