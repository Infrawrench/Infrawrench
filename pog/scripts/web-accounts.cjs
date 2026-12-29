// Drive the compiled application, including the shell and nested modal state.
module.exports = async function checkAccountForm() {
  const buttons = () => Array.from(document.querySelectorAll("button"));
  const button = (label) => {
    const found = buttons().find((el) => el.innerText.trim() === label);
    if (!found)
      throw Error("Missing button " + label + " in " + document.body.innerText.slice(0, 500));
    return found;
  };
  const click = (label) => button(label).click();
  const field = (key) => {
    const el = document.getElementById("add-account-" + key);
    if (!el) throw Error("Missing field " + key);
    return el;
  };
  const type = (key, value) => {
    const el = field(key);
    el.focus();
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    if (field(key).value !== value) throw Error("Input reset " + key);
  };
  const expectPickerFocus = async () => {
    for (let i = 0; i < 30; i++) {
      if (
        document.getElementById("add-account-plugin-search") &&
        document.activeElement === field("plugin-search")
      )
        return;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    throw Error("The plugin picker did not receive focus");
  };
  click("Manage accounts");
  for (let i = 0; i < 100 && !buttons().some((el) => el.innerText.trim() === "Add account"); i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  click("Add account");
  await expectPickerFocus();
  const picker = () => field("plugin-search").closest('[role="dialog"]');
  const width = () => field("plugin-search").getBoundingClientRect().width;
  const full = width();
  if (full < 390 || full > 410 || !picker()) throw Error("Provider picker width " + full);
  type("plugin-search", " Amazon Web");
  if (picker().innerText.includes("Amazon Web Services") || width() >= full)
    throw Error("Picker did not shrink for the empty result");
  type("plugin-search", "amazon WEB");
  if (width() >= full || field("plugin-search") !== document.activeElement)
    throw Error("Filtering lost focus or failed to resize the picker");
  click("Amazon Web Services");
  if (!button("Add account").disabled) throw Error("Empty form was enabled");
  type("name", "Example");
  type("field-accessKeyId", "fixture-id");
  if (!button("Add account").disabled) throw Error("Partial form was enabled");
  type("field-secretAccessKey", "fixture-only");
  const key = field("field-secretAccessKey");
  if (key.type !== "password" || key.getAttribute("aria-label") !== "Secret Access Key")
    throw Error("Unlabelled or unmasked key");
  if (button("Add account").disabled) throw Error("Complete form not enabled");
  type("field-region", "Ohio");
  const all = document.querySelectorAll('[role="option"]');
  if (all.length !== 1 || !all[0].innerText.includes("us-east-2")) throw Error("Region filter");
  all[0].click();
  const choose = (label) =>
    buttons()
      .find((el) => el.getAttribute("role") === "checkbox" && el.innerText.trim() === label)
      .click();
  choose("Infrastructure");
  choose("Observability");
  if (document.body.innerText.includes("Resource inventory")) throw Error("App scope ignored");
  type("name", "Updated");
  if (
    document.body.innerText.includes("Resource inventory") ||
    !document.body.innerText.includes("Cost reporting")
  )
    throw Error("App selection did not survive typing");
  click("Back");
  await expectPickerFocus();
  if (field("plugin-search").value !== "amazon WEB")
    throw Error("Back did not restore the filtered picker");
  click("Amazon Web Services");
  if (
    field("name").value ||
    field("field-secretAccessKey").value ||
    field("field-region").value ||
    !document.body.innerText.includes("Resource inventory")
  )
    throw Error("Selecting the same plugin reused an earlier draft");
  click("Back");
  type("plugin-search", "Algolia");
  click("Algolia");
  if (
    button("Advanced options").getAttribute("aria-expanded") !== "true" ||
    !field("field-analyticsRegion").parentElement.innerText.includes("United States")
  )
    throw Error("The provider's prefilled advanced option was hidden");
  click("Advanced options");
  type("name", "Another draft");
  if (
    button("Advanced options").getAttribute("aria-expanded") !== "false" ||
    document.getElementById("add-account-field-analyticsRegion")
  )
    throw Error("Editing the form reopened a deliberately collapsed section");
  click("Back");
  type("plugin-search", "Dynatrace");
  click("Dynatrace");
  type("name", "Fixture two");
  type("field-environmentUrl", "https://example.test");
  type("field-apiToken", "fixture token");
  type("field-platformToken", "different token");
  click("Advanced options");
  type("field-accountUuid", "fixture-plan");
  type("field-oauthClientId", "fixture-client");
  type("field-oauthClientSecret", "fixture-secret");
  type("field-caCert", "first line\nsecond line");
  for (const [name, value] of [
    ["apiToken", "fixture token"],
    ["oauthClientId", "fixture-client"],
    ["platformToken", "different token"],
    ["accountUuid", "fixture-plan"],
  ]) {
    if (field("field-" + name).value !== value) throw Error("Aliased field " + name);
  }
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  click("Manage accounts");
  for (let i = 0; i < 100 && !buttons().some((el) => el.innerText.trim() === "Add account"); i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  click("Add account");
  await expectPickerFocus();
  type("plugin-search", "Dynatrace");
  click("Dynatrace");
  if (field("name").value || field("field-apiToken").value)
    throw Error("Account form retained data");
  return true;
};
