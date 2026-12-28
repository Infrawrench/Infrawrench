// The matching GPUI replay consumes these same request bodies and responses.
const assert = require("node:assert/strict");
const cases = require("./organization-settings-scenes.json");

module.exports = async (evaluate, capture, name) => {
  const { run, wait, press, field, check } = require("./ui-replay.cjs")(evaluate, name, capture);
  const button = (label, property) =>
    run(
      (label, property) => {
        const target = [...document.querySelectorAll("button")].find(
          (b) => b.innerText.trim() === label,
        );
        return property === "disabled" ? target?.disabled : target?.getAttribute(property);
      },
      label,
      property,
    );
  if (name === "settings-approvals") {
    await wait("Approval inbox", (t) => t.includes("Publish report"));
    assert.equal(await evaluate("window.__comparisonApprovals === true"), true);
    await press("Deny");
    await wait(
      "Empty inbox",
      (t) => t.includes("Nothing waiting.") && !t.includes("Publish report"),
    );
    assert.deepEqual(await evaluate("window.__approvalDecision"), {
      id: "review-17",
      decision: "deny",
    });
    await capture("approvals-empty");
    return;
  }
  assert.equal(await evaluate("window.__comparisonSettings === true"), true);
  // Install the response before clicking. The desktop client still constructs
  // each request, including its path, duration, booleans and ordered user IDs.
  async function action(step, label, expected, missing = "") {
    const frame = cases[step] ?? {
      request: {
        method: "GET",
        path: "/credential-hygiene?windowDays=" + step.slice(0, -1),
        body: null,
      },
      responses: {},
    };
    const wanted = await run(
      (frame, step) => {
        const { request, responses } = frame;
        if (step === "covered") {
          for (const key of ["startsAt", "endsAt"]) {
            const date = new Date(request.body[key]).toISOString();
            request.body[key] = date;
            responses["/on-call/overrides"].overrides[0][key] = date;
          }
        }
        const current = Object.assign((window.__organizationResponses ??= {}), responses);
        window.__organizationMatched = [];
        window.__organizationReplay = (method, url, body) => {
          const prefix = "/api/org/fixture";
          if (!url.startsWith(prefix + "/")) return;
          const path = url.slice(prefix.length);
          if (path === request.path && method === request.method) {
            window.__organizationMatched.push({ method, path, body: body ?? null });
            if (method !== "GET") return { ok: true };
          }
          if (method === "GET" && Object.hasOwn(current, path))
            return structuredClone(current[path]);
        };
        return request;
      },
      frame,
      step,
    );
    await press(label);
    await wait(step, () => evaluate("window.__organizationMatched.length > 0"));
    await check(step, expected, missing);
    assert.deepEqual(await evaluate("window.__organizationMatched"), [wanted], step);
  }
  if (name === "settings-access-requests") {
    await press("Request access");
    await check("form", "resources:write");
    assert.equal(await button("Request", "disabled"), true);
    assert.equal(
      await run(
        () =>
          document.querySelector('label[title="Your role already grants this"] input')?.disabled,
      ),
      true,
    );
    await field("resources:write");
    await press("2h");
    await field("access-reason", "Restore the staging database");
    assert.equal(await button("Request", "disabled"), false);
    assert.equal(await button("2h", "aria-pressed"), "true");
    await check("draft", "For how long");
    await action("requested", "Request", "Restore the staging database", "For how long");
    await action(
      "withdrawn",
      "Withdraw",
      "Inspect staging infrastructure",
      "Restore the staging database",
    );
    await action("approved", "Approve", "Active elevations");
    await action("revoked", "End now", "Ended early by Ada Example", "Active elevations");
    await action("denied", "Deny", "Denied by Ada Example");
  } else if (name === "settings-on-call") {
    await press("New rotation");
    await field("Time zone", "UTC");
    await field("Handover time", "08:30");
    await field("Shift length (days)", "2");
    await field("First shift starts", "2027-01-10");
    await press("Save");
    await check("invalid", "A name is required.");
    await field("Name", "Staging primary");
    await press("Sam Example");
    await press("Ada Example");
    await field("Rotation is live");
    await check("draft", "Rotation is live");
    await action("created", "Save", "Staging primary", "Rotation is live");
    await press("Edit");
    await field("Name", "Weekend primary");
    await field("Rotation is live");
    await action("edited", "Save", "Weekend primary", "Rotation is live");
    await action("shifts", "Weekend primary", "Sam Example", "No upcoming shifts.");
    await press("Arrange cover");
    await field("Who is covering", "test-profile");
    await field("From", "2027-01-10T09:00");
    await field("Until", "2027-01-10T13:30");
    await check("cover", "Save cover");
    await action("covered", "Save cover", "Ada Example", "Save cover");
    await action("cancelled", "Cancel", "Sam Example", "Ada Example");
    await action("deleted", "Delete", "No rotations yet.");
  } else if (name === "settings-credential-hygiene") {
    for (const label of ["30d", "180d", "365d"]) {
      await action(label, label, "Nothing to flag.");
      assert.equal(await button(label, "aria-pressed"), "true");
    }
  } else throw Error("Unknown organization settings scene " + name);
};
