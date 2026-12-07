/**
 * Settings > Notifications against the dev mock, through the real router:
 * what the reader is mailed about, each change saved as it is made.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory, createRouter } from "@tanstack/react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ApiError, setTransport, type Transport } from "../../../api/client";
import { queryClient } from "../../../api/queries";
import { setScenario } from "../../../mock/db";
import { notificationSettings } from "../../../mock/settings-data";
import { routeTree } from "../../../routeTree.gen";

/** What the page sent, as `group.endpoint` and its request. */
const sent: Array<[string, unknown]> = [];
/** Set to refuse the next change, as the server would. */
let refuse = false;

/** The dev mock's handlers as a transport, without its artificial delay. */
function mockTransport(): Transport {
  const handlers = import.meta.glob<{ default: Record<string, Record<string, unknown>> }>(
    "../../../mock/handlers/*.ts",
    { eager: true },
  );
  const table = new Map<string, (request: unknown) => unknown>();
  for (const module of Object.values(handlers)) {
    for (const [group, endpoints] of Object.entries(module.default)) {
      for (const [endpoint, handler] of Object.entries(endpoints ?? {})) {
        table.set(`${group}.${endpoint}`, handler as (request: unknown) => unknown);
      }
    }
  }
  return async ({ group, endpoint, request }) => {
    const key = `${group}.${endpoint}`;
    sent.push([key, request]);
    if (refuse && key === "account.setNotifications") {
      refuse = false;
      throw new ApiError(503, "The settings could not be saved");
    }
    const handler = table.get(key);
    if (handler === undefined) throw new ApiError(501, `No mock handler for ${key}`);
    const answer = await handler(request);
    return answer === undefined ? undefined : structuredClone(answer);
  };
}

const wait = { timeout: 10_000 };
vi.setConfig({ testTimeout: 20_000 });
const START = structuredClone(notificationSettings);

beforeAll(() => {
  window.scrollTo = () => {};
  setTransport(mockTransport());
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  localStorage.clear();
  setScenario("signed-in");
  sent.length = 0;
  refuse = false;
  Object.assign(notificationSettings, structuredClone(START));
});

function open() {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/settings/notifications"] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const box = (name: RegExp) => screen.findByRole<HTMLInputElement>("checkbox", { name }, wait);
const changes = () =>
  sent.filter(([key]) => key === "account.setNotifications").map(([, request]) => request);

describe("Settings > Notifications", () => {
  it("is in the settings' navigation and shows where the mail goes and each kind", async () => {
    open();
    expect(await screen.findByText(`Sent to ${START.address}`, {}, wait)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Notifications" }).getAttribute("aria-current")).toBe(
      "page",
    );
    expect((await box(/mentions you/)).checked).toBe(true);
    expect((await box(/assigns you/)).checked).toBe(true);
    expect((await box(/reviews a branch you proposed/)).checked).toBe(true);
    expect((await box(/closed, reopened or merged/)).checked).toBe(true);
    // As the mock has it: comments are off.
    expect((await box(/comments on an issue or a branch you take part in/)).checked).toBe(false);
    expect(screen.getAllByRole("checkbox")).toHaveLength(5);
  });

  it("saves one kind as it is ticked, and nothing else", async () => {
    open();
    fireEvent.click(await box(/comments on an issue/));
    await waitFor(
      () => expect(changes()).toEqual([{ payload: { kinds: { comment: true } } }]),
      wait,
    );
    await waitFor(async () => expect((await box(/comments on an issue/)).checked).toBe(true), wait);
    expect((await box(/mentions you/)).checked).toBe(true);
  });

  it("switches all mail off and keeps the kinds, shown and not changeable", async () => {
    open();
    fireEvent.click(
      await screen.findByRole("button", { name: "Switch off: Email notifications" }, wait),
    );
    await waitFor(() => expect(changes()).toEqual([{ payload: { email: false } }]), wait);
    await screen.findByRole("button", { name: "Switch on: Email notifications" }, wait);
    const mention = await box(/mentions you/);
    expect(mention.checked).toBe(true);
    expect(mention.disabled).toBe(true);
    expect((await box(/comments on an issue/)).checked).toBe(false);
  });

  it("puts the old answer back, with the reason, when a change is refused", async () => {
    open();
    const mention = await box(/mentions you/);
    refuse = true;
    fireEvent.click(mention);
    expect(await screen.findByText("The settings could not be saved", {}, wait)).toBeTruthy();
    expect((await box(/mentions you/)).checked).toBe(true);
  });

  it("is not shown to someone signed out", async () => {
    setScenario("signed-out");
    open();
    await waitFor(() => expect(sent.length).toBeGreaterThan(0), wait);
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});
