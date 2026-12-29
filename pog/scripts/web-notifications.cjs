const assert = require("node:assert/strict");

// No outbound connections. Each delivery returns synthetic counts from this
// window's own protocol handler, including intentionally incomplete responses.
module.exports = () => {
  let active = false;
  const data = structuredClone(require("./organization.json"));
  const email = data["/alert-email/settings"];
  email.memberDomains = ["office.example"];
  email.suppressions = [{ id: "entry/one", email: "person@example.test", createdAt: "2026-10-01" }];
  data["/api/push/devices"] = [];
  data["/push/recipients"] = [];
  data["/accounts"] = [{ id: "one", displayName: "Shared fixture account" }];
  const existing = {
    id: "saved-1",
    name: "Ops rotation",
    enabled: true,
    position: 0,
    conditions: [{ field: "severity", op: "gte", severity: "warning" }],
    destinations: [{ kind: "slack", channelId: "infra" }],
    continueOnMatch: false,
    quietHours: {
      timezone: "UTC",
      startMinute: 1200,
      endMinute: 420,
      days: [1, 2, 3, 4, 5],
      urgentOverride: null,
    },
    escalation: { afterMinutes: 30, destinations: [{ kind: "on-call", scheduleId: "ops" }] },
  };
  const rules = Object.assign(data["/alert-rules"], {
    rules: [{ ...existing, id: "default" }],
    accounts: [{ id: "prod", displayName: "Production", pluginId: "aws" }],
    slackChannels: [{ id: "infra", name: "infra" }],
    msTeamsWebhooks: [{ id: "sec", label: "Security" }],
    onCallSchedules: [{ id: "ops", name: "Ops on-call" }],
    members: [{ userId: "one", email: "office@office.example", name: "Office" }],
    memberDomains: ["office.example"],
    emailAvailable: true,
    emailSettings: { externalPolicy: "member-domains", allowedDomains: ["partner.example"] },
  });
  data["/paging-providers/destinations"] = {
    accounts: [
      {
        accountId: "paging",
        displayName: "Fixture provider",
        targets: [{ id: "finance", name: "Finance" }],
        onCallSources: [{ id: "support", name: "Support" }],
      },
    ],
  };
  data["/alert-rules/deliveries"] = [
    {
      id: "example",
      trigger: "budgetAlerts",
      state: "held",
      title: "Fixture alert",
      ruleName: "Ops rotation",
      deliverAfter: "2026-12-01T03:00:00Z",
    },
  ];
  const subs = data["/event-subscriptions"].subscriptions;
  const history = [];
  const sink = {
    accountId: "prod",
    resourceTypeId: "topic",
    resourceId: "team-bus",
    pluginName: "GCP",
    accountName: "Production",
    resourceTypeName: "Pub/Sub topic",
    resourceName: "Team bus",
  };
  data["/event-subscriptions/catalog"] = {
    eventTypes: [
      {
        type: "incident.declared",
        label: "Incident declared",
        category: "reliability",
        carriesCost: false,
      },
      {
        type: "incident.resolved",
        label: "Incident resolved",
        category: "reliability",
        carriesCost: false,
      },
      { type: "cost.anomaly.detected", label: "Cost anomaly", category: "cost", carriesCost: true },
    ],
  };
  data["/event-subscriptions/options"] = {
    accounts: [{ id: "prod", name: "Production" }],
    environments: ["production"],
    sinks: [sink],
    canSubscribeToCost: false,
  };
  const digest = data["/digest"];
  digest.narrativeAvailable = false;
  const recipients = data["/digest/recipients"];
  const slack = data["/slack/status"];
  const teams = data["/msteams/status"];
  const twilio = data["/twilio"];
  Object.assign(slack, {
    configured: true,
    installations: [{ id: "workspace/one", teamName: "Fixture workspace" }],
    channels: [{ id: "linked", channelId: "ops", channelName: "ops", isPrivate: false }],
  });
  const channelPicker = "/slack/installations/workspace%2Fone/available-channels";
  data[channelPicker] = {
    channels: [
      { id: "ops", name: "ops", isPrivate: false },
      { id: "finance", name: "finance", isPrivate: true },
    ],
  };
  let failure;
  let resume;
  const reject = (operation, error, hold = false) => {
    failure = { operation, error, hold };
  };
  const release = () => {
    resume?.();
    resume = undefined;
  };
  const writes = [];
  const reads = [];
  const latest = (operation, body = null) => assert.deepEqual(writes.at(-1), { operation, body });
  async function route(req) {
    if (!active) return;
    const path = new URL(req.url).pathname.replace(/^\/api\/org\/green/, "");
    const operation = req.method + " " + path;
    if (
      !/^\/(alert-email\/settings|alert-email\/suppressions|push|api\/push\/devices|slack|msteams|twilio|accounts|paging-providers|alert-rules|event-subscriptions|digest|changes\/alert-settings|quotas\/settings|extended-support\/settings|expiring\/settings)(\/|$)/.test(
        path,
      )
    )
      return;
    const body =
      req.method === "GET" || req.method === "DELETE" ? null : await req.json().catch(() => null);
    if (req.method === "GET") reads.push(path);
    else writes.push({ operation, body });
    if (failure?.operation === operation) {
      const { error, hold } = failure;
      failure = undefined;
      if (hold)
        await new Promise((r) => {
          resume = r;
        });
      return Response.json({ error }, { status: 403 });
    }
    if (req.method === "GET" && Object.hasOwn(data, path)) return Response.json(data[path]);
    if (operation === "GET /event-subscriptions/deliveries") {
      const url = new URL(req.url);
      if (url.search !== "?subscriptionId=sub%2Fone&limit=50")
        return Response.json({ error: "Delivery query mismatch" }, { status: 400 });
      return Response.json({ deliveries: history });
    }
    if (operation === "POST /event-subscriptions") {
      const subscription = {
        ...body,
        id: "sub/one",
        destinationLabel: "Team bus",
        secretHint: body.destination.kind === "webhook" ? "0001" : "",
      };
      subs.push(subscription);
      return Response.json({
        subscription,
        secret: body.destination.kind === "webhook" ? "synthetic-one-time-value" : null,
      });
    }
    if (operation === "PUT /event-subscriptions/sub%2Fone") {
      Object.assign(subs[0], body);
      return Response.json({ subscription: subs[0] });
    }
    if (operation === "DELETE /event-subscriptions/sub%2Fone") {
      subs.length = 0;
      history.length = 0;
      return new Response(null, { status: 204 });
    }
    if (operation === "POST /event-subscriptions/sub%2Fone/test") {
      const delivery = {
        id: "test/one",
        test: true,
        eventType: "infrawrench.test",
        attemptCount: 1,
        createdAt: "2026-12-12T00:00:00Z",
        state: "succeeded",
        responseStatus: 202,
        responseExcerpt: "Fixture accepted",
        attempts: [{ at: "2026-12-12T00:00:01Z", status: 202, durationMs: 130 }],
        payload: { id: "test/one", fixture: true },
      };
      history.unshift(delivery);
      return Response.json({ delivery });
    }
    if (operation === "POST /event-subscriptions/deliveries/test%2Fone/redeliver") {
      Object.assign(history[0], { state: "retrying", nextAttemptAt: "2026-12-12T00:03:00Z" });
      return Response.json({ ok: true });
    }
    if (operation === "POST /event-subscriptions/sub%2Fone/reroll-secret") {
      Object.assign(subs[0], {
        secretHint: "0002",
        previousSecretExpiresAt: "2026-12-13T00:00:00Z",
      });
      return Response.json({ secret: "synthetic-replacement-value" });
    }
    if (operation === "DELETE /alert-email/suppressions/entry%2Fone") {
      email.suppressions = [];
      return new Response(null, { status: 204 });
    }
    if (operation === "DELETE /api/push/devices/own%2Fone") {
      data["/api/push/devices"] = [];
      return new Response(null, { status: 204 });
    }
    if (operation === "POST /slack/channels") {
      slack.channels.push({ id: "linked/new", ...body });
      return Response.json({ ok: true });
    }
    if (operation === "POST /slack/test")
      return Response.json({ channelCount: slack.channels.length, succeeded: 1 });
    if (
      operation === "DELETE /slack/channels/linked" ||
      operation === "DELETE /slack/channels/linked%2Fnew"
    ) {
      slack.channels = slack.channels.filter(
        (ch) => !operation.endsWith("/" + encodeURIComponent(ch.id)),
      );
      return new Response(null, { status: 204 });
    }
    if (operation === "DELETE /slack/installations/workspace%2Fone") {
      slack.installations = [];
      slack.channels = [];
      return new Response(null, { status: 204 });
    }
    if (operation === "POST /msteams/webhooks") {
      teams.webhooks.push({ id: "hook/one", label: body.label, urlHint: "…example" });
      return Response.json({ ok: true });
    }
    if (operation === "DELETE /msteams/webhooks/hook%2Fone") {
      teams.webhooks = [];
      return new Response(null, { status: 204 });
    }
    if (operation === "POST /msteams/test")
      return Response.json({ webhookCount: teams.webhooks.length, succeeded: 1 });
    if (operation === "PUT /twilio") {
      const { accountSid, authToken, ...fields } = body;
      if (accountSid && authToken) twilio.credentialsConfigured = true;
      Object.assign(twilio, fields);
      return Response.json({ ok: true });
    }
    if (operation === "POST /twilio/recipients") {
      data["/twilio/recipients"].push({ id: "recipient/one", ...body });
      return Response.json({ ok: true });
    }
    if (operation === "DELETE /twilio/recipients/recipient%2Fone") {
      data["/twilio/recipients"] = [];
      return new Response(null, { status: 204 });
    }
    if (operation === "POST /twilio/test")
      return Response.json({ attempted: 1, recipientCount: 1 });
    if (operation === "POST /push/test") return Response.json({ attempted: 1, succeeded: 1 });
    if (operation === "POST /alert-rules/adopt-defaults") {
      rules.rules = [structuredClone(existing)];
      rules.usingDefaults = false;
      return Response.json({ ok: true });
    }
    if (operation === "PUT /alert-rules") {
      rules.rules = body.rules.map((rule, i) => ({
        ...rule,
        id: rule.id || "added-" + i,
        position: i,
      }));
      rules.usingDefaults = false;
      return Response.json({ rules: rules.rules });
    }
    if (operation === "POST /digest/send") {
      Object.assign(digest, {
        lastStatus: "partial",
        lastAttemptAt: "2026-12-01T08:00:00Z",
        lastSentWeekStart: "2026-11-30",
        nextAttemptAt: "2026-12-01T09:00:00Z",
        attemptCount: 2,
        lastError: "One failed delivery",
      });
      return Response.json({
        attempted: 2,
        succeeded: 1,
        slack: { attempted: 1, succeeded: 0 },
        teams: { attempted: 0, succeeded: 0 },
        email: { attempted: 1, succeeded: 1 },
      });
    }
    if (operation === "POST /digest/recipients") {
      recipients.recipients.push({ id: "recipient/new", email: body.email });
      return Response.json({ ok: true });
    }
    if (
      operation === "DELETE /digest/recipients/recipient-42" ||
      operation === "DELETE /digest/recipients/recipient%2Fnew"
    ) {
      recipients.recipients = recipients.recipients.filter(
        (r) => !operation.endsWith("/" + encodeURIComponent(r.id)),
      );
      return new Response(null, { status: 204 });
    }
    if (req.method === "PUT" && Object.hasOwn(data, path))
      return Response.json(Object.assign(data[path], body));
    return Response.json({ error: "Missing notification fixture " + operation }, { status: 404 });
  }
  async function replay(evaluate, waitFor, debug) {
    const { atSize, pointerClick } = require("./web-input.cjs")(evaluate, debug);
    const { button } = require("./web-cards.cjs")(evaluate, waitFor);
    const { press, field, check, run, wait, delay } = require("./ui-replay.cjs")(
      evaluate,
      "notifications",
    );
    const state = (id) =>
      run((id) => {
        const el = document.getElementById(id);
        return el ? { value: el.value, disabled: el.disabled, checked: el.checked } : null;
      }, id);
    const disabled = (label) =>
      run(
        (label) =>
          [...document.querySelectorAll("button")].find((b) => b.innerText.trim() === label)
            ?.disabled,
        label,
      );
    const commit = async (id, value) => {
      await field(id, value);
      await run((id) => {
        const input = document.getElementById(id);
        input.focus();
        input.blur();
      }, id);
      await delay(150);
    };
    active = true;
    try {
      await evaluate(
        '[...document.querySelectorAll("button")].findLast(el=>el.innerText.trim()==="Settings").click()',
      );
      await waitFor('document.body.innerText.includes("Notifications")', "Settings");
      await press("Notifications");
      await check("channels", "Fixture workspace");
      const channels = await run(() =>
        [...document.querySelectorAll('[aria-label="Notification connections"] button')].map(
          (button) => ({
            name: button.getAttribute("aria-label"),
            text: button.innerText.trim().replace(/\s+/g, " "),
          }),
        ),
      );
      assert.equal(channels.length, 5);
      for (const { name, text } of channels) assert.equal(name, text);
      const selectChannel = (title) => {
        const entry = channels.find(({ name }) => name.startsWith(title + " "));
        assert.ok(entry, "Missing connection " + title);
        return press(entry.name);
      };
      reject("GET " + channelPicker, "Cannot list channels");
      await press("Add a channel");
      await check("picker-error", "Cannot list channels");
      await press("Add a channel");
      await wait("Slack options", async () => Boolean(await state("slack-channel")));
      assert.deepEqual(
        await run(() => [...document.getElementById("slack-channel").options].map((o) => o.value)),
        ["", "finance"],
      );
      assert.equal(await disabled("Add channel"), true);
      await field("slack-channel", "finance");
      await press("Add channel");
      await check("linked", "#finance");
      latest("POST /slack/channels", {
        installationId: "workspace/one",
        channelId: "finance",
        channelName: "finance",
        isPrivate: true,
      });
      await press("Send test message");
      await check("test-slack", "Posted to 1/2 channel(s).");
      latest("POST /slack/test");
      await press("Remove");
      await check("removed-slack", "#finance", "#ops");
      latest("DELETE /slack/channels/linked");
      await atSize(805, 675, async () => {
        const tabs = await run(() => {
          const row = document.querySelector('[aria-label="Notification settings"]');
          return [row.scrollWidth > row.clientWidth, row.scrollHeight === row.clientHeight];
        });
        assert.deepEqual(tabs, [true, true], "Notification tabs should scroll horizontally");
        await evaluate(`void ${button("Disconnect")}.scrollIntoView({block:"center"})`);
        await pointerClick(button("Disconnect"), "Disconnect in narrow settings");
      });
      await check("disconnected", "Add to Slack", "Fixture workspace");
      latest("DELETE /slack/installations/workspace%2Fone");
      reject("GET /alert-email/settings", "Cannot read email settings");
      await selectChannel("Email");
      await check("email-error", "Cannot read email settings");
      await press("Retry");
      await check("email-loaded", "office.example");
      assert.equal(await disabled("Save"), true);
      assert.equal(await disabled("Add"), true);
      await field("email-domain", "bad domain");
      await press("Add");
      await check("bad-domain", "That doesn't look like a domain name.");
      await field("email-domain", "@Z.EXAMPLE");
      await press("Add");
      await field("email-domain", "a.example");
      await press("Add");
      await field("email-any");
      assert.equal(await state("email-domain"), null);
      await field("email-member-domains");
      await check("domains", "z.example");
      await selectChannel("Microsoft Teams");
      await check("teams", "How do I get one?");
      assert.equal(await disabled("Add channel"), true);
      assert.equal(await disabled("Send test message"), true);
      await press("How do I get one?");
      await check("teams-help", "The URL is a credential");
      await field("teams-label", "Finance alerts");
      await field("teams-url", "https://fixture.invalid/test-hook");
      await selectChannel("Email");
      await check("draft", "a.example");
      reject("PUT /alert-email/settings", "Email change denied", true);
      await press("Save");
      await wait("Pending email request", () => Boolean(resume));
      assert.equal(await disabled("Saving…"), true);
      release();
      await check("save-failed", "Email change denied");
      await press("Save");
      await check("saved", "Saved.", "Email change denied");
      latest("PUT /alert-email/settings", {
        externalPolicy: "member-domains",
        allowedDomains: ["a.example", "z.example"],
      });
      assert.equal(await disabled("Save"), true);
      await press("Resume");
      await check("resume", "Nobody has unsubscribed", "person@example.test");
      latest("DELETE /alert-email/suppressions/entry%2Fone");
      await selectChannel("Microsoft Teams");
      await check("teams-draft", "The URL is a credential");
      assert.equal((await state("teams-label")).value, "Finance alerts");
      assert.equal((await state("teams-url")).value, "https://fixture.invalid/test-hook");
      reject("POST /msteams/webhooks", "Webhook rejected");
      await press("Add channel");
      await check("teams-error", "Webhook rejected");
      assert.equal((await state("teams-url")).value, "https://fixture.invalid/test-hook");
      await press("Add channel");
      await check("teams-added", "…example", "Webhook rejected");
      latest("POST /msteams/webhooks", {
        label: "Finance alerts",
        url: "https://fixture.invalid/test-hook",
      });
      assert.equal((await state("teams-url")).value, "");
      await press("Send test message");
      await check("teams-test", "Posted to 1/1 channel(s).");
      await press("Remove");
      await check("teams-removed", "Add channel", "…example");
      latest("DELETE /msteams/webhooks/hook%2Fone");
      await selectChannel("SMS & voice");
      await check("phone", "Save settings");
      assert.equal(await disabled("Send test page"), true);
      await field("twilio-account", " synthetic-id ");
      await field("twilio-token", " synthetic-token ");
      await field("twilio-failures", "5");
      await field("recipient-name", " On call ");
      await field("recipient-phone", " +10000000000 ");
      await field("Voice call");
      await press("Add recipient");
      await check("recipient-added", "On call", "No recipients yet.");
      latest("POST /twilio/recipients", {
        displayName: "On call",
        phoneNumber: "+10000000000",
        sms: true,
        voice: false,
      });
      assert.equal((await state("twilio-token")).value, " synthetic-token ");
      const settings = {
        enabled: false,
        fromNumber: null,
        failureThreshold: 5,
        windowMinutes: 15,
        cooldownMinutes: 60,
      };
      await field("recipient-name", "Next");
      reject("PUT /twilio", "Credentials rejected");
      await press("Save settings");
      await check("phone-failure", "Credentials rejected");
      await press("Save settings");
      await check("phone-saved", "Saved.", "Credentials rejected");
      latest("PUT /twilio", {
        ...settings,
        accountSid: "synthetic-id",
        authToken: "synthetic-token",
      });
      assert.equal((await state("twilio-token")).value, "");
      assert.equal((await state("recipient-name")).value, "Next");
      await press("Save settings");
      await check("keep-stored", "Saved.");
      latest("PUT /twilio", settings);
      await press("Send test page");
      await check("phone-test", "Sent 1 message(s) to 1 recipient(s).");
      latest("POST /twilio/test");
      await press("Remove");
      await check("phone-removed", "No recipients yet.");
      latest("DELETE /twilio/recipients/recipient%2Fone");
      reject("GET /push/recipients", "Roster restricted");
      await selectChannel("Mobile app");
      await check("personal-push", "No devices registered.", "Members receiving push");
      assert.equal(await disabled("Send test push"), true);
      const sync = "notify-push-syncIncidents";
      reject("PUT /push/preferences", "Push preference denied");
      await field(sync);
      await check("push-failed", "Push preference denied");
      assert.equal((await state(sync)).checked, true);
      await field(sync);
      await check("push-saved", "No devices registered.", "Push preference denied");
      latest("PUT /push/preferences", { mutedTriggers: ["syncIncidents"] });
      assert.equal((await state(sync)).checked, false);
      await selectChannel("Email");
      await check("no-leak", "a.example", "Saved.");
      data["/api/push/devices"] = [
        { id: "own/one", deviceName: "Fixture phone", platform: "ios", lastSeenAt: "2026-12-01" },
      ];
      await selectChannel("Mobile app");
      await check("push-device", "Fixture phone");
      await press("Send test push");
      await check("test-push", "Delivered 1/1 test notification(s).");
      latest("POST /push/test");
      await press("Remove");
      await check("removed", "No devices registered.", "Fixture phone");
      latest("DELETE /api/push/devices/own%2Fone");
      await selectChannel("Email");
      await check("email-restored", "a.example");
      await field("email-any");
      reject("PUT /alert-email/settings", "Stale email denial", true);
      await press("Save");
      await wait("Pending write", () => Boolean(resume));
      await selectChannel("Mobile app");
      await check("changed-pane", "No devices registered.");
      release();
      await check("stale", "No devices registered.", "Stale email denial");
      await press("Alerts & digest");
      await check("alerts", "Shared fixture account");
      assert.ok(reads.includes("/accounts"));
      assert.equal((await state("digest-disabled-narrative")).disabled, true);
      await field("watch-account-one");
      latest("PUT /changes/alert-settings", { accountIds: ["one"] });
      await field("watch-account-one");
      latest("PUT /changes/alert-settings", { accountIds: [] });
      reject("PUT /expiring/settings", "Expired session");
      await field("/expiring/settingsenabled");
      await check("expiry-rejected", "Expired session");
      assert.equal((await state("/expiring/settingsenabled")).checked, false);
      await field("/expiring/settingsenabled");
      await check("expiry-accepted", "Expiry radar", "Expired session");
      latest("PUT /expiring/settings", { enabled: true });
      const threshold = "/quotas/settingsthreshold";
      reject("PUT /quotas/settings", "Quota change denied");
      await commit(threshold, "75");
      await check("quota-rejected", "Quota change denied");
      assert.equal((await state(threshold)).value, "80");
      await commit(threshold, "75.6");
      latest("PUT /quotas/settings", { threshold: 0.76 });
      assert.equal((await state(threshold)).value, "76");
      await commit("/quotas/settingsrunwayDays", "387");
      latest("PUT /quotas/settings", { runwayDays: 90 });
      await commit("/expiring/settingsleadDays", "-1");
      latest("PUT /expiring/settings", { leadDays: 1 });
      await commit("/changes/alert-settingsminChanges", "1001");
      latest("PUT /changes/alert-settings", { minChanges: 1000 });
      const before = writes.length;
      await commit("/extended-support/settingsleadDays", "421");
      await check("invalid-days", "Enter a whole number of days from 1 to 365.");
      assert.equal(writes.length, before);
      await commit("/extended-support/settingsleadDays", "30");
      latest("PUT /extended-support/settings", { leadDays: 30 });
      reject("PUT /digest", "Digest change denied");
      await field("digest-day", "2");
      await check("digest-rejected", "Digest change denied");
      assert.equal((await state("digest-day")).value, "1");
      await field("digest-day", "7");
      latest("PUT /digest", { sendDay: 7 });
      await field("digest-hour", "22");
      latest("PUT /digest", { sendHour: 22 });
      await field("digest-zone", "Europe/London");
      latest("PUT /digest", { timezone: "Europe/London" });
      await check(
        "digest-scheduled",
        "Sends every Sunday at 22:00 Europe/London",
        "Digest change denied",
      );
      await press("Remove");
      await check("remove-email", "No email recipients.", "finance@example.test");
      latest("DELETE /digest/recipients/recipient-42");
      assert.equal(await disabled("Add"), true);
      await field("digest-recipient", "finance@example.test");
      reject("POST /digest/recipients", "Email rejected");
      await press("Add");
      await check("digest-email-rejected", "Email rejected");
      assert.equal((await state("digest-recipient")).value, "finance@example.test");
      await press("Add");
      await check("digest-added", "finance@example.test", "Email rejected");
      latest("POST /digest/recipients", { email: "finance@example.test" });
      assert.equal((await state("digest-recipient")).value, "");
      await press("Remove");
      await check("remove-new", "No email recipients.");
      latest("DELETE /digest/recipients/recipient%2Fnew");
      reject("POST /digest/send", "Digest unavailable");
      await press("Send now");
      await check("send-rejected", "Digest unavailable");
      await press("Send now");
      await check(
        "digest-result",
        "Sent to 1/2 destination(s): Slack 0/1, Teams 0/0, email 1/1.",
        "Digest unavailable",
      );
      latest("POST /digest/send");
      await check("attempt-status", "Last digest only partly delivered.");
      await check("attempt-detail", "One failed delivery");
      const attempt = await run((value) => new Date(value).toLocaleString(), digest.lastAttemptAt);
      const retry = await run((value) => new Date(value).toLocaleString(), digest.nextAttemptAt);
      await check(
        "attempt-schedule",
        `Last attempt ${attempt} (attempt 2) · week of 2026-11-30 · retrying ${retry}.`,
      );
      assert.deepEqual(reads.slice(-2), ["/digest", "/digest/recipients"]);
      await press("Routing");
      await check("recent-alerts", "Budgets · Held for quiet hours · Ops rotation");
      await check("defaults", "Start from the default and edit it");
      const oldWrites = writes.length;
      await field("Name of rule 1", "Unsaved rename");
      await press("Discard changes");
      await check("discard", "Start from the default and edit it");
      assert.equal((await state("rule-default-name")).value, existing.name);
      assert.equal(writes.length, oldWrites);
      await press("Start from the default and edit it");
      await check("adopted", "Add rule", "Start from the default and edit it");
      latest("POST /alert-rules/adopt-defaults");
      assert.equal((await state("rule-saved-1-name")).value, existing.name);
      await press("Add rule");
      await check("new-rule", "Rule name is required");
      assert.equal(await disabled("Save rules"), true);
      await field("Name of rule 2", "Finance");
      await check("condition-required", "A condition must list at least one value");
      await field("rule-new-1-c0-budgetAlerts");
      await check("drop-warning", "No destinations.");
      await field("rule-new-1-msteams:sec");
      await field("rule-new-1-stop");
      await field("rule-new-1-address", "other@outside.example");
      await run(() =>
        [...document.querySelectorAll("button[aria-label='Add email address']")].at(-1).click(),
      );
      await check("domain-policy", "This organization only allows alert email to its own domains.");
      await field("rule-new-1-address", "office@office.example");
      await run(() =>
        [...document.querySelectorAll("button[aria-label='Add email address']")].at(-1).click(),
      );
      await check("to-member", "Office", "This organization only allows");
      await press("Move rule 2 up");
      assert.equal((await state("rule-new-1-name")).value, "Finance");
      await field("Condition to add", "amountCents");
      await press("Add condition");
      await field("Amount in dollars", "150.25");
      await press("Quiet hours");
      await field("Hold matching alerts during a window");
      await field("Quiet hours timezone", "UTC");
      await field("Sun");
      await field("Quiet hours start", "21:05");
      await press("Escalation");
      await field("Escalate if nobody acknowledges");
      await check("invalid-escalation", "Escalation needs at least one destination");
      assert.equal(await disabled("Save rules"), true);
      await field("rule-new-1-escalation-push");
      await field("Minutes to wait before escalating", "20");
      assert.equal(await disabled("Save rules"), false);
      latest("POST /alert-rules/adopt-defaults");
      const added = {
        name: "Finance",
        enabled: true,
        position: 1,
        conditions: [
          { field: "trigger", op: "in", values: ["budgetAlerts"] },
          { field: "amountCents", op: "gte", cents: 15025 },
        ],
        destinations: [
          { kind: "msteams", webhookId: "sec" },
          { kind: "email-member", userId: "one" },
        ],
        continueOnMatch: true,
        quietHours: {
          timezone: "UTC",
          startMinute: 1265,
          endMinute: 480,
          days: [1, 2, 3, 4, 5, 6],
          urgentOverride: "critical",
        },
        escalation: { afterMinutes: 20, destinations: [{ kind: "push" }] },
      };
      reject("PUT /alert-rules", "Cannot save routing");
      await press("Save rules");
      await check("reject-routing", "Cannot save routing");
      latest("PUT /alert-rules", { rules: [added, existing] });
      assert.equal((await state("rule-new-1-name")).value, "Finance");
      await press("Save rules");
      await check("save-routing", "Add rule", "Save rules");
      latest("PUT /alert-rules", { rules: [added, existing] });
      assert.equal((await state("rule-added-0-name")).value, "Finance");
      await press("Delete rule 1, Finance");
      await check("pending-delete", "Save rules");
      await press("Discard changes");
      assert.equal((await state("rule-added-0-name")).value, "Finance");
      await press("Event subscriptions");
      await check("event-list", "No event subscriptions yet.");
      const beforeEvents = writes.length;
      await press("Add subscription");
      await press("Create subscription");
      await check("missing-name", "Give the subscription a name.");
      await field("event-name", "Alerts bus");
      await field("event-url", "http://fixture.invalid/receiver");
      await press("Create subscription");
      await check("bad-url", "Webhook URLs must use https.");
      await field("event-url", "https://fixture.invalid/receiver");
      await press("Create subscription");
      await check("cost-denied", "Receiving every event includes cost events");
      await field("event-all");
      await check("cost-filter", "Needs costs:read");
      assert.equal((await state("event-type-cost.anomaly.detected")).disabled, true);
      assert.equal((await state("event-type-incident.declared")).checked, true);
      await field("event-type-incident.resolved");
      await field("event-account-prod");
      await field("event-severity", "warning");
      await field("event-env-production");
      await field("event-environment", "  staging ");
      await press("Add");
      assert.equal((await state("event-env-staging")).checked, true);
      assert.equal(writes.length, beforeEvents);
      const input = {
        name: "Alerts bus",
        enabled: true,
        destination: { kind: "webhook", url: "https://fixture.invalid/receiver" },
        minSeverity: "warning",
        eventTypes: ["incident.declared"],
        accountIds: ["prod"],
        environments: ["production", "staging"],
      };
      reject("POST /event-subscriptions", "Destination rejected");
      await press("Create subscription");
      await check("rejected", "Destination rejected");
      assert.equal((await state("event-name")).value, input.name);
      latest("POST /event-subscriptions", input);
      await press("Create subscription");
      await check("show-once", "Copy the signing secret now.", "Destination rejected");
      latest("POST /event-subscriptions", input);
      assert.equal((await state("subscription-secret")).value, "synthetic-one-time-value");
      assert.equal(await disabled("Send test event"), true);
      await press("How to verify a request");
      await check("receiver-info", "Infrawrench-Signature");
      await press("I have stored it");
      await check("dismissed", "Secret ending 0001", "Copy the signing secret");
      assert.equal(await state("subscription-secret"), null);
      await press("Turn off");
      await check("toggle-off", "Turn on");
      latest("PUT /event-subscriptions/sub%2Fone", { ...input, enabled: false });
      await press("Edit");
      await check("editing", "Edit subscription");
      assert.equal((await state("event-publish")).disabled, true);
      assert.equal((await state("event-type-incident.declared")).checked, true);
      await field("event-name", "Renamed");
      await field("event-enabled");
      await press("Save");
      await check("edited", "Renamed", "Edit subscription");
      latest("PUT /event-subscriptions/sub%2Fone", { ...input, name: "Renamed" });
      await press("Deliveries");
      await check("empty-history", "Nothing sent yet.");
      await press("Deliveries");
      await check("collapse", "Send test event", "Recent deliveries");
      await press("Send test event");
      await check("test-delivered", "Test delivered (HTTP 202).");
      latest("POST /event-subscriptions/sub%2Fone/test");
      await press("Show delivery test/one");
      await check("attempts", "130 ms");
      await check("response", "Fixture accepted");
      await press("Redeliver");
      await check("redelivered", "Queued. It goes out within a minute.");
      await check("history-refresh", "Retrying");
      latest("POST /event-subscriptions/deliveries/test%2Fone/redeliver");
      await press("Refresh deliveries");
      await check("manual-refresh", "Next attempt");
      const previous = writes.length;
      await press("Reroll secret");
      await check("rotate-confirm", "The current secret keeps working for 24 hours");
      await press("Cancel");
      await press("Delete");
      await check("remove-confirm", "Delete Renamed? Its delivery log goes with it.");
      await press("Cancel");
      assert.equal(writes.length, previous);
      await press("Reroll secret");
      await press("Reroll secret");
      await check("rotated", "previous secret valid until");
      latest("POST /event-subscriptions/sub%2Fone/reroll-secret");
      assert.equal((await state("subscription-secret")).value, "synthetic-replacement-value");
      await press("Channels");
      await check("channel-restored", "Your mobile notifications");
      assert.equal(await state("subscription-secret"), null);
      await press("Event subscriptions");
      await check("reopened", "Secret ending 0002", "Copy the signing secret");
      assert.equal(await state("subscription-secret"), null);
      await press("Delete");
      await press("Delete");
      await check("removed", "No event subscriptions yet.", "Renamed");
      latest("DELETE /event-subscriptions/sub%2Fone");
      await press("Add subscription");
      await field("event-name", "Publish");
      await field("event-publish");
      await field("event-all");
      await press("Create subscription");
      await check("missing-sink", "Pick an account and a resource");
      await field("event-sink", "prod|topic|team-bus");
      await press("Create subscription");
      await check("published", "Team bus", "Reroll secret");
      latest("POST /event-subscriptions", {
        name: "Publish",
        enabled: true,
        destination: {
          kind: "publish",
          accountId: "prod",
          resourceTypeId: "topic",
          resourceId: "team-bus",
        },
        minSeverity: null,
        eventTypes: ["incident.declared", "incident.resolved"],
        accountIds: [],
        environments: [],
      });
      assert.equal(await state("subscription-secret"), null);
      console.log(
        "Browser notifications, drafts, delivery results, alert thresholds, digest schedule, routing and event subscriptions passed",
      );
    } finally {
      release();
      active = false;
    }
  }
  return { route, replay };
};
