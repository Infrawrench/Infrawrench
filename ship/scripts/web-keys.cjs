const assert = require("node:assert/strict");

module.exports = () => {
  const raw = structuredClone(require("./organization.json"));
  const writes = [];
  let active = false;
  let reject = true;
  const prefix = "/api/org/green";
  async function route(req) {
    if (!active) return;
    const path = new URL(req.url).pathname;
    if (!path.startsWith(prefix + "/")) return;
    const uri = path.slice(prefix.length);
    if (!/^\/(?:api-keys|ssh-keys|ci\/access)(?:\/|$)/.test(uri)) return;
    if (req.method === "GET") return Response.json(raw[uri] ?? []);
    const body = await req.json().catch(() => null);
    writes.push({ uri, method: req.method, body });
    if (uri === "/api-keys") {
      if (reject) {
        reject = false;
        return Response.json({ error: "Test key rejected" }, { status: 400 });
      }
      return Response.json({ id: "new", key: "synthetic-one-time-value" });
    }
    if (uri.endsWith("/rotate")) return Response.json({ id: "rotated", key: "synthetic-rotated" });
    if (uri.endsWith("/revoke")) {
      raw["/api-keys"][0].revokedAt = "2026-01-12";
      return Response.json({ ok: true });
    }
    if (uri === "/ssh-keys/import") return Response.json({ id: "imported", ...body });
    if (uri === "/ssh-keys" && req.method === "POST")
      return Response.json({
        id: "new",
        privateKey: "synthetic-generated",
        publicKey: "test-public",
      });
    if (uri.startsWith("/ci/access/ssh-keys/")) {
      raw["/ci/access"].sshKeys = body.enabled ? [{ ...body, sshKeyId: uri.split("/").pop() }] : [];
      return Response.json({ ok: true });
    }
    if (uri.startsWith("/ssh-keys/") && req.method === "DELETE") {
      raw["/ssh-keys"] = raw["/ssh-keys"].filter((k) => k.id !== uri.split("/").pop());
      return Response.json({ ok: true });
    }
    return Response.json({ error: "Unhandled key mutation" }, { status: 400 });
  }

  async function replay(evaluate, wait) {
    active = true;
    const { press, field, check } = require("./ui-replay.cjs")(evaluate, "keys");
    const reveal = async (value) => {
      await wait(
        `document.querySelector("#created-key")?.value===${JSON.stringify(value)}`,
        "one-time result",
      );
      assert.ok(await evaluate("document.querySelector('#created-key').readOnly"));
      await press("Close");
      assert.ok(
        await evaluate(
          `!document.querySelector('#created-key')&&!document.body.innerText.includes(${JSON.stringify(value)})&&!JSON.stringify(localStorage).includes(${JSON.stringify(value)})`,
        ),
      );
    };
    await evaluate(
      `[...document.querySelectorAll("button")].findLast(el=>el.innerText.trim()==="Settings").click()`,
    );
    await wait("document.body.innerText.includes('API Keys')", "settings menu");
    await press("API Keys");
    await check("list", "Release metrics");
    await press("Create API Key");
    await check("empty", "Scopes (0 selected)");
    await press("Create key");
    await check("required", "Name is required");
    await field("Name", "  CLI  ");
    await press("Create key");
    await check("required", "Select at least one scope");
    assert.equal(writes.length, 0);
    await field("Accounts (read)");
    await field("Filter scopes", "costs:write");
    await field("grant-costs:write");
    await check("scope", "Scopes (2 selected)");
    await field("Filter scopes", "absent");
    await check("empty-filter", "No scopes match");
    await press("Create key");
    await check("server-error", "Test key rejected");
    assert.deepEqual(writes.at(-1), {
      uri: "/api-keys",
      method: "POST",
      body: { name: "CLI", scopes: ["accounts:read", "costs:write"] },
    });
    await press("Create key");
    await reveal("synthetic-one-time-value");
    await press("Rotate");
    await reveal("synthetic-rotated");
    assert.equal(writes.at(-1).uri, "/api-keys/test-key/rotate");
    await press("Revoke");
    await check("revoked", "Revoked", "Rotate");
    await press("SSH Keys");
    await check("list", "Build host");
    assert.equal(
      await evaluate(
        `[...document.querySelectorAll('button')].filter(b=>b.innerText.trim()==="Use in CI jobs").length`,
      ),
      1,
    );
    const previous = writes.length;
    await press("Import Key");
    await field("Key name", "Imported");
    await field("Public key", "-----BEGIN OPENSSH PRIVATE KEY-----");
    await press("Import key");
    await check("private", "Paste only the public key.");
    assert.equal(writes.length, previous);
    await field("Public key", "ssh-ed25519 fake");
    await press("Import key");
    await check("saved", "Build host", "Import SSH Key");
    assert.deepEqual(writes.at(-1), {
      uri: "/ssh-keys/import",
      method: "POST",
      body: { name: "Imported", publicKey: "ssh-ed25519 fake" },
    });
    await press("Generate Key");
    await field("Key name", "Example");
    await press("Generate key");
    await reveal("synthetic-generated");
    assert.deepEqual(writes.at(-1), {
      uri: "/ssh-keys",
      method: "POST",
      body: { name: "Example" },
    });
    await press("Use in CI jobs");
    await field("Name in pipelines", "release");
    await field("Repositories", " org/app , org/lib,  ");
    await field("Branches", " main ");
    await press("Use in CI jobs");
    await check("enabled", "Stop using in CI jobs (release)");
    assert.deepEqual(writes.at(-1), {
      method: "PUT",
      uri: "/ci/access/ssh-keys/" + raw["/ssh-keys"][0].id,
      body: {
        enabled: true,
        ciName: "release",
        repos: ["org/app", "org/lib"],
        branchPattern: "main",
      },
    });
    await press("Stop using in CI jobs (release)");
    await check("disabled", "Use in CI jobs");
    assert.deepEqual(writes.at(-1).body, {
      enabled: false,
      ciName: "",
      repos: null,
      branchPattern: null,
    });
    await press("Delete");
    await check("deleted", "Audit", "Build host");
    active = false;
    console.log(
      "API and SSH keys, scope validation, response isolation, CI lending and revocation passed",
    );
  }
  return { route, replay };
};
