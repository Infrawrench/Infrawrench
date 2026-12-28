module.exports = async (evaluate, capture) => {
  const { check, press, run, field } = require("./ui-replay.cjs")(
    evaluate,
    "org-tool-jit-access",
    capture,
  );
  const scroll = (bottom) =>
    run((bottom) => {
      let el = [...document.querySelectorAll("button")].find((b) => b.innerText === "Save policy");
      while (el && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement;
      if (el) el.scrollTop = bottom ? el.scrollHeight : 0;
    }, bottom);
  await press("Manage policies");
  await check("policies", "Viewer · Payments");
  await press("New policy");
  await check("new", "What may be requested");
  await field("Name", "Release access");
  await field("Project", "payments");
  await field("Filter roles", "read");
  await field("Role", "reader");
  await press("Add");
  await check("target", "Remove");
  await scroll(true);
  await check("requirements", "Policy is on");
  await press("Cancel");
  await press("Edit");
  await scroll(false);
  await check("edit", "Remove");
  await press("Cancel");
};
