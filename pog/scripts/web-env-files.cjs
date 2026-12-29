const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
module.exports = () => {
  const data = structuredClone(require("./tools.json")),
    prefix = "/api/org/green";
  const commits = [],
    sources = [],
    resolved = [],
    writes = [],
    created = [];
  let active = false,
    deny = false,
    failWrite = true,
    clash = false;
  const secrets = data["/workflow-secrets"];
  const fixtureValue = "synthetic-value-only";
  async function route(req) {
    if (!active) return;
    const url = new URL(req.url);
    if (!url.pathname.startsWith(prefix)) return;
    const path = url.pathname.slice(prefix.length);
    if (path === "/github-issues/branches") return Response.json(["main", "release"]);
    if (path === "/workflow-secrets") {
      if (req.method === "GET") return Response.json(secrets);
      const { name } = await req.json();
      const row = { id: "test-key", name, hasValue: false };
      created.push(name);
      secrets.push(row);
      return Response.json(row, { status: 201 });
    }
    if (path === "/workflow-secrets/test-key/value") {
      assert.equal(req.method, "PUT");
      writes.push((await req.json()).value === fixtureValue);
      if (failWrite) {
        failWrite = false;
        return Response.json({ error: "Rejected " + fixtureValue }, { status: 409 });
      }
      return Response.json(Object.assign(secrets.at(-1), { hasValue: true }));
    }
    if (!path.startsWith("/env-files/")) return;
    if (path === "/env-files/repos" && deny) {
      deny = false;
      return Response.json({ error: "Not available" }, { status: 503 });
    }
    if (req.method === "GET") {
      if (path === "/env-files/repo-file") {
        assert.equal(url.searchParams.get("repo"), "example/checkout");
        assert.equal(url.searchParams.get("installationId"), "42");
      }
      if (path === "/env-files/sources") {
        assert.equal(url.searchParams.get("limit"), "50");
        if (url.searchParams.get("q") === "old") {
          await delay(700);
          return Response.json({ sources: [] });
        }
      }
      return Response.json(data[path]);
    }
    const body = await req.json();
    if (path === "/env-files/describe") {
      sources.push(body.source);
      return Response.json(data["POST " + path]);
    }
    if (path === "/env-files/resolve") {
      resolved.push(body);
      return Response.json({
        environment: body.environment,
        values: [{ key: "TOKEN", value: fixtureValue }],
        dotenv: "TOKEN=" + fixtureValue + "\n",
        problems: [{ line: 3, key: "SKIP", message: "No matching resource" }],
      });
    }
    assert.equal(path, "/env-files/commit");
    commits.push(body);
    if (clash) {
      clash = false;
      return Response.json({ error: "The file changed upstream" }, { status: 409 });
    }
    const direct = body.mode === "commit";
    if (direct)
      Object.assign(data["/env-files/repo-file"], { content: body.content, sha: "a".repeat(40) });
    return Response.json({
      mode: body.mode,
      branch: direct ? "main" : "review",
      commitSha: "a".repeat(40),
      commitUrl: "https://example.invalid/latest",
      pullRequest: direct ? null : { number: 14, url: "https://example.invalid/pr" },
    });
  }
  async function replay(evaluate, wait, debug) {
    const { atSize, pointerTarget } = require("./web-input.cjs")(evaluate, debug);
    const { click, button } = require("./web-cards.cjs")(evaluate, wait);
    const { run, check, field, press, text } = require("./ui-replay.cjs")(evaluate, "env-files");
    const ready = () =>
      wait(
        "!document.querySelector('[role=dialog]')&&document.querySelector('#env-files-repo')&&!" +
          button("New file") +
          "?.disabled",
        "editor idle",
      );
    const id = (name) => "document.getElementById(" + JSON.stringify(name) + ")";
    active = true;
    deny = true;
    if (!(await evaluate("!!" + button("Environment files")))) await click("Delivery");
    await click("Environment files");
    await check("failed", "Not available");
    await press("Retry");
    await wait("!!" + id("env-files-repo"), "repositories");
    await require("./env-files-replay.cjs")(evaluate);
    await ready();
    await press("Shared");
    await ready();
    await atSize(805, 675, async () => {
      const remove = button("Remove DATABASE_URL");
      await evaluate(remove + '.scrollIntoView({block:"center"})');
      await pointerTarget(remove, "Remove resource variable");
      await pointerTarget(button("By id"), "Resource variable binding mode");
    });
    await run(() => {
      document.getElementById("env-files-literal-0").focus();
      for (const value of ["a", "ab", "abc", "final-edit"]) {
        const field = document.getElementById("env-files-literal-0");
        if (field !== document.activeElement)
          throw Error("Focus lost while typing " + value.length);
        field.value = value;
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }
      Array.from(document.querySelectorAll("button"))
        .find((b) => b.innerText.trim() === "File")
        .click();
    });
    await check("typed", "Download .infraenv");
    const source = await evaluate(id("env-files-text") + ".value");
    assert.ok(
      source.includes("final-edit"),
      "Last keystroke did not reach the file, state index " +
        ["NODE_ENV = development", "NODE_ENV = a\n", "NODE_ENV = abc", "final-edit"].findIndex(
          (s) => source.includes(s),
        ),
    );
    assert.ok(source.includes('secret("CHECKOUT_TOKEN")'), "Existing secret reference changed");
    assert.ok(source.includes("DB_HOST"), "Output not added with its suggested key");
    await field("File contents", source + "\ninvalid line");
    await check("error", "Expected KEY = value");
    assert.ok(await evaluate(button("Download .env") + ".disabled"));
    await press("Variables");
    await check("discard", "drop the lines");
    await press("Cancel");
    assert.ok(await evaluate(id("env-files-text") + ".value.includes('invalid line')"));
    await field("File contents", source);
    await press("Variables");
    await ready();
    await press("New file");
    await check("guard", "Discard the changes");
    await press("Cancel");
    await press("Add variable");
    await ready();
    await check("missing", "Name the variable");
    await field("env-files-key-4", "NODE_ENV");
    await check("duplicate", "variable is set twice");
    await field("env-files-key-4", "NEW_KEY");
    await field("env-files-source-4", "secret");
    await field("env-files-secret-4", ":new");
    await check("secret", "Create secret");
    await field("env-files-secret-value", fixtureValue);
    await press("Create secret");
    await check("retry", "Retry to set it", fixtureValue);
    await press("Retry");
    await ready();
    assert.deepEqual(created, ["NEW_KEY"]);
    assert.deepEqual(writes, [true, true]);
    await wait(id("env-files-secret-4") + "?.value==='NEW_KEY'", "Assigned secret");
    await press("Add resource output");
    await field("Search resources", "old");
    await delay(300);
    await field("Search resources", "checkout");
    await check("resource", "Postgres · Database");
    await delay(550);
    await press("Checkout", true);
    await field("Pin by id");
    await press("Connection URL", true);
    await ready();
    await press("Download .env");
    await field("Environment", "preview");
    await run(() => {
      window.mockAnchor = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        window.testFilename = this.download;
      };
    });
    try {
      await press("Download");
      await check("partial", "No matching resource", fixtureValue);
      assert.equal(await evaluate("window.testFilename"), ".env");
      assert.equal(resolved[0].environment, "preview");
      assert.ok(resolved[0].source.includes('secret("NEW_KEY")'));
      await press("Close");
    } finally {
      await run(() => {
        HTMLAnchorElement.prototype.click = window.mockAnchor;
        delete window.mockAnchor;
      });
    }
    await press("Commit");
    await press("Open pull request");
    await check("pr", "Opened pull request #14");
    await press("Done");
    assert.equal(commits[0].mode, "pull-request");
    await press("Commit");
    await field("Commit to main");
    clash = true;
    await press("Commit");
    await check("clash", "changed upstream");
    await press("Reload the file from GitHub");
    await check("reload", "Discard your changes");
    await press("Cancel");
    await press("Commit");
    await field("Commit to main");
    await press("Commit");
    await check("direct", "Committed to main");
    await press("Done");
    await ready();
    assert.ok(await evaluate(button("Commit") + ".disabled"));
    assert.equal(commits[2].sha, "d".repeat(40));
    assert.ok(commits.every((body) => !body.content.includes(fixtureValue)));
    assert.ok(sources.length > 0 && sources.every((s) => !s.includes(fixtureValue)));
    assert.ok(!(await run((value) => JSON.stringify(localStorage).includes(value), fixtureValue)));
    await press("New file");
    await check("new", "No variables yet.");
    await press("Import");
    await field("File contents", "[env]\nIMPORTED = yes");
    await press("Import");
    await wait(id("env-files-literal-0") + "?.value==='yes'", "Imported value");
    active = false;
    console.log(
      "Browser Environment files editing, scopes, secret retry, partial download and commit conflict handling passed",
    );
  }
  return { route, replay };
};
