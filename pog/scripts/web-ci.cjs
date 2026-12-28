const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");

module.exports = () => {
  const data = structuredClone(require("./tools.json")),
    reads = [],
    writes = [];
  const prefix = "/api/org/green";
  let attempts = 0;
  let active = false,
    deny = true,
    stream,
    late = false;
  function sse() {
    const output = new TextEncoder();
    return new Response(
      new ReadableStream({
        start(controller) {
          stream = controller;
          const emit = (event, payload) =>
            controller.enqueue(
              output.encode(
                "event: " + event + "\r\ndata: " + JSON.stringify(payload) + "\r\n\r\n",
              ),
            );
          emit("pipeline-started", {
            pipeline: "CI",
            jobs: [{ key: "unit", name: "Live tests", needs: [], ids: ["unit"] }],
          });
          emit("job-started", { job: "unit", name: "Live tests" });
          emit("output", { job: "unit", stream: "stdout", line: "First event 🧪" });
        },
      }),
      { headers: { "Content-Type": "text/event-stream" } },
    );
  }
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    if (!url.pathname.startsWith(prefix + "/")) return;
    const path = url.pathname.slice(prefix.length);
    if (
      !path.startsWith("/ci") &&
      !["/github/repos", "/git/repositories", "/github/install-url", "/search"].includes(path)
    )
      return;
    const key = path + url.search;
    if (req.method === "GET") {
      reads.push(key);
      if (path === "/ci/runs/job-4/logs") return sse();
      if (path.endsWith("/download")) return Response.json({ url: "javascript:throw('unsigned')" });
      if (path === "/github/install-url") return Response.json({ url: "file:///invalid" });
      if (late && path === "/ci/runs/job-1") {
        late = false;
        await delay(550);
      }
      if (data[key] || data[path]) return Response.json(data[key] ?? data[path]);
      return Response.json({ error: "Unmocked GET " + key }, { status: 400 });
    }
    const raw = await req.text(),
      body = raw ? JSON.parse(raw) : null;
    const action = req.method + " " + key;
    writes.push({ action, body });
    if (path.startsWith("/ci/access/")) {
      const access = data["/ci/access"];
      if (path === "/ci/access/connections/acct-aws/preflight") {
        attempts++;
        const response = structuredClone(data[action]);
        if (attempts === 1)
          response.preflight.vm = {
            ok: false,
            missing: [{ permission: "jobs:run", label: "Run jobs" }],
            problems: ["Denied by fixture"],
            checkedAt: "2026-12-15T20:00:00Z",
          };
        access.connections[0] = response;
        return Response.json(response);
      }
      if (path === "/ci/access/connections/acct-aws" && req.method === "PUT") {
        access.connections[0].settings = body;
        return Response.json(access.connections[0]);
      }
      if (path === "/ci/access/grants/grant" && req.method === "DELETE") {
        access.grants = access.grants.filter((row) => row.id !== "grant");
        return Response.json({});
      }
      if (path === "/ci/access/grants/grant" && req.method === "PUT") {
        Object.assign(access.grants[0], body);
        return Response.json(access.grants[0]);
      }
      if (path === "/ci/access/grants" && req.method === "POST") {
        const created = { ...access.grants[0], ...body, id: "created" };
        if (created.peer)
          created.peer = { ...created.peer, pluginName: "Amazon Web Services", preflight: {} };
        access.grants.push(created);
        return Response.json(created);
      }
      if (path === "/ci/access/ssh-keys/test-id" && req.method === "DELETE") {
        access.sshKeys = [];
        return Response.json({});
      }
    }
    if (path.startsWith("/ci/accounts/")) {
      const account = data["/ci"].accounts.find(
        (row) => row.installationId === Number(path.split("/").at(-1)),
      );
      account.ciEnabled = body.enabled;
      return Response.json(account);
    }
    if (path.startsWith("/ci/values/")) {
      if (deny) {
        deny = false;
        return Response.json({ error: "Write denied" }, { status: 403 });
      }
      const [, , , kind, name] = path.split("/");
      const current = data["/ci/values" + url.search] ?? data["/ci/values"];
      current[kind] = current[kind].filter((row) => row.name !== name);
      if (req.method === "PUT")
        current[kind].push({
          name,
          updatedAt: "2026-12-19T11:30:00Z",
          ...(kind === "variables" ? body : {}),
        });
      return Response.json({});
    }
    if (path === "/ci/caches/17/checkout") {
      data["/ci/caches"].accounts[0].repos = [];
      return Response.json({
        installationId: 17,
        repo: "checkout",
        deletedEntries: 108,
        deletedBytes: 2147483648,
      });
    }
    if (path === "/ci/runs" || path.endsWith("/retry"))
      return Response.json(data["/ci/runs/job-3"].run);
    if (path.endsWith("/cancel"))
      return Response.json({ ...data["/ci/runs/job-4"].run, cancelRequested: true });
    if (path.endsWith("/approve") || path.endsWith("/reject")) return Response.json({});
    return Response.json({ error: "Unmocked " + action }, { status: 400 });
  }
  async function replay(evaluate, wait) {
    const { button, click, ready } = require("./web-cards.cjs")(evaluate, wait);
    const { run, press, field } = require("./ui-replay.cjs")(evaluate, "ci");
    const visible = (t) => wait("document.body.innerText.includes(" + JSON.stringify(t) + ")", t);
    const idle = () =>
      wait(
        "!document.querySelector('[role=dialog]')&&!!document.getElementById('ci-filter')",
        "CI list",
      );
    const target = (name) => "document.getElementById(" + JSON.stringify(name) + ")";
    active = true;
    if (!(await evaluate("!!" + button("CI")))) await click("Delivery");
    await click("CI");
    await visible("RELEASE_TOKEN");
    await idle();
    await press("Edit");
    await ready("ci-value-text", "qa");
    await field("ci-value-repo", "checkout");
    await visible("Nothing set in this scope yet.");
    await ready("ci-value-text", "");
    await field("ci-value-name", "3bad");
    await visible("Names are letters");
    assert.equal(await evaluate(button("Save") + ".disabled"), true);
    await field("ci-value-name", "PREVIEW_KEY");
    await field("ci-value-text", "fixture-secret");
    assert.equal(await evaluate(target("ci-value-text") + ".type"), "password");
    await field("ci-value-kind", "variables");
    await ready("ci-value-text", "");
    await field("ci-value-kind", "secrets");
    await field("ci-value-text", "fixture-secret");
    await press("Save");
    await visible("Write denied");
    await ready("ci-value-text", "fixture-secret");
    await press("Save");
    await visible("PREVIEW_KEY");
    await ready("ci-value-text", "");
    assert.deepEqual(writes.at(-1), {
      action: "PUT /ci/values/secrets/PREVIEW_KEY?installationId=17&repo=checkout",
      body: { value: "fixture-secret" },
    });
    assert(
      !(await evaluate(
        "document.body.innerText.includes('fixture-secret')||JSON.stringify(localStorage).includes('fixture-secret')",
      )),
    );
    await press("Remove PREVIEW_KEY");
    await visible("Nothing set in this scope yet.");
    await field("ci-value-repo", "");
    await visible("RELEASE_TOKEN");
    await field("ci-account-42");
    await wait(target("ci-account-42") + ".checked", "Run CI not enabled");
    await visible("Resources jobs may read");
    const dialog = "document.querySelector('[role=dialog]')";
    await press("Manage connections");
    await field("ci-connections-query", "missing");
    await visible("No connection matches.");
    await field("ci-connections-query", "");
    await press("Run jobs on it");
    await visible("Choose at least one kind of job.");
    await field("ci-kind-vm");
    await visible("Denied by fixture");
    assert.deepEqual(writes.at(-1), {
      action: "POST /ci/access/connections/acct-aws/preflight",
      body: { kind: "vm" },
    });
    assert(!(await evaluate(target("ci-kind-vm") + ".checked")));
    assert(await evaluate(button("Save", dialog) + ".disabled"));
    await press("Close");
    await visible("Discard unsaved changes?");
    await press("Keep editing");
    await field("ci-kind-vm");
    await visible("Ready");
    assert(await evaluate(target("ci-kind-vm") + ".checked"));
    await field("ci-jobs-minutes", "1441");
    await visible("Minutes per job must be");
    assert(await evaluate(button("Save", dialog) + ".disabled"));
    await field("ci-jobs-minutes", "15");
    await press("Chosen repositories");
    await field("ci-jobs-repo-example/checkout");
    await field("ci-jobs-branches", "main");
    await press("Lend its credentials to jobs");
    await field("ci-lend-branches", "release/*");
    await press("Save");
    await visible("Saved");
    assert.deepEqual(writes.at(-1), {
      action: "PUT /ci/access/connections/acct-aws",
      body: {
        jobsEnabled: true,
        jobKinds: ["vm"],
        maxConcurrentJobs: 2,
        maxJobMinutes: 15,
        jobRepos: ["example/checkout"],
        jobBranchPattern: "main",
        lendEnabled: true,
        lendRepos: null,
        lendBranchPattern: "release/*",
      },
    });
    await press("Close");
    await idle();
    await visible("Runs jobs · Virtual machine");
    await visible("All repositories · release/*");
    await press("Manage connections");
    await press("Run jobs on it");
    await run(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await visible("Discard unsaved changes?");
    await press("Discard");
    await idle();
    const area = "document.querySelector('[aria-label=\"Granted resources\"]')";
    const grant = "document.querySelector('[aria-label=\"Edit the grant\"]')";
    await click("Edit", area);
    await ready("ci-grant-name", "bucket");
    await ready("ci-grant-branches", "main");
    await field("ci-grant-repo-example/checkout");
    await field("ci-grant-branches", ", ");
    await visible("No branch:");
    assert(await evaluate(button("Save", grant) + ".disabled"));
    await field("ci-grant-branches", "tags/**");
    await click("Save", grant);
    await visible("No repository · tags/**");
    assert.deepEqual(writes.at(-1), {
      action: "PUT /ci/access/grants/grant",
      body: {
        resourceId: "bucket-1",
        ciName: "bucket",
        outputs: ["url"],
        secretVersion: null,
        repos: [],
        branchPattern: "tags/**",
      },
    });
    await field("ci-resource", "art");
    await visible("Bucket · build");
    await press("artifacts", true);
    await ready("ci-grant-name", "artifacts");
    assert(
      await evaluate(
        target("ci-output-url") + ".checked&&!" + target("ci-output-api_key") + ".checked",
      ),
    );
    await field("ci-grant-name", "_unsafe");
    await visible("Letters, digits");
    assert(await evaluate(button("Grant") + ".disabled"));
    await field("ci-grant-name", "release");
    await field("ci-version", "v1");
    await field("ci-peer", "aws");
    assert(await evaluate(button("Grant") + ".disabled"));
    await field("ci-peer-lend");
    await field("ci-peer-vm");
    await ready("ci-peer-minutes", "60");
    await field("ci-peer-jobs", "100");
    await visible("Jobs at once must be");
    await field("ci-peer-jobs", "3");
    await field("ci-peer-regions", "us-east-1, ,eu-west-1");
    await click("Grant");
    await visible("Lent as Amazon Web Services");
    assert.deepEqual(writes.at(-1), {
      action: "POST /ci/access/grants",
      body: {
        resourceId: "bucket-1",
        ciName: "release",
        outputs: ["url"],
        secretVersion: "v1",
        repos: null,
        branchPattern: null,
        peer: {
          pluginId: "aws",
          lend: true,
          jobKinds: ["vm"],
          maxJobMinutes: 60,
          maxConcurrentJobs: 3,
          jobRegions: ["us-east-1", "eu-west-1"],
        },
      },
    });
    await click("Remove", area);
    await wait(
      "!document.body.innerText.includes('No repository · tags/**')",
      "Grant still present",
    );
    assert.equal(writes.at(-1).action, "DELETE /ci/access/grants/grant");
    await click("Revoke");
    await visible("No SSH key is lent.");
    assert.equal(writes.at(-1).action, "DELETE /ci/access/ssh-keys/test-id");
    await press("Connect a GitHub account");
    await visible("Could not open the link.");
    await press("Run");
    await visible("Start run");
    const before = writes.length;
    await press("Start run");
    await visible("Required");
    assert.equal(writes.length, before);
    await field("ci-input-environment", "testing");
    await field("ci-input-replicas", "no");
    await press("Start run");
    await visible("A number");
    assert.equal(writes.length, before);
    await field("ci-input-replicas", "3");
    await field("ci-branch", "release");
    await field("ci-input-dryRun");
    await press("Start run");
    await visible("Unit tests");
    assert.deepEqual(writes.at(-1), {
      action: "POST /ci/runs",
      body: {
        installationId: 17,
        repoFullName: "example/checkout",
        pipelineFile: ".infrawrench/ci/deploy.yml",
        branch: "release",
        inputs: { environment: "testing", dryRun: false, replicas: "3" },
      },
    });
    await press("All runs");
    await idle();
    await press("Clear cache");
    await visible("This cannot be undone.");
    const n = writes.length;
    await press("Cancel");
    await idle();
    assert.equal(writes.length, n);
    await press("Clear cache");
    await press("Clear cache");
    await visible("Cleared 108 cache entries");
    await visible("No repository has saved a cache yet.");
    await press("Dismiss");
    await press("Approve");
    await visible("Approve and run");
    await press("Cancel");
    assert.equal(writes.length, n + 1);
    await press("Approve");
    await press("Approve and run");
    assert.equal(writes.at(-1).action, "POST /ci/runs/job-2/approve");
    await press("Reject");
    assert.equal(writes.at(-1).action, "POST /ci/runs/job-2/reject");
    await press("Retry");
    assert.deepEqual(writes.at(-1), {
      action: "POST /ci/runs/job-1/retry",
      body: { noTaskCache: false },
    });
    await press("Cancel");
    assert.equal(writes.at(-1).action, "POST /ci/runs/job-4/cancel");
    await field("ci-filter", "failed");
    await wait(
      "document.querySelectorAll('[aria-label=\"CI runs\"] [role=row]').length===2",
      "Failed run filter",
    );
    await press("example/checkout");
    await visible("Retry without cache");
    await visible("ALL JOBS");
    await press("Download");
    await visible("Could not open the link.");
    await press("Zoom in");
    await visible("120%");
    await press("Fit");
    await visible("100%");
    const moved = await run(() => {
      const viewport = document.querySelector('[aria-label^="Jobs in "]');
      const rect = viewport.getBoundingClientRect(),
        layer = viewport.lastElementChild;
      const before = [parseFloat(layer.style.left), parseFloat(layer.style.top)];
      const wheel = (dx, dy, zoom = false) => {
        const event = new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          clientX: rect.left + 100,
          clientY: rect.top + 60,
          ctrlKey: zoom,
          deltaX: dx,
          deltaY: dy,
        });
        viewport.dispatchEvent(event);
        if (!event.defaultPrevented) throw Error("Wheel scrolled the page");
      };
      wheel(6, 12);
      wheel(0, -300 * Math.log(1.5), true);
      return [100 - (100 - before[0] + 6) * 1.5, 60 - (60 - before[1] + 12) * 1.5];
    });
    await visible("150%");
    const after = await run(() => {
      const layer = document.querySelector('[aria-label^="Jobs in "]').lastElementChild;
      return [parseFloat(layer.style.left), parseFloat(layer.style.top)];
    });
    assert(
      after.every((value, i) => Math.abs(value - moved[i]) < 1.1),
      JSON.stringify({ moved, after }),
    );
    await press("Expand");
    await visible("Close");
    await wait(
      "!!document.querySelector('[role=dialog] [aria-label^=\"Jobs in \"]')",
      "Expanded graph missing",
    );
    await press("Zoom out");
    await visible("83%");
    await press("Close");
    await visible("Expand");
    await press("Expand");
    await press("Unit tests", true);
    await visible("1 failed");
    await visible("Resources");
    await press("Summary");
    await visible("Fit");
    await press("Retry without cache");
    await visible("Retry without cache");
    assert.deepEqual(writes.at(-1), {
      action: "POST /ci/runs/job-1/retry",
      body: { noTaskCache: true },
    });
    await press("All runs");
    await idle();
    late = true;
    await field("ci-filter", "failed");
    await wait(
      "document.querySelectorAll('[aria-label=\"CI runs\"] [role=row]').length===2",
      "Failed run filter",
    );
    await press("example/checkout");
    await press("All runs");
    await idle();
    await field("ci-filter", "running");
    await wait(
      "document.querySelectorAll('[aria-label=\"CI runs\"] [role=row]').length===2&&document.querySelector('[aria-label=\"CI runs\"]').innerText.includes('Running')",
      "Running filter",
    );
    await press("example/checkout");
    await visible("Live tests");
    await press("Live tests", true);
    await visible("First event 🧪");
    await delay(580);
    assert(await evaluate("document.body.innerText.includes('First event 🧪')"));
    stream.enqueue(
      new TextEncoder().encode(
        'event: output\ndata: {"job":"unit","stream":"stderr","line":"Second event"}\n\n',
      ),
    );
    await visible("Second event");
    const final = structuredClone(data["/ci/runs/job-3"]);
    final.run.id = "job-4";
    data["/ci/runs/job-4"] = final;
    stream.enqueue(new TextEncoder().encode('event: run-finished\ndata: {"passed":true}\n\n'));
    stream.close();
    await visible("Unit tests");
    await press("All runs");
    await idle();
    active = false;
    console.log(
      "Browser CI scopes, connection checks, grants, manual inputs, caches, decisions, retries, jobs and SSE passed",
    );
  }
  return { route, replay };
};
