// Exercise the controlled number field in the DOM. Repeated invalid values
// clamp to the same number, so a change to the backing signal cannot be assumed.
module.exports = async function checkBilling() {
  const field = () => document.getElementById("billing-slots");
  const button = (text) =>
    [...document.querySelectorAll("button")].find((el) => el.textContent.trim() === text);
  const tick = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
  for (const [raw, expected] of [
    ["26", 25],
    ["27", 25],
    ["0", 1],
    ["", 1],
    ["3.75", 3],
    ["3.9", 3],
  ]) {
    const input = field();
    input.focus();
    input.value = raw;
    input.dispatchEvent(new InputEvent("input", { bubbles: true, data: raw }));
    await tick();
    if (field().value !== String(expected)) {
      throw Error(
        "After " +
          JSON.stringify(raw) +
          " the slot field showed " +
          JSON.stringify(field().value) +
          ", expected " +
          expected,
      );
    }
    if (!button("Buy for $" + expected * 100 + " (2 years)"))
      throw Error("Incorrect purchase total for " + expected);
  }
  button("Buy for $300 (2 years)").click();
  const org = document.getElementById("billing-installation");
  org.value = "67";
  org.dispatchEvent(new Event("change", { bubbles: true }));
  await tick();
  button("Verify").click();
  return window.billingCalls;
};
