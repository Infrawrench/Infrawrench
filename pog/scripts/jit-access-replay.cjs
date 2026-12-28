module.exports = async (evaluate, capture) => {
  const { check, press, field, run, wait } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-jit-access",
    capture,
  );
  const scroll = (bottom) =>
    run((bottom) => {
      let el = [...document.querySelectorAll("button")].find(
        (b) => b.innerText === "Manage policies",
      );
      while (el && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement;
      if (el) el.scrollTop = bottom ? el.scrollHeight : 0;
    }, bottom);
  await check("list", "Check release configuration.");
  await scroll(true);
  await check("bottom", "Duplicate request.");
  await scroll(false);
  await press("Request access");
  await check("form", "Example user (team@example.org)");
  await field("Role / Project", "1");
  await press("2h");
  await field("Reason (required)", "Review this change");
  await field("Ticket (required)", "OPS-189");
  await check("filled", "Send request");
  await field("Policy", "audit");
  await check("pick", "Pick yourself from the list");
  await field("Pick who receives the grant", "auditor");
  await check("chosen", "Ticket (optional)");
  await press("Cancel");
  await check("cancelled", "Request access", "Send request");
};
