// All billing writes are intercepted inside the desktop settings fixture.
// Its handlers record the requested action and fail without providing a URL.
const assert = require("node:assert/strict");
const plans = require("../billing-plans.json");

module.exports = async (evaluate, capture) => {
  const { run, wait, press, field, check } = require("../ui-replay.cjs")(
    evaluate,
    "billing",
    capture,
  );
  assert.equal(
    await run(() => window.__comparisonSettings === true && window.__billingFixture === true),
    true,
    "The isolated billing transport must be active",
  );
  const calls = () => run(() => window.__billingCalls ?? []);
  const attempt = async (label, path, stage, body = null) => {
    const count = (await calls()).length;
    await press(label);
    const message = path === "portal" ? "Simulated portal stopped" : "Simulated checkout stopped";
    await check(stage, message);
    assert.deepEqual((await calls()).slice(count), [
      { path: "/api/org/fixture/billing/" + path, body },
    ]);
  };
  const plan = async (name, marker) => {
    await run(
      (data) => sessionStorage.setItem("fixture-billing", JSON.stringify(data)),
      plans[name],
    );
    await press("Roles");
    await wait(
      "Left billing",
      (text) =>
        !text.includes("Simulated checkout stopped") && !text.includes("Simulated portal stopped"),
    );
    await press("Billing");
    await check(name.slice("billing-".length), marker);
  };
  const quantity = async (value, expected) => {
    await field("Slots", value);
    await wait("Updated slot quantity", (text) =>
      text.includes("Buy for $" + expected * 100 + " (2 years)"),
    );
    assert.equal(
      await run(() => document.querySelector('input[type="number"][max="25"]').value),
      String(expected),
    );
  };
  try {
    await attempt("Upgrade to Pro - $50/seat/month", "checkout", "upgrade-error");
    await plan("billing-prepaid", "Buy for $100 (2 years)");
    await quantity("26", 25);
    await quantity("27", 25);
    await check("limit", "Buy for $2500 (2 years)");
    await quantity("0", 1);
    await quantity("", 1);
    await quantity("3.75", 3);
    await quantity("3.9", 3);
    await check("quantity", "Buy for $300 (2 years)");
    await attempt("Buy for $300 (2 years)", "capacity/checkout", "capacity-error", { quantity: 3 });
    await attempt("Invoices & payment methods", "portal", "portal-error");
    await attempt("Add monthly seats - $50/seat/month", "checkout", "monthly-offer-error");
    await plan("billing-monthly", "Manage subscription");
    await wait(
      "Slot history",
      (text) => text.includes("Refunded") && text.includes("Expired") && text.includes("$50.25"),
    );
    await attempt("Manage subscription", "portal", "manage-error");
  } finally {
    await run(() => sessionStorage.removeItem("fixture-billing"));
  }
};
