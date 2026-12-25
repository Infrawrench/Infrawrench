module.exports = async function checkProviders() {
  const field = (key) => document.getElementById("add-account-field-" + key);
  const button = (caption) =>
    [...document.querySelectorAll("button")].find((b) => b.innerText.trim() === caption);
  const wait = async (check, label) => {
    for (let i = 0; i < 90; i++) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw Error("Provider picker failed at " + label + " after " + window.requests.join(", "));
  };
  const input = (key, value) => {
    const el = field(key);
    el.focus();
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const key = (k) =>
    field("clusterHosts-search").dispatchEvent(
      new KeyboardEvent("keydown", { key: k, bubbles: true }),
    );
  if (field("accountId").tagName !== "INPUT") throw Error("Dependency gating");
  input("apiKey", "o");
  input("apiKey", "old");
  await wait(() => window.release, "first request");
  input("apiKey", "new");
  await wait(() => field("accountId")?.innerText.includes("Account One"), "sole option");
  window.release();
  await new Promise((resolve) => setTimeout(resolve, 60));
  if (!field("accountId").innerText.includes("Account One")) throw Error("Stale response");
  button("Advanced options").click();
  await wait(() => button("Retry"), "provider error");
  if (document.body.innerText.includes("A provider might")) throw Error("Leaked provider details");
  input("clusterHosts", "retired");
  const scroll = document.getElementById("fixtureqdrant-cloud-fields");
  scroll.scrollTop = 120;
  const offset = scroll.scrollTop;
  button("Retry").click();
  await wait(() => field("clusterHosts")?.tagName === "BUTTON", "retried list");
  if (offset && !document.getElementById(scroll.id).scrollTop) throw Error("Jumped to top");
  if (!document.querySelector('[aria-label="Remove retired"]'))
    throw Error("Unknown existing choice lost");
  field("clusterHosts").click();
  input("clusterHosts-search", "Paris");
  key("Enter");
  if (!document.querySelector('[aria-label="Remove Paris (EU)"]')) throw Error("Keyboard pick");
  input("clusterHosts-search", "");
  key("End");
  key("Enter");
  if (!document.querySelector('[aria-label="Remove Toronto"]')) throw Error("Keyboard navigation");
  key("Backspace");
  key("Escape");
  if (field("clusterHosts-search") || document.querySelector('[aria-label="Remove Toronto"]'))
    throw Error("Backspace or Escape");
  button("Add account").click();
  if (window.account?.accountId !== "one" || window.account.clusterHosts !== "retired, eu")
    throw Error("Bad save payload");
  button("Enter manually").click();
  if (field("accountId").value !== "one") throw Error("Lost selected id");
  button("Choose from list").click();
  if (!field("accountId").innerText.includes("Account One"))
    throw Error("Could not return to list");
  return window.requests;
};
