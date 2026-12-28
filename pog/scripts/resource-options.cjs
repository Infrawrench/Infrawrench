module.exports = async function options(evaluate, capture, name) {
  const { press, check, delay } = require("./ui-replay.cjs")(evaluate, name, capture);
  if (name.endsWith("-job")) {
    await check("job", "Heartbeat");
    await press("Heartbeat");
    await check("watch", "No heartbeat watches");
    await press("Watch with a heartbeat");
    await check("watch-editor", "Create heartbeat");
    return;
  }
  await check("overview", "Boot disk", "Suppressed");
  await press("Records");
  await check("records", "192.0.2.1");
  await press("Edit www");
  await check("record", "Save changes");
  await press("Cancel");
  await press("Schedule");
  await check("schedule", "No transition scheduled");
  await press("Edit");
  await delay(500);
  await check("timing", "Edit sleep schedule");
  await press("Cancel");
};
