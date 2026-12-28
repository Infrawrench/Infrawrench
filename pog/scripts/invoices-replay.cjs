module.exports = async function invoicesReplay(evaluate, capture) {
  const { run, press, check, delay } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-invoices",
    capture,
  );
  const scroll = async (label, bottom = true) => {
    await run(
      (label, bottom) => {
        const root = document.querySelector("[role=dialog]") ?? document;
        const el = [root, ...root.querySelectorAll("div")].find(
          (el) =>
            el.scrollHeight > el.clientHeight &&
            el.innerText?.includes(label) &&
            ["auto", "scroll"].includes(getComputedStyle(el).overflowY),
        );
        if (!el) throw Error("Cannot scroll " + label);
        el.scrollTop = bottom ? el.scrollHeight : 0;
      },
      label,
      bottom,
    );
    await delay(200);
  };
  await press("New customer");
  await check("customer", "Billing address");
  await scroll("Pricing");
  await check("pricing", "Save the customer");
  await press("Cancel");
  await press("Edit");
  await check("edit", "Contact name");
  await scroll("Pricing");
  await check("customer-end", "Preview against that month");
  await press("Cancel");
  await press("Raise invoice");
  await check("raise", "Raise draft");
  await press("Cancel");
  await press("Assign in bulk");
  await check("assign", "Spend that moves");
  await press("Cancel");
  await press("Billing profiles");
  await check("profiles", "New profile");
  await press("New profile");
  await check("profile", "Profile name");
  await scroll("Upload logo");
  await check("profile-end", "Upload logo");
  await press("Cancel");
  await press("Edit");
  await check("profile-edit", "Profile name");
  await press("Cancel");
  await press("Unassigned spend", true);
  await check("spend", "COST CENTRE OR ACCOUNT");
  await run(() => document.querySelector('[aria-label="Select Data"]').click());
  await check("selected", "Assign 1 selected");
  await press("Assign 1 selected", true);
  await delay(700);
  await check("preview", "Billed to now");
  await press("Cancel");
  await press("Invoices and customers");
  await press("draft", true);
  await check("draft", "Delete draft");
  await press("All invoices");
  await press("INV-2026-0002", true);
  await check("issued", "Download CSV");
  await press("Void");
  await check("void", "Reason (required)");
  await press("Cancel");
  await press("All invoices");
  await press("INV-2026-0001", true);
  await check("sent", "Send again");
};
