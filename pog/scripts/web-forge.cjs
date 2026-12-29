const assert = require("node:assert/strict");
module.exports = () => {
  const overview = structuredClone(require("./organization.json")["/git"]);
  const claims = [];
  async function route(req) {
    const path = new URL(req.url).pathname;
    if (path === "/api/org/blue/git") return Response.json({ error: "Denied" }, { status: 403 });
    const prefix = "/api/org/green/git";
    if (path === prefix) return Response.json(overview);
    if (path === prefix + "/repositories") return Response.json({ repositories: [] });
    if (path !== prefix + "/namespace") return;
    assert.equal(req.method, "PUT");
    const { slug } = await req.json();
    claims.push(slug);
    overview.namespace = {
      slug,
      url: overview.forgeUrl + "/" + slug,
      defaultVisibility: "private",
    };
    return Response.json(overview.namespace);
  }
  async function replay(evaluate, wait) {
    const { click, button } = require("./web-cards.cjs")(evaluate, wait);
    const { run, press, check, field } = require("./ui-replay.cjs")(evaluate, "forge");
    await run(() => {
      window.savedOpen = window.open;
      window.forgeLinks = [];
      window.open = (...args) => window.forgeLinks.push(args);
    });
    try {
      await click("Home");
      if (!(await evaluate("!!" + button("Git")))) await click("Delivery");
      await click("Git");
      await wait("!!document.getElementById('git-namespace')", "Unclaimed Git opens settings");
      assert.equal(
        await evaluate("location.pathname+location.search"),
        "/org/green/settings?section=git",
      );
      await field("git-namespace", "example-org");
      await press("Claim");
      await check("claimed", "Open example-org");
      await click("Git");
      await field("git-namespace", "new-example");
      await press("Rename");
      await check("renamed", "Open new-example");
      await click("Git");
      assert.deepEqual(claims, ["example-org", "new-example"]);
      await click("Home");
      await field("home-search", "Git");
      await run(() =>
        [...document.querySelectorAll("button")]
          .find((b) => b.innerText.includes("Hosted Git"))
          .click(),
      );
      await field("home-search", "");
      await run(() =>
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }),
        ),
      );
      await wait("!!document.getElementById('command-palette-input')", "Command palette");
      await field("command-palette-input", ">go to git");
      await run(() =>
        [...document.querySelectorAll("#palette-list [role=option]")]
          .find((b) => b.innerText.includes("Go to Git"))
          .click(),
      );
      assert.equal(await evaluate("location.pathname"), "/org/green/home");
      assert.deepEqual(
        await evaluate("window.forgeLinks"),
        ["example-org", "new-example", "new-example", "new-example"].map((slug) => [
          overview.forgeUrl + "/" + slug,
          "_blank",
          "noopener,noreferrer",
        ]),
      );
      console.log(
        "Browser Git claim, rename and external links from sidebar, Home and palette passed",
      );
    } finally {
      await run(() => {
        window.open = window.savedOpen;
        delete window.savedOpen;
        delete window.forgeLinks;
      });
    }
  }
  return { route, replay };
};
