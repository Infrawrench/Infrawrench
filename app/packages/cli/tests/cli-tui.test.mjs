import { describe, expect, it, vi } from "vitest";
import { run, serveRoutes, useCliCapture } from "./cli-harness.mjs";

vi.mock("@cli/session.ts", async () =>
  (await import("./bindings.mjs")).mockSession({
    getAccessToken: async () => "test-access",
    forceRefreshAccessToken: async () => null,
    fetchCloudOrgs: async () => [{ id: "org_1", displayName: "Acme", role: "admin" }],
  }),
);

const out = useCliCapture();

import { dashboard, frame, followScroll } from "@cli/tui_view.ts";
import { handleKey } from "@cli/tui.ts";
import { services } from "@cli/common.ts";
import { json } from "./bindings.mjs";

const account = { id: "a", displayName: "First", pluginId: "aws" };
const resource = {
  id: "id",
  accountId: "a",
  displayName: "Database",
  externalId: "db",
  pluginId: "aws",
  resourceTypeId: "db",
  fieldsJson: '{"region":"eu-west-1","deep":{"value":1}}',
  outputsJson: '{"host":"db.example.test"}',
  parentResourceId: null,
};
function screen() {
  const cli = { path: "tui", flags: json({}), host: services({}) };
  const view = dashboard(cli, [
    json({ id: "org_1", displayName: "Acme" }),
    json({ id: "org_2", displayName: "New Org" }),
  ]);
  view.accounts = [json(account), json({ ...account, id: "b", displayName: "Second" })];
  return view;
}
describe("interactive dashboard", () => {
  it("keeps the active item in view on resize and navigation", () => {
    expect(followScroll(0, 12, 7, 25)).toBe(6);
    expect(followScroll(8, 1, 7, 25)).toBe(1);
    expect(followScroll(10, 12, 50, 25)).toBe(0);
  });
  it("renders a cached list while a refresh fails and shows metrics and costs", async () => {
    const view = screen();
    serveRoutes(out, {
      "GET /accounts/a/resources": [resource],
      "POST /resources/aws/db/metrics": {
        series: [{ label: "Used space", unit: "bytes", points: [{ timestamp: 100, value: 2048 }] }],
      },
      "POST /costs/query": {
        totals: { USD: 123.4 },
        series: [
          {
            key: "gcp",
            label: "Google Cloud",
            currency: "USD",
            points: [{ bucket: "day", amount: 123.4 }],
          },
        ],
      },
    });
    await handleKey(view, "return");
    expect(frame(view, 110, 28)).toContain("sync failed, showing cached");
    await handleKey(view, "enter");
    const details = frame(view, 110, 28);
    expect(details).toContain("db.example.test");
    expect(details).toContain("eu-west-1");
    expect(details).toContain("Used space");
    expect(details).not.toContain("deep");
    await handleKey(view, "m");
    await handleKey(view, "escape");
    await handleKey(view, "c");
    expect(frame(view, 110, 28)).toContain("Google Cloud");
    expect(frame(view, 110, 28)).toContain("$123.40");
    await handleKey(view, "escape");
    expect(view.pane).toBe("accounts");
  });
  it("ignores a response for an account that is no longer selected", async () => {
    const view = screen();
    const pending = Promise.withResolvers();
    const started = Promise.withResolvers();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        started.resolve();
        return pending.promise;
      }),
    );
    const first = handleKey(view, "return");
    await started.promise;
    await handleKey(view, "tab");
    await handleKey(view, "down");
    pending.resolve(Response.json([resource]));
    await first;
    expect(view.accountIndex).toBe(1);
    expect(view.resources).toEqual([]);
    expect(frame(view, 110, 28)).not.toContain("Database");
  });
  it("switches orgs and keeps control characters out of labels", async () => {
    const view = screen();
    serveRoutes(out, { "GET /accounts": [{ ...account, displayName: "A\x1b[2J\nB" }] });
    await handleKey(view, "o");
    const rendered = frame(view, 80, 24);
    expect(rendered).toContain("[ New Org ]");
    expect(rendered).toContain("A[2J B");
    expect(rendered).not.toContain("A\x1b[2J");
  });
});
