const assert = require("node:assert/strict");
const examples = require("./tools.json");
const { setTimeout: delay } = require("node:timers/promises");

module.exports = function resourceTest() {
  const actions = require("./web-resource-actions.cjs")();
  let lease = null,
    leaseWrites = 0,
    approveDelete = false;
  const sent = [];
  let emptySearches = 0;
  let openingShell = false;
  const lifecycle = require("./web-resource-lifecycle.cjs")();
  const metadata = {
    accountId: "warehouse",
    id: "records",
    pluginId: "provider",
    resourceTypeId: "store",
    displayName: "Staging records",
    accountName: "Staging",
    resourceTypeLabel: "Store",
    pluginDisplayName: "Example",
  };
  const templates = [
    { id: "default", label: "Login", entries: [{ outputKey: "endpoint", envKey: "STORE_URL" }] },
    { id: "second", label: "Read access", entries: [{ outputKey: "read", envKey: "READ_URL" }] },
  ];
  const root = "/api/org/green";
  return {
    async route(req) {
      const url = new URL(req.url);
      if (!url.pathname.startsWith(root + "/")) return;
      const path = url.pathname.slice(root.length);
      const action = req.method + " " + path;
      if (openingShell && action === "POST /ws-token") {
        openingShell = false;
        return Response.json({ token: "resource-shell" });
      }
      if (action === "GET /resources/aws/vpc/detail")
        return Response.json(actions.detail({ ...examples[path], sshHost: "test.invalid" }));
      const response = (await lifecycle.route(action, req)) ?? (await actions.route(action, req));
      if (response) return response;
      if (action === "POST /resources/cost-estimate") {
        assert.deepEqual(await req.json(), {
          accountId: "example",
          pluginId: "aws",
          resourceId: "network",
          resourceTypeId: "vpc",
        });
        return Response.json({
          estimate: {
            currency: "USD",
            monthlyAmount: 0,
            partial: true,
            lineItems: [{ label: "Cache", monthlyAmount: 0 }],
            notes: ["Excludes traffic"],
          },
          carbon: {
            estimate: {
              kgCo2e: 1.5,
              gridZone: "London",
              gridIntensity: 50,
              pue: 1.1,
              count: 1,
              vcpus: 1,
            },
            role: "aggregate",
          },
        });
      }
      if (action === "GET /search" && !url.searchParams.has("kinds")) {
        if (!url.searchParams.get("q")?.trim()) emptySearches++;
        if (url.searchParams.get("q") !== "records") return Response.json([]);
        return Response.json([
          {
            ...metadata,
            pluginId: "__workflows__",
            kind: "workflow",
            id: "ignored",
            displayName: "Not a resource",
          },
          metadata,
        ]);
      }
      if (action === "POST /connect/templates") {
        assert.deepEqual(await req.json(), {
          sourcePluginId: "provider",
          sourceResourceTypeId: "store",
          targetAccountId: "example",
          targetPluginId: "aws",
        });
        return Response.json({
          templates,
          supportsSecretImport: true,
          namespaces: ["test", "review"],
          effectiveResourceTypeId: "store",
        });
      }
      if (req.method === "POST" && path.startsWith("/connect/")) {
        const body = await req.json();
        sent.push({ path, body });
        if (sent.length === 1)
          return Response.json({ error: "Please review the namespace." }, { status: 400 });
        return Response.json({ ok: true });
      }
      if (action === "GET /ssh-keys")
        return Response.json([
          { id: "review-key", name: "Test SSH key", ownerName: "Lee" },
          { id: "public-key", name: "Public only", ownerName: "Lee", isImported: true },
        ]);
      if (action === "GET /leases/resource") return Response.json({ lease });
      if (action === "POST /leases" || action === "PUT /leases/example-lease") {
        const data = await req.json();
        assert.equal(data.autoDelete, approveDelete);
        assert.ok(Date.parse(data.expiresAt) > Date.now());
        if (!lease) assert.equal(data.resourceId, "network");
        else assert.ok(!Object.hasOwn(data, "resourceId"));
        lease = { id: "example-lease", status: "active", ...lease, ...data };
        leaseWrites++;
        return Response.json(lease);
      }
      if (action === "POST /leases/example-lease/cancel") {
        lease.status = "canceled";
        leaseWrites++;
        return Response.json(lease);
      }
      if (action === "DELETE /leases/example-lease") {
        lease = null;
        leaseWrites++;
        return new Response(null, { status: 204 });
      }
      if (action === "PUT /ownership") {
        const owner = examples[action];
        assert.deepEqual(await req.json(), {
          resourceId: "network",
          ownerUserId: null,
          ownerLabel: owner.ownerLabel,
          purpose: owner.purpose,
          ticketUrl: owner.ticketUrl,
        });
      }
      const key = req.method === "GET" ? path : action;
      if (
        Object.hasOwn(examples, key) &&
        /^\/(dependency-graph|accounts\/example|resources\/|ownership|blast-radius|iac\/resource|services\/for-resources)/.test(
          path,
        )
      )
        return Response.json(examples[key]);
    },
    async replay(evaluate, wait, calls, page, debug) {
      await require("./resource-replay.cjs")(evaluate);
      assert.ok(!calls.some((path) => path.includes("/example/pog-worker-")));
      assert.equal(calls.filter((x) => x === "PUT " + root + "/ownership").length, 1);
      assert.equal(leaseWrites, 0);
      const text = (s) => wait(`document.body.innerText.includes(${JSON.stringify(s)})`, s);
      const press = async (label) => {
        const find = `[...document.querySelectorAll("button")].find(el=>el.getClientRects().length && !el.disabled && (el.getAttribute('aria-label')===${JSON.stringify(label)}||el.innerText.trim()===${JSON.stringify(label)}))`;
        await wait("!!" + find, "Unavailable button " + label);
        await evaluate(find + ".click()");
        await delay(75);
      };
      const field = async (id, value) => {
        const el = `document.getElementById(${JSON.stringify(id)})`;
        await wait("!!" + el, "Missing field " + id);
        // A modal can be visible but covered by its own dismiss target.
        // Check the hit target before injecting the synthetic input.
        await wait(
          `(() => {
          const field = ${el};
          if (!field?.closest("dialog[open]")) return !!field;
          field.scrollIntoView({block:"nearest"});
          const r = field.getBoundingClientRect();
          return document.elementFromPoint(r.left+r.width/2, r.top+r.height/2) === field;
        })()`,
          "Obstructed modal field " + id,
        );
        await evaluate(
          `{const el=${el};el.focus();el.value=${JSON.stringify(value)};el.dispatchEvent(new Event(el.tagName==="SELECT"?"change":"input",{bubbles:true}));void 0}`,
        );
        await delay(100);
      };
      const pick = async () => {
        await field("spotlight-query", "records");
        await text("Staging records");
        assert.equal(await evaluate("document.body.innerText.includes('Not a resource')"), false);
        await evaluate(
          'document.getElementById("spotlight-query").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))',
        );
        await text("Create Kubernetes Secret");
      };
      await field("spotlight-query", "unmatched");
      await text("No results for “unmatched”");
      await field("spotlight-query", "");
      await text("No resources found");
      await pick();
      assert.equal(emptySearches, 0);
      await field("connection-namespace", "review");
      await field("connection-name", "review-store");
      await field("connection-key-endpoint", "bad key");
      await press("Create Secret");
      await text("Choose valid, unique key names.");
      assert.equal(sent.length, 0);
      await field("connection-key-endpoint", "REVIEW_URL");
      await press("Create Secret");
      await text("Please review the namespace.");
      assert.equal(
        await evaluate('document.getElementById("connection-name").value'),
        "review-store",
      );
      await press("Create Secret");
      await text("Resource connected.");
      assert.equal(sent.length, 2);
      const common = {
        sourceAccountId: "warehouse",
        sourceResourceId: "records",
        sourcePluginId: "provider",
        sourceResourceTypeId: "store",
        templateId: "default",
      };
      assert.deepEqual(sent[1], {
        path: "/connect/secret-export",
        body: {
          ...common,
          keyOverrides: { endpoint: "REVIEW_URL" },
          targetAccountId: "example",
          targetPluginId: "aws",
          secretName: "review-store",
          namespace: "review",
        },
      });
      await press("Connect resource");
      await pick();
      await press("SSH Env Deploy");
      await text("Test SSH key");
      await field("connection-user", "example");
      await press("Deploy");
      assert.deepEqual(sent[2], {
        path: "/connect/env-deploy",
        body: {
          ...common,
          keyOverrides: { endpoint: "STORE_URL" },
          targetSshHost: "test.invalid",
          sshPort: 22,
          sshKeyId: "review-key",
          sshUsername: "example",
          format: "dotenv",
          filePath: ".env",
          append: true,
        },
      });
      await press("Lease");
      await press("Set lease…");
      await field("lease-expires-at", "2020-01-01T12:00");
      await text("The lease must expire in the future.");
      await press("3 days");
      await field("lease-note", "Preview");
      await press("Create lease");
      await text("Reminders only");
      assert.equal(lease.note, "Preview");
      await press("Edit");
      await field("lease-note", "");
      approveDelete = true;
      await evaluate('document.getElementById("lease-delete").click()');
      await press("Save changes");
      await text("No warnings sent yet");
      assert.equal(lease.note, null);
      await press("Cancel lease");
      await press("Keep lease");
      assert.equal(leaseWrites, 2);
      await press("Cancel lease");
      await press("Cancel lease");
      await text("The previous lease was canceled.");
      await press("Set lease…");
      approveDelete = false;
      lease = null;
      await press("Create lease");
      await press("Remove");
      await press("Remove");
      await text("Set lease…");
      assert.equal(leaseWrites, 5);
      await text("at least $0/mo");
      await press("Estimated cost");
      await text("Excludes traffic");
      await press("Estimated carbon");
      await text("1 vCPU · London");
      await text("Nodes are counted on their own, not here.");
      await press("Estimated carbon");
      await press("Open SSH tab");
      await text("Cloud keys");
      await wait("!!document.getElementById('ssh-key-review-key')?.checked", "Default key");
      assert.equal(await evaluate("!!document.getElementById('ssh-key-public-key')"), false);
      assert.equal(
        await evaluate("document.body.innerText.includes('Add key to registry')"),
        false,
      );
      await evaluate("document.querySelector('label[for=forward-agent]').click()");
      await wait("document.getElementById('forward-agent').checked", "Agent forwarding opt-in");
      await field("ssh-username", " ");
      await wait(
        "[...document.querySelectorAll('button')].some(b=>b.innerText==='Connect' && b.disabled)",
        "Blank username",
      );
      await press("Close tab SSH: payments");
      await press("Open SSH tab");
      await wait(
        "document.getElementById('forward-agent')?.checked && document.getElementById('ssh-username')?.value==='root'",
        "Resource SSH preference and fresh username",
      );
      openingShell = true;
      await press("Connect");
      await require("./web-terminal.cjs").checkShell(evaluate, wait, page, debug);
      await press("Close tab SSH: payments");
      await actions.replay({ evaluate, wait, press, text, field });
      await lifecycle.replay(evaluate, wait);
      console.log("Browser resource tabs, lease lifecycle, ownership and connection forms passed");
    },
  };
};
