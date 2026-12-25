const assert = require("node:assert/strict");

module.exports = () => {
  const report = structuredClone(require("./organization.json")["/tag-policy/compliance"]);
  const writes = [];
  let active = false;
  let failure = "Policy unavailable";
  let resume;

  async function route(req) {
    if (!active) return;
    const path = new URL(req.url).pathname.replace(/^\/api\/org\/green/, "");
    if (req.method === "GET" && path === "/tag-policy/compliance") {
      if (failure) {
        const message = failure;
        failure = "";
        return Response.json({ error: message }, { status: 503 });
      }
      return Response.json(report);
    }
    if (req.method === "PUT" && path === "/tag-policy") {
      const body = await req.json();
      writes.push(body);
      if (writes.length === 1) {
        await new Promise((resolve) => {
          resume = resolve;
        });
        return Response.json({ error: "Policy rejected" }, { status: 409 });
      }
      report.policy = body;
      report.accounts[0].score = 60;
      report.accounts[0].compliant = 6;
      return Response.json(body);
    }
    if (req.method === "GET" && ["/cost-centres", "/cost-centres/rules"].includes(path)) {
      return Response.json([]);
    }
  }

  async function replay(evaluate, waitFor) {
    const { run, press, field, check, wait } = require("./ui-replay.cjs")(evaluate, "tag-policy");
    const value = (id) => run((id) => document.getElementById(id)?.value, id);
    active = true;
    try {
      await run(() =>
        [...document.querySelectorAll("button")]
          .findLast((el) => el.innerText.trim() === "Settings")
          .click(),
      );
      await waitFor('document.body.innerText.includes("Break-glass Access")', "Settings");
      await press("Tag Policy");
      await check("load-error", "Policy unavailable", "Save policy");
      await check("allocation-still-visible", "Cost centres & showback");
      await press("Retry");
      await check("loaded", "90%", "Policy unavailable");
      assert.equal(await value("tag-key-saved-0"), "owner");
      assert.equal(await value("tag-values-saved-0"), "ops, platform");
      await press("+ Add required tag");
      await field("tag-key-new-0", " env ");
      await field("tag-values-new-0", "prod,  staging,  , ");
      await field("tag-enforce");
      await press("Save policy");
      await wait("first policy write", () => !!resume);
      assert.equal(
        await run(
          () =>
            [...document.querySelectorAll("button")].find((b) => b.innerText === "Saving…")
              ?.disabled,
        ),
        true,
      );
      resume();
      resume = undefined;
      await check("rejected", "Policy rejected");
      assert.equal(await value("tag-key-new-0"), " env ");
      assert.equal(await value("tag-values-new-0"), "prod,  staging,  , ");
      assert.equal(await run(() => document.getElementById("tag-enforce").checked), true);
      await press("Save policy");
      await check("saved", "60%", "Policy rejected");
      const expected = {
        requiredTags: [
          { key: "owner", allowedValues: ["ops", "platform"] },
          { key: "env", allowedValues: ["prod", "staging"] },
        ],
        enforceOnCreate: true,
      };
      assert.deepEqual(writes, [expected, expected]);
      assert.equal(await value("tag-key-saved-1"), "env");
      await press("Remove");
      assert.equal(await value("tag-key-saved-1"), "env");
      failure = "Refresh failed";
      await press("Saved. Save again");
      await check("refresh-failed", "Policy saved. Couldn’t refresh compliance.");
      assert.equal(await value("tag-key-saved-0"), "env");
      assert.deepEqual(writes[2], { ...expected, requiredTags: expected.requiredTags.slice(1) });
      await press("Saved. Save again");
      await check("resaved", "Saved. Save again", "Couldn’t refresh compliance");
      assert.equal(writes.length, 4);
      assert.deepEqual(writes[3], writes[2]);
      console.log(
        "Browser tag policy load recovery, enforcement, write retry, removal and compliance refresh passed",
      );
    } finally {
      resume?.();
      active = false;
    }
  }

  return { route, replay };
};
