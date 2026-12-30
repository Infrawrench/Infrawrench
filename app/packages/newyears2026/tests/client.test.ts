// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { campaign, prefix, products, type Status } from "../src/campaign";

it("offers WorkOS, then opt-in, progress, feedback and a single confirmation in the page", async () => {
  document.documentElement.innerHTML = readFileSync("public/index.html", "utf8");
  const el = (selector: string) => document.querySelector<HTMLElement>(selector)!;
  const dialog = document.querySelector<HTMLDialogElement>("#dialog")!;
  dialog.showModal = () => dialog.setAttribute("open", "");
  dialog.close = () => dialog.removeAttribute("open");
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const status: Status = {
    now: campaign.closes - 86400000,
    phase: "open",
    started: false,
    signedIn: false,
    email: "",
    receipt: "",
    entered: false,
    activeMs: 0,
    infrawrenchMs: 0,
    desktopMs: 0,
    ombudMs: 0,
    linked: [],
  };
  const entries: object[] = [];
  const api = vi.fn(async (path: string, init: RequestInit) => {
    if (path === products.infrawrench + prefix + "session") {
      expect(init.credentials).toBe("include");
      return Response.json({ proof: "a".repeat(64) });
    }
    if (path === "/api/sign-in")
      Object.assign(status, { signedIn: true, email: "participant@example.org" });
    if (path === "/api/start") status.started = true;
    if (path === "/api/enter") {
      entries.push(JSON.parse(String(init.body)));
      Object.assign(status, { entered: true, receipt: "abc123" });
    }
    return Response.json(status);
  });
  vi.stubGlobal("fetch", api);
  try {
    await import("../src/client");
    window.dispatchEvent(new Event("pageshow"));
    await vi.waitFor(() => expect(api).toHaveBeenCalled());
    const start = el('[data-action="start"]');
    const finish = el('[data-action="activity"]');
    const free = el('[data-action="free"]');
    expect(el("#login").hidden).toBe(false);
    expect(start.hidden).toBe(true);
    expect(free.hidden).toBe(false);
    expect(el("#meter").hidden).toBe(true);
    el("#login").click();
    await vi.waitFor(() => expect(start.hidden).toBe(false));
    expect(el("#meter").hidden).toBe(true);
    start.click();
    expect(dialog.open).toBe(true);
    expect(el("#feedback-field").hidden).toBe(true);
    el("#accepted").click();
    el("#submit").click();
    await vi.waitFor(() => expect(el("#meter").hidden).toBe(false));
    expect(start.hidden).toBe(true);
    expect(finish.hidden).toBe(true);
    expect(el("#link-buttons").hidden).toBe(false);
    status.desktopMs = status.activeMs = 65000;
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(el("#breakdown").textContent).toContain("Desktop 1:05"));
    status.ombudMs = campaign.targetMs - status.desktopMs;
    status.activeMs = campaign.targetMs;
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(finish.hidden).toBe(false));
    expect(el("#link-buttons").hidden).toBe(true);
    finish.click();
    expect(el("#feedback-field").hidden).toBe(false);
    expect(document.querySelector<HTMLInputElement>("#email")!.readOnly).toBe(true);
    document.querySelector<HTMLTextAreaElement>("#feedback")!.value = "An optional note";
    el("#accepted").click();
    el("#submit").click();
    await vi.waitFor(() => expect(el("#receipt-id").textContent).toBe("abc123"));
    expect(entries).toEqual([
      {
        accepted: true,
        route: "activity",
        email: status.email,
        feedback: "An optional note",
        website: "",
      },
    ]);
    expect(el("#routes").hidden).toBe(true);
    expect(free.hidden).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});
