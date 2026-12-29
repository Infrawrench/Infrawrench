/**
 * @vitest-environment jsdom
 */
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openExternalUrl } from "../../lib/app-shell";
import { getCloudOrgs, type CloudOrg } from "../../lib/cloud-api";
import { Onboarding } from "../Onboarding";

vi.mock("@infrawrench/ui", () => ({
  Modal: ({ children }: { children: ReactNode }) => children,
  useDataString: () => (value: string) => value,
}));
vi.mock("../../lib/cloud-api", () => ({
  startCloudAuth: async () => {},
  getCloudAuthStatus: async () => ({ authenticated: true }),
  getCloudOrgs: vi.fn(),
}));
vi.mock("../../lib/app-shell", () => ({ openExternalUrl: vi.fn(async () => {}) }));

const team = { id: "one", displayName: "One", role: "owner" };
const getOrgs = vi.mocked(getCloudOrgs);
const onSignedIn = vi.fn();
const onSelectOrg = vi.fn();
const onDone = vi.fn();
let root: Root;
let container: HTMLDivElement;

async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function click(label: string) {
  const button = [...container.querySelectorAll("button")].find((b) => b.textContent === label);
  if (!button) throw new Error(`Missing button: ${label}`);
  await act(async () => button.click());
}

describe("organization setup", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.clearAllMocks();
    getOrgs.mockReset().mockResolvedValue([]);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(Onboarding, { onSignedIn, onSelectOrg, onDone, startWithSignIn: true }),
      );
    });
    await tick(2000);
    expect(onSignedIn).toHaveBeenCalledWith([]);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("checks repeatedly after one click, then offers the organization without selecting it", async () => {
    await tick(9000);
    expect(getOrgs).toHaveBeenCalledTimes(1);
    await click("I created one, check again");
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Checking…");
    await tick(6000);
    expect(getOrgs).toHaveBeenCalledTimes(4);
    getOrgs.mockResolvedValue([team]);
    await tick(3000);
    expect(container.textContent).toContain("Choose an organization");
    expect(onSignedIn).toHaveBeenLastCalledWith([team]);
    expect(onSelectOrg).not.toHaveBeenCalled();
    await tick(9000);
    expect(getOrgs).toHaveBeenCalledTimes(5);
  });

  it("starts on browser setup, backs off on failure and refreshes on focus", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    getOrgs.mockRejectedValueOnce(new Error("offline"));
    await click("Create an organization");
    expect(openExternalUrl).toHaveBeenCalledOnce();
    await tick(9999);
    expect(getOrgs).toHaveBeenCalledTimes(2);
    await tick(1);
    expect(getOrgs).toHaveBeenCalledTimes(3);
    getOrgs.mockResolvedValue([team]);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(onSignedIn).toHaveBeenLastCalledWith([team]);
  });

  it("ignores focus and timer ticks during a request and discards answers after Cancel", async () => {
    let resolve!: (value: CloudOrg[]) => void;
    getOrgs.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    await click("I created one, check again");
    await tick(12000);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(getOrgs).toHaveBeenCalledTimes(2);
    await click("Cancel");
    await act(async () => resolve([team]));
    await tick(9000);
    expect(getOrgs).toHaveBeenCalledTimes(2);
    expect(onSignedIn).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("I created one, check again");
    expect(onDone).not.toHaveBeenCalled();
  });

  it("removes the timer and focus listener when leaving setup for local mode", async () => {
    await click("I created one, check again");
    await click("Use locally for now");
    expect(onSelectOrg).toHaveBeenCalledWith(null);
    expect(onDone).toHaveBeenCalledOnce();
    await act(async () => root.render(null));
    window.dispatchEvent(new Event("focus"));
    await tick(12000);
    expect(getOrgs).toHaveBeenCalledTimes(2);
  });
});
