const assert = require("node:assert/strict");

exports.readOnly = async (evaluate, route) => {
  const { run, wait, scrollPanelEnd } = require("./ui-replay.cjs")(evaluate, "allocation-readonly");
  await run((route) => {
    if (!window.__comparisonSettings) throw Error("Expected fixture settings");
    sessionStorage.setItem("fixture-allocation", "1");
    window.__membershipRequests = 0;
    window.__organizationReplay = (method, path) => {
      if (method === "GET" && path === "/api/org/fixture/team/me") {
        window.__membershipRequests++;
        return { permissions: ["costs:read", "org:settings:read"] };
      }
    };
    location.hash = route;
  }, route);
  await wait(
    "Read-only allocation",
    (text) => text.includes("Allocation rules") && text.includes("#5"),
  );
  assert(await evaluate("window.__membershipRequests > 0"));
  assert(await evaluate("document.querySelector('input[aria-label=\"Tag key\"]').disabled"));
  assert.deepEqual(
    await run(() =>
      [...document.querySelectorAll("button")]
        .filter(
          (button) =>
            ["Add rule", "Remove", "Save policy"].includes(button.innerText.trim()) ||
            button.getAttribute("aria-label")?.startsWith("Move rule"),
        )
        .map((button) => button.innerText),
    ),
    [],
  );
  await scrollPanelEnd("Allocation rules");
};
