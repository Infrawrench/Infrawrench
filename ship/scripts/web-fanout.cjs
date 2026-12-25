const assert = require("node:assert/strict");
const examples = require("./tools.json");
const root = "/api/org/green/ssh-fanout/";
module.exports = () => {
  let snippets = [...examples["/ssh-fanout/snippets"].snippets];
  const runs = [];
  return {
    async route(req) {
      const url = new URL(req.url);
      if (!url.pathname.startsWith(root)) return;
      const action = req.method + " " + url.pathname.slice(root.length);
      if (action === "GET targets") return Response.json(examples["/ssh-fanout/targets"]);
      if (action === "GET snippets") return Response.json({ snippets });
      if (action === "POST snippets") {
        const row = { ...(await req.json()), id: "saved" };
        snippets.push(row);
        return Response.json({ id: row.id });
      }
      if (action === "DELETE snippets/saved") {
        snippets = snippets.filter((s) => s.id !== "saved");
        return Response.json({ ok: true });
      }
      if (action === "POST run") {
        const override = req.headers.get("x-change-freeze-override");
        runs.push({ override, body: await req.json() });
        if (override !== "true")
          return Response.json({ error: "Example change freeze" }, { status: 423 });
        return Response.json(examples["POST /ssh-fanout/run"]);
      }
      return Response.json({ error: "Unexpected Fan-out request" }, { status: 404 });
    },
    async replay(evaluate) {
      const { field, press, check } = await require("./fanout-replay.cjs")(
        evaluate,
        undefined,
        true,
      );
      const body = {
        command: "uname -r",
        username: "deploy",
        sshKeyId: examples["/ssh-keys"][0].id,
        targets: examples["/ssh-fanout/targets"].targets
          .filter((t) => t.running)
          .map(({ id, kind }) => ({ id, kind })),
      };
      assert.deepEqual(runs, [
        { body, override: null },
        { body, override: null },
        { body, override: "true" },
      ]);
      await press("Save as snippet");
      await field("Snippet name", " Example command ");
      await press("Save");
      await check("saved", "Example command");
      assert.deepEqual(snippets[1], { id: "saved", name: "Example command", command: "uname -r" });
      await field("Delete saved snippet", "saved");
      await press("Cancel");
      assert.equal(snippets.length, 2);
      await field("Delete saved snippet", "saved");
      await press("Delete");
      await check("deleted", "Run command…", "Example command");
      assert.equal(snippets.length, 1);
      assert.equal(runs.length, 3);
      console.log(
        "Browser SSH Fan-out filters, immutable confirmation, explicit freeze override, diffs and snippets passed",
      );
    },
  };
};
