// Executed inside the sandboxed renderer with synthetic metadata only.
module.exports = function checkSecrets() {
  const field = (id) => document.getElementById("wf-secret-" + id);
  const input = (id, value) => {
    const element = field(id);
    if (id !== "name" && (element.type !== "password" || element.autocomplete !== "new-password")) {
      throw Error("Secret field is not masked");
    }
    element.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    if (id !== "name" && document.body.innerText.includes(value)) throw Error("Visible secret");
  };
  const click = (text) => {
    const el = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
    if (!el) throw Error("Missing control " + text);
    el.click();
  };
  input("name", "invalid..name");
  input("value", "synthetic initial");
  click("Add and assign");
  if (window.actions.length || !document.body.innerText.includes("JavaScript identifiers")) {
    throw Error("Invalid name accepted");
  }
  input("name", "stripe.apiKey");
  click("Add and assign");
  if (field("name").value || field("value").value) throw Error("Draft was retained");
  click("Rotate value");
  input("replacement", "discard draft");
  click("Cancel");
  click("Rotate value");
  if (field("replacement").value) throw Error("Canceled value was retained");
  input("replacement", "synthetic rotated");
  click("Save value");
  click("Rotate value");
  input("replacement", "delete draft");
  click("Delete");
  if (field("replacement") || window.actions.length !== 2)
    throw Error("Deletion skipped confirmation");
  if (
    !document
      .querySelector('[role="dialog"]')
      ?.textContent.includes(
        'Delete workflow secret "API_TOKEN"? It will be unassigned from workflows.',
      )
  )
    throw Error("Missing deletion warning");
  click("Cancel");
  if (window.actions.length !== 2) throw Error("Secret removed on cancel");
  click("Delete");
  click("Confirm deletion");
  return window.actions;
};
