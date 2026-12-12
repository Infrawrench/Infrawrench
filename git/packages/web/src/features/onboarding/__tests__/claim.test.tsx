import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory, createRouter } from "@tanstack/react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ApiError, setTransport, type Transport } from "../../../api/client";
import { queryClient } from "../../../api/queries";
import { setScenario } from "../../../mock/db";
import { routeTree } from "../../../routeTree.gen";

const sent: Array<{ key: string; request: unknown }> = [];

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
    sent.push({ key, request });
    const handler = table.get(key);
    if (handler === undefined) throw new ApiError(501, `No mock handler for ${key}`);
    const answer = await handler(request);
    return answer === undefined ? undefined : structuredClone(answer);
  };
}

const wait = { timeout: 10_000 };
vi.setConfig({ testTimeout: 20_000 });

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
});

function open(path: string) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("ClaimPage", () => {
  it("omits /auth.md from the header and lets a temporary org merge into an existing org or user", async () => {
    open("/claim?code=K7MP-2Q9X&source=acme-example");

    await screen.findByRole("heading", { name: "Acme" }, wait);
    expect(screen.queryByRole("link", { name: "/auth.md" })).toBeNull();

    const destination = screen.getByLabelText("Destination") as HTMLSelectElement;
    expect(destination.value).toBe("new");
    expect(screen.getByLabelText("Rename organisation (optional)")).toBeTruthy();

    // Switch destination to merge into existing personal user.
    fireEvent.change(destination, { target: { value: "user" } });
    expect(screen.queryByLabelText("Rename organisation (optional)")).toBeNull();
    expect(screen.getByRole("button", { name: "Merge into @mara" })).toBeTruthy();

    // Switch destination to merge into existing organisation Acme.
    fireEvent.change(destination, { target: { value: "org:org_acme" } });
    expect(screen.getByRole("button", { name: "Merge into Acme" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Merge into Acme" }));

    expect(
      await screen.findByRole("heading", { name: "Merged into ombud.io/acme" }, wait),
    ).toBeTruthy();
    await waitFor(() => {
      const call = sent.find((entry) => entry.key === "temporary.claim");
      expect(call?.request).toMatchObject({
        payload: {
          code: "K7MP-2Q9X",
          targetKind: "org",
          targetOrganizationId: "org_acme",
        },
      });
    }, wait);
  });

  it("lets a temporary user merge into an existing organisation", async () => {
    open("/claim?code=P9WR-4M2K");

    await screen.findByRole("heading", { name: "Alice" }, wait);
    const destination = screen.getByLabelText("Destination") as HTMLSelectElement;
    expect(destination.value).toBe("user");

    fireEvent.change(destination, { target: { value: "org:org_acme" } });
    fireEvent.click(screen.getByRole("button", { name: "Merge into Acme" }));

    expect(
      await screen.findByRole("heading", { name: "Merged into ombud.io/acme" }, wait),
    ).toBeTruthy();
  });
});
