const assert = require("node:assert/strict");
const data = require("./organization.json");

module.exports = function dashboardTest() {
  let grants;
  let schedule;
  let viewer = false;
  let star = false;
  let override = false;
  let sends = 0;
  let renamed;
  let deleteAttempts = 0;
  let removed = false;
  let created;
  let createCount = 0;
  let finishOldSearch;
  let startedOldSearch = false;
  let searched = "";
  let objectStarred = false;
  let reject = true;
  const root = "/api/org/green";
  const list = "/dashboards/ops/notifications";
  return {
    async route(req) {
      const url = new URL(req.url);
      if (!url.pathname.startsWith(root + "/")) return;
      const path = url.pathname.slice(root.length);
      const method = req.method;
      const body = async () => JSON.parse(await req.text());
      if (
        method === "GET" &&
        ["/business-metrics", "/saved-cost-filters", "/cost-scenarios", "/costs/showback"].includes(
          path,
        )
      ) {
        return Response.json(require("./cost-sections.json")[path]);
      }
      if (method === "GET" && ["/costs/status", "/cost-annotations"].includes(path))
        return Response.json(require("./tools.json")[path]);
      if (method === "POST" && path === "/costs/query") return Response.json(data[path]);
      if (path === "/search") {
        if (url.searchParams.get("kinds") !== "all") throw Error("Missing search kinds");
        searched = url.searchParams.get("q");
        if (searched === "old") {
          startedOldSearch = true;
          await new Promise((resolve) => {
            finishOldSearch = resolve;
          });
          return Response.json([{ kind: "cost_report", id: "old", displayName: "Stale result" }]);
        }
        if (searched === "Unavailable")
          return Response.json({ message: "Unavailable" }, { status: 500 });
        const kind = searched?.match(
          /^fixture:(business_metric|saved_cost_filter|scenario_model|budget)$/,
        )?.[1];
        if (kind) {
          return Response.json([{ kind, id: "fixture-" + kind, displayName: "Selection " + kind }]);
        }
        if (searched === "Net & ops")
          return Response.json([
            {
              kind: "cost_report",
              id: "report1",
              displayName: "Network usage",
              subtitle: "Last 30 days",
            },
            { kind: "cost_report", id: "report1", displayName: "Duplicate usage" },
            { kind: "workflow", id: "synced", displayName: "Account sync" },
          ]);
        return Response.json([]);
      }
      if (path === "/starred/cost_report/report1") {
        objectStarred = method === "PUT";
        return Response.json(
          objectStarred
            ? { item: { kind: "cost_report", id: "report1", displayName: "Network usage" } }
            : { ok: true },
        );
      }
      if (path === "/dashboards" && method === "POST") {
        createCount++;
        created = { id: "draft", name: (await body()).name, isDefault: false };
        return Response.json(created);
      }
      if (path === "/dashboards/draft" && method === "DELETE") {
        created = undefined;
        return Response.json({ ok: true });
      }
      if (path === "/dashboards/ops" && method === "DELETE") {
        if (++deleteAttempts === 1)
          return Response.json({ error: "Permission changed" }, { status: 403 });
        removed = true;
        return Response.json({ ok: true });
      }
      if (path === "/dashboards")
        return Response.json([
          { id: "green", name: "Green Dashboard", isDefault: true },
          ...(removed ? [] : [{ id: "ops", name: renamed ?? "Operations", isDefault: false }]),
          ...(created ? [created] : []),
        ]);
      if (path === "/dashboards/ops/rename") {
        renamed = (await body()).name;
        return Response.json({ ok: true });
      }
      if (path === "/dashboards/default/me") {
        override = method === "PUT" && (await body()).dashboardId === "ops";
        return Response.json(
          override
            ? {
                dashboardId: "ops",
                dashboardName: "Operations",
                source: "user",
                userDefaultDashboardId: "ops",
                skipped: [],
              }
            : data["/dashboards/default"],
        );
      }
      if (path === "/starred/dashboard/ops") {
        star = method === "PUT";
        return Response.json(
          star
            ? { item: { kind: "dashboard", id: "ops", displayName: "Operations" } }
            : { ok: true },
        );
      }
      if (path === "/sharing/dashboard/ops") {
        if (method === "PUT") {
          if (reject) {
            reject = false;
            return Response.json({ error: "Permission changed" }, { status: 403 });
          }
          grants = await body();
        }
        return Response.json({
          ...data[path],
          ...grants,
          callerLevel: viewer ? "viewer" : "owner",
        });
      }
      if (path === list || path === list + "/scheduled") {
        if (method === "GET") return Response.json(schedule ? [schedule] : []);
        if (method === "DELETE") {
          schedule = undefined;
          return Response.json({ ok: true });
        }
        schedule = { id: "scheduled", ...(await body()) };
        return Response.json(schedule);
      }
      if (path === list + "/scheduled/send") {
        sends++;
        return Response.json({
          succeeded: 1,
          attempted: 2,
          pdfAttached: true,
          slackFilesUploaded: 0,
        });
      }
      if (path === "/dashboards/ops/pdf") {
        if (!url.searchParams.get("tz"))
          return Response.json({ error: "No time zone" }, { status: 400 });
        return new Response(new Uint8Array([37, 80, 68, 70, 45, 49, 46, 54, 255]), {
          headers: { "Content-Type": "application/pdf" },
        });
      }
      if (
        [
          "/team/members",
          "/team/roles",
          "/dashboards/ops",
          "/dashboards/default",
          "/starred",
          list + "/targets",
        ].includes(path)
      )
        return Response.json(data[path]);
    },
    async replay(evaluate, wait) {
      const run = (fn, ...args) => evaluate(`(${fn.toString()})(...${JSON.stringify(args)})`);
      const text = (label) =>
        wait(`document.body.innerText.includes(${JSON.stringify(label)})`, label);
      const button = async (label) => {
        const selector = `Array.from(document.querySelectorAll("button")).reverse().find(el => !el.disabled && [el.innerText.trim(), el.title, el.getAttribute('aria-label')].includes(${JSON.stringify(label)}))`;
        await wait(`!!(${selector})`, "missing " + label);
        await evaluate(`(${selector}).click()`);
      };
      const field = async (id, v) => {
        await wait(`!!document.getElementById(${JSON.stringify(id)})`, id);
        await run(
          (id, v) => {
            const e = document.getElementById(id);
            if (e.disabled) throw new Error("Field disabled " + id);
            if (e.type === "checkbox") {
              if (e.checked !== v) e.click();
              return;
            }
            e.value = v;
            if (e.value !== v) throw new Error("Invalid option " + id);
            e.dispatchEvent(
              new Event(e.tagName === "SELECT" ? "change" : "input", { bubbles: true }),
            );
          },
          id,
          v,
        );
      };
      await button("Operations");
      const key = (key, meta = false, ctrl = false) =>
        run(
          (key, metaKey, ctrlKey) => {
            document.activeElement.dispatchEvent(
              new KeyboardEvent("keydown", {
                key,
                metaKey,
                ctrlKey,
                bubbles: true,
                cancelable: true,
              }),
            );
          },
          key,
          meta,
          ctrl,
        );
      const openPalette = async () => {
        await key("k", true);
        await wait('document.activeElement?.id==="command-palette-input"', "Palette focus");
      };
      const active = () =>
        evaluate('document.querySelector("[role=option][aria-selected=true]")?.id');
      await openPalette();
      await text("Create budget");
      assert.equal(
        await evaluate(
          'Array.from(document.querySelectorAll("#palette-list [role=option]")).every(row => row.ariaLabel?.length > 0)',
        ),
        true,
      );
      await field("command-palette-input", ">");
      await key("ArrowUp");
      assert.equal(await active(), "palette-option-0");
      await key("PageDown");
      assert.equal(await active(), "palette-option-5");
      await key("PageUp");
      assert.equal(await active(), "palette-option-0");
      await key("End");
      await wait(
        'document.getElementById("palette-list").scrollTop>0',
        "Active option not scrolled into view",
      );
      await key("Home");
      await key("ArrowDown");
      assert.equal(await active(), "palette-option-1");
      assert.equal(
        await evaluate("document.activeElement.getAttribute('aria-activedescendant')"),
        await active(),
      );
      await run(() => {
        const row = document.getElementById("palette-option-2");
        const rect = row.getBoundingClientRect();
        row.dispatchEvent(
          new MouseEvent("mousemove", { bubbles: true, clientX: rect.x + 8, clientY: rect.y + 8 }),
        );
      });
      assert.equal(await active(), "palette-option-2");
      assert.equal(
        await evaluate("document.activeElement.getAttribute('aria-activedescendant')"),
        await active(),
      );
      await field("command-palette-input", "  >zzzzz  ");
      await text("No actions match “zzzzz”");
      assert.equal(await evaluate("document.activeElement.getAttribute('aria-expanded')"), "false");
      await key("Enter", true);
      assert.equal(await evaluate("document.activeElement.id"), "command-palette-input");
      await field("command-palette-input", "zzzzz");
      await text("Nothing matches “zzzzz”");
      await wait(
        "!document.getElementById('palette-list').getClientRects().length",
        "Empty results list hidden",
      );
      assert.equal(searched, "zzzzz");
      await field("command-palette-input", "old");
      for (let i = 0; !startedOldSearch && i < 80; i++)
        await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(startedOldSearch, true);
      await field("command-palette-input", "  Net & ops  ");
      await text("Network usage");
      assert.equal(searched, "Net & ops");
      finishOldSearch();
      await new Promise((resolve) => setTimeout(resolve, 75));
      assert.equal(
        await evaluate(
          'document.body.innerText.includes("Stale result") || document.body.innerText.includes("Duplicate usage")',
        ),
        false,
      );
      await key("s", true);
      await text("Unstar Network usage");
      // The label is optimistic. The button is enabled after the write resolves.
      await wait(
        "!!Array.from(document.querySelectorAll('button')).find(e=>!e.disabled&&e.innerText.trim()==='Unstar Network usage')",
        "Star not enabled",
      );
      assert.equal(objectStarred, true);
      await button("Unstar Network usage");
      await wait(
        "!!Array.from(document.querySelectorAll('button')).find(e=>!e.disabled&&e.innerText.trim()==='Star Network usage')",
        "Unstar not finished",
      );
      assert.equal(objectStarred, false);
      await key("ArrowDown");
      await key("Enter", true);
      await wait(
        'location.pathname==="/org/green/workflows" && location.search==="?workflow=synced"',
        "New tab from search",
      );
      await require("./web-editor.cjs")(evaluate, wait);
      await button("Close tab Account sync");
      await openPalette();
      await field("command-palette-input", "Unavailable");
      await text("Couldn’t search saved objects.");
      await field("command-palette-input", ">Open settings: General");
      await key("Escape");
      await wait('!document.getElementById("command-palette-input")', "Palette did not close");
      await openPalette();
      await field("command-palette-input", "Operations");
      await run(() => {
        const selected = document.querySelector("[role=option][aria-selected=true]");
        selected.dispatchEvent(new MouseEvent("click", { metaKey: true, bubbles: true }));
      });
      const tabs = () =>
        run(() =>
          Array.from(
            document.querySelectorAll('[role=tablist][aria-label="Workspace tabs"] [role=tab]'),
            (el) => el.innerText.trim(),
          ),
        );
      await wait('!document.getElementById("command-palette-input")', "Modified click on result");
      assert.deepEqual(await tabs(), ["Operations"]);
      await button("New tab");
      await openPalette();
      await field("command-palette-input", "Operations");
      await key("Enter", true);
      await wait(
        'location.pathname === "/org/green/dashboard/ops"',
        "Modified Enter reactivates an open dashboard",
      );
      assert.deepEqual(await tabs(), ["Operations", "Home"]);
      await button("Close tab Home");
      assert.deepEqual(await tabs(), ["Operations"]);
      for (const kind of [
        "business_metric",
        "budget",
        "saved_cost_filter",
        "budget",
        "scenario_model",
      ]) {
        await openPalette();
        await field("command-palette-input", "fixture:" + kind);
        await wait(
          `document.querySelector('[role=option][aria-selected=true]')?.innerText.includes("Selection ${kind}")`,
          "Selected result " + kind,
        );
        await key("Enter", kind !== "budget", kind === "budget");
        const section = kind === "budget" ? "Overview" : "Allocation";
        await wait(
          `location.pathname === "/org/green/costs" && !!document.querySelector('[aria-label="Cost views"] [aria-label="${section}"][aria-selected=true]')`,
          "Palette opens " + section + " for " + kind,
        );
        assert.deepEqual(await tabs(), ["Operations", "Selection " + kind]);
      }
      await button("Close tab Selection scenario_model");
      await wait(
        'location.pathname === "/org/green/dashboard/ops"',
        "Return to dashboard after Costs",
      );
      console.log("Browser palette search, scrolling, stars, modifiers and stale results passed");
      await button("Create new dashboard");
      await field("new-dashboard-name", "Cancelled");
      await run(() => {
        const current = document.getElementById("new-dashboard-name");
        current.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      });
      await wait(
        '!document.getElementById("new-dashboard-name")',
        "Dashboard creation not cancelled",
      );
      assert.equal(createCount, 0);
      await button("Create new dashboard");
      await field("new-dashboard-name", "  Platform  ");
      await run(() => {
        const el = document.getElementById("new-dashboard-name");
        el.focus();
        el.blur();
      });
      await text("Platform");
      assert.equal(created.name, "Platform");
      assert.equal(createCount, 1);
      assert.equal(await evaluate('location.pathname.includes("draft")'), false);
      await button("Delete dashboard Platform");
      await wait('!document.body.innerText.includes("Platform")', "Dashboard removal");
      assert.equal(created, undefined);
      await require("./web-tabs.cjs")({ evaluate, run, button, wait });
      await button("Default");
      await button("Set as my default");
      await button("★ Default");
      assert.equal(override, true);
      await button("Clear my default");
      await wait('!document.body.innerText.includes("Clear my default")', "Default menu dismissal");
      assert.equal(override, false);
      await button("Star Operations");
      await button("Unstar Operations");
      await wait(
        "!!document.querySelector('[aria-label=\"Star Operations\"]:not([disabled])')",
        "Star button",
      );
      assert.equal(star, false);
      await button("Share");
      await field("sharing-kind", "role");
      await field("sharing-who", "role-admin");
      await field("sharing-level", "editor");
      await button("Add");
      await field("sharing-member-other", "editor");
      await field("sharing-access", "none");
      await button("Save");
      await text("Permission changed");
      await button("Save");
      await wait('!document.getElementById("sharing-access")', "Share dialog dismissal");
      assert.deepEqual(grants, {
        orgAccess: "none",
        grants: [
          { principalKind: "member", principalId: "other", level: "editor" },
          { principalKind: "role", principalId: "role-admin", level: "editor" },
        ],
      });
      viewer = true;
      await button("Share");
      await text("Only an owner");
      assert.equal(await evaluate('document.getElementById("sharing-access").disabled'), true);
      assert.equal(await evaluate('!!document.getElementById("sharing-kind")'), false);
      await button("Close");
      await button("Schedule delivery");
      await text("No scheduled delivery");
      await button("New schedule");
      await field("delivery-cadence", "monthly");
      await field("delivery-monthday", "31");
      await field("delivery-hour", "17");
      await field("delivery-zone", "Europe/London");
      await field("delivery-slack-slack-team", true);
      await field("delivery-emails", "finance@example.com");
      await field("delivery-enabled", false);
      await button("Create");
      await text("Monthly · day 31");
      assert.deepEqual(schedule, {
        id: "scheduled",
        cadence: "monthly",
        sendDay: 1,
        sendDayOfMonth: 31,
        hour: 17,
        timezone: "Europe/London",
        slackChannelIds: ["slack-team"],
        teamsWebhookIds: [],
        emailRecipients: ["finance@example.com"],
        enabled: false,
        attachPdf: true,
      });
      await button("Edit");
      await field("delivery-cadence", "weekly");
      await field("delivery-weekday", "4");
      await field("delivery-enabled", true);
      await button("Save");
      await text("Weekly · Thursday");
      assert.equal(schedule.enabled, true);
      assert.equal(sends, 0);
      await button("Send now");
      await text("reconnect Slack");
      assert.equal(sends, 1);
      await button("Delete");
      await button("Cancel");
      assert.ok(schedule);
      await button("Delete");
      await button("Delete");
      await text("No scheduled delivery");
      assert.equal(schedule, undefined);
      await button("Close");
      // Intercept the link before the browser can write to the system Downloads folder.
      await run(() => {
        HTMLAnchorElement.prototype.click = async function () {
          window.__capturedPdf = [
            this.download,
            ...new Uint8Array(await (await fetch(this.href)).arrayBuffer()),
          ];
        };
      });
      await button("Download PDF");
      await wait("!!window.__capturedPdf", "PDF export");
      assert.deepEqual(await evaluate("window.__capturedPdf"), [
        "operations.pdf",
        37,
        80,
        68,
        70,
        45,
        49,
        46,
        54,
        255,
      ]);
      await run(() =>
        document
          .querySelector('[title="Double-click to rename"]')
          .dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
      );
      await field("dash-rename-input", "Discarded changes");
      await key("Escape");
      await wait('!document.getElementById("dash-rename-input")', "Cancel rename");
      assert.equal(renamed, undefined);
      await run(() =>
        document
          .querySelector('[title="Double-click to rename"]')
          .dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
      );
      await field("dash-rename-input", "  Platform operations  ");
      await run(() =>
        document
          .getElementById("dash-rename-input")
          .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
      );
      await text("Platform operations");
      assert.equal(renamed, "Platform operations");
      assert.deepEqual(await tabs(), ["Platform operations"]);
      await button("Delete dashboard");
      await text("Could not delete the dashboard.");
      assert.equal(removed, false);
      assert.deepEqual(await tabs(), ["Platform operations"]);
      await button("Delete dashboard");
      await wait(
        'location.pathname === "/org/green/home" && !document.body.innerText.includes("Platform operations")',
        "Deleted dashboard closes",
      );
      assert.deepEqual(await tabs(), ["Home"]);
      assert.equal(deleteAttempts, 2);
      assert.equal(removed, true);
      console.log(
        "Browser defaults, stars, sharing, delivery, PDF, rename and deletion retry passed",
      );
    },
  };
};
