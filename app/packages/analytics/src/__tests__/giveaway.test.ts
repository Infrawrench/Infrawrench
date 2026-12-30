import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startGiveaway } from "../giveaway";

const events = new Map<string, (event: { isTrusted: boolean }) => void>();
const send = (type: string, isTrusted = true) => events.get(type)?.({ isTrusted });
const record = (type: string, fn: (event: { isTrusted: boolean }) => void) => events.set(type, fn);

function element() {
  return {
    setAttribute: vi.fn(),
    remove: vi.fn(),
    style: { cssText: "" },
    addEventListener: record,
    appendChild: vi.fn(),
    textContent: "",
  };
}
const label = element(),
  stop = element(),
  badge = element();
const page = {
  visibilityState: "visible",
  hasFocus: vi.fn(() => true),
  getElementById: vi.fn(() => null),
  cookie: "__Host-ny26-active=1",
  body: element(),
  addEventListener: record,
  createElement: (tag: string) => (tag === "a" ? label : tag === "button" ? stop : badge),
};
const fetcher = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-12-30T21:00:00Z"));
  vi.stubGlobal("document", page);
  vi.stubGlobal("addEventListener", record);
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("top", window);
  vi.stubGlobal("fetch", fetcher);
  page.hasFocus.mockReturnValue(true);
  page.visibilityState = "visible";
  page.cookie = "__Host-ny26-active=1";
  fetcher.mockImplementation(async () => Response.json({ state: "active", activeMs: 65_000 }));
});
afterEach(() => {
  events.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("counts only trusted activity in a focused tab and resets after idle or blur", async () => {
  startGiveaway();
  send("pointermove", false);
  await vi.advanceTimersByTimeAsync(60000);
  expect(fetcher).not.toHaveBeenCalled();
  send("wheel");
  await vi.advanceTimersByTimeAsync(10000);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[0]![0]).toBe("/_iw/newyears2026/pulse");
  expect(fetcher.mock.calls[0]![1].body).toBe('{"resume":true}');
  expect(fetcher.mock.calls[1]![1].body).toBe('{"resume":false}');
  expect(label.textContent).toContain("1:05 / 30:00");
  send("blur");
  page.hasFocus.mockReturnValue(false);
  send("keydown");
  await vi.advanceTimersByTimeAsync(15000);
  expect(fetcher).toHaveBeenCalledTimes(2);
  page.hasFocus.mockReturnValue(true);
  send("pointerdown");
  await vi.advanceTimersByTimeAsync(60000);
  expect(fetcher.mock.calls[2]![1].body).toBe('{"resume":true}');
  expect(fetcher).toHaveBeenCalledTimes(5);
  page.visibilityState = "hidden";
  send("visibilitychange");
  send("keydown");
  await vi.advanceTimersByTimeAsync(60000);
  expect(fetcher).toHaveBeenCalledTimes(5);
  page.visibilityState = "visible";
  send("keydown");
  await vi.advanceTimersByTimeAsync(100);
  expect(fetcher.mock.calls[5]![1].body).toBe('{"resume":true}');
  send("click");
  expect(fetcher.mock.calls.at(-1)![0]).toBe("/_iw/newyears2026/stop");
  expect(page.cookie).toContain("Max-Age=0");
  expect(badge.remove).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(60000);
  expect(fetcher).toHaveBeenCalledTimes(7);
});

it("stops sending activity at the target and invites the user to finish", async () => {
  fetcher.mockImplementation(async () => Response.json({ state: "ready", activeMs: 1800000 }));
  startGiveaway();
  send("keydown");
  await vi.advanceTimersByTimeAsync(10000);
  send("keydown");
  await vi.advanceTimersByTimeAsync(10000);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(label.textContent).toContain("finish entry");
});

it("removes the indicator after close without any requests", async () => {
  vi.setSystemTime(Date.parse("2027-01-07T00:00:00Z"));
  startGiveaway();
  await vi.advanceTimersByTimeAsync(1000);
  expect(badge.remove).toHaveBeenCalledOnce();
  expect(fetcher).not.toHaveBeenCalled();
});
