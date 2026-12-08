/**
 * Secret files against the dev mock, through the real router: the lock in a
 * listing, a skeleton's masked values, a reveal that stays in the page, a
 * whole file's page, the blame a non-reader gets, a commit's diff, a file's
 * history with its purge, Settings > Secret files (its readers and the
 * branch patterns CI is lent them on) and the merge box of a
 * branch that conflicts on them (`mock/secrets-seed.ts`).
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory, createRouter } from "@tanstack/react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ApiError, setTransport, type ApiCall, type Transport } from "../../../api/client";
import { queryClient } from "../../../api/queries";
import { routeTree } from "../../../routeTree.gen";
import { SECRET_CONFLICT_NOTE } from "../../branch-page/merge-box";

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
    const handler = table.get(`${group}.${endpoint}`);
    if (handler === undefined) throw new ApiError(501, `No mock handler for ${group}.${endpoint}`);
    const answer = await handler(request);
    return answer === undefined ? undefined : structuredClone(answer);
  };
}

const mock = mockTransport();
const calls: ApiCall[] = [];
vi.setConfig({ testTimeout: 20_000 });
const wait = { timeout: 5000 };

beforeAll(() => {
  // jsdom has no layout: dialogs open by attribute, and nothing scrolls.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
  window.scrollTo = () => {};
  class NoLayoutObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  vi.stubGlobal("ResizeObserver", NoLayoutObserver);
  vi.stubGlobal("IntersectionObserver", NoLayoutObserver);
  setTransport((call) => {
    calls.push(call);
    return mock(call);
  });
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
  return router;
}

afterEach(() => {
  cleanup();
  queryClient.clear();
  calls.length = 0;
});

const REPO = "/acme/billing-events";
/** No reveal leaves its plaintext in the query cache. */
const cacheHolds = (text: string): boolean =>
  JSON.stringify(
    queryClient
      .getQueryCache()
      .getAll()
      .map((query) => query.state.data) ?? [],
  ).includes(text);

describe("a listing", () => {
  it("marks a secret file with a lock", async () => {
    open(`${REPO}/tree/main/config`);
    const row = (await screen.findByRole("link", { name: "ledger.yaml" }, wait)).closest("tr")!;
    expect(within(row).getByRole("img", { name: "Secret file" })).toBeTruthy();

    cleanup();
    open(`${REPO}/tree/main/src`);
    const other = await screen.findByRole("table", {}, wait);
    await within(other).findAllByRole("link", {}, wait);
    expect(within(other).queryByRole("img", { name: "Secret file" })).toBeNull();
  });
});

describe("a structured secret file", () => {
  it("draws its values as masked chips, and shows the plaintext only while revealed", async () => {
    open(`${REPO}/blob/main/config/ledger.yaml`);
    const code = await screen.findByRole("table", { name: "Contents of ledger.yaml" }, wait);
    expect(within(code).getAllByRole("img", { name: "Secret value" })).toHaveLength(5);
    expect(code.textContent).toContain("database:");
    expect(code.textContent).not.toContain("iwsecret:1:");
    expect(code.textContent).not.toContain("ledger-db.internal");

    fireEvent.click(screen.getByRole("button", { name: "Reveal ledger.yaml" }));
    await screen.findByText("Revealed", {}, wait);
    const shown = screen.getByRole("table", { name: "Contents of ledger.yaml" });
    expect(shown.textContent).toContain("host: ledger-db.internal");
    expect(shown.textContent).toContain('password: "example-password-2"');
    expect(within(shown).queryByRole("img", { name: "Secret value" })).toBeNull();
    const resolve = calls.find((call) => call.endpoint === "resolve")!;
    expect(resolve.request.payload).toMatchObject({ paths: ["config/ledger.yaml"] });
    expect(window.location.href).not.toContain("example-password");
    expect(cacheHolds("example-password")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Hide ledger.yaml" }));
    expect(
      screen.getByRole("table", { name: "Contents of ledger.yaml" }).textContent,
    ).not.toContain("example-password");
  });
});

describe("a whole secret file", () => {
  it("says what it is instead of showing its pointer", async () => {
    open(`${REPO}/blob/main/secrets/production.env`);
    await screen.findByRole("button", { name: "Reveal production.env" }, wait);
    expect(document.body.textContent).not.toContain("infrawrench-secret 1");
    expect(screen.getAllByText("Secret file").length).toBeGreaterThan(0);
    // Raw and download stay: they serve the committed blob.
    expect(screen.getByRole("link", { name: "Raw" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Reveal production.env" }));
    const shown = await screen.findByRole("table", { name: "Contents of production.env" }, wait);
    expect(shown.textContent).toContain("METRICS_TOKEN=example-metrics-token");
    expect(cacheHolds("example-metrics-token")).toBe(false);
  });
});

describe("someone who may not read the secret files", () => {
  it("gets the file's own view for a blame, with nothing to reveal", async () => {
    // Public and archived: its administrators read nothing while it is, and nobody is listed.
    open("/acme/status-page/blame/main/secrets/production.env");
    expect(await screen.findByText("Blame", {}, wait)).toBeTruthy();
    await screen.findAllByText("Secret file", {}, wait);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Reveal/ })).toBeNull();
    expect(document.body.textContent).not.toContain("infrawrench-secret 1");
  });

  it("is offered no blame and no reveal on the file's page", async () => {
    open("/acme/status-page/blob/main/config/ledger.yaml");
    const code = await screen.findByRole("table", { name: "Contents of ledger.yaml" }, wait);
    expect(within(code).getAllByRole("img", { name: "Secret value" }).length).toBeGreaterThan(0);
    expect(screen.queryByRole("link", { name: "Blame" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Reveal/ })).toBeNull();
  });
});

describe("a commit's diff", () => {
  it("says a whole secret file changed, masks a skeleton, and reveals either for a reader", async () => {
    open(`${REPO}/commits/main/secrets/production.env`);
    const link = await screen.findByRole(
      "link",
      { name: "Rotate the ledger's database password and add the alert webhook" },
      wait,
    );
    const href = link.getAttribute("href")!;
    cleanup();
    open(href);
    const whole = await screen.findByText("Secret file changed", {}, wait);
    const wholeFile = whole.closest("[id]")!;
    expect(wholeFile.textContent).not.toContain("infrawrench-secret");

    const yaml = await screen.findByRole("table", { name: "Changes to config/ledger.yaml" }, wait);
    expect(within(yaml).getAllByRole("img", { name: "Secret value" }).length).toBeGreaterThan(0);
    expect(yaml.textContent).not.toContain("iwsecret:1:");

    fireEvent.click(screen.getByRole("button", { name: "Reveal secrets/production.env" }));
    const revealed = await screen.findByRole(
      "table",
      { name: "Changes to secrets/production.env" },
      wait,
    );
    expect(revealed.textContent).toContain("example-password-1");
    expect(revealed.textContent).toContain("example-password-2");
    expect(calls.find((call) => call.endpoint === "diff" && call.group === "secrets")).toBeTruthy();
    expect(cacheHolds("example-password-1")).toBe(false);
  });
});

describe("a secret file's history", () => {
  it("lets an administrator purge a version, once asked again, and marks it purged", async () => {
    open(`${REPO}/commits/main/secrets/production.env`);
    const purgeButtons = () =>
      screen.queryAllByRole("button", { name: /^Purge production\.env at/ });
    // Each version asks for itself whether it is a secret file and whether it was purged.
    await waitFor(() => expect(purgeButtons()).toHaveLength(2), wait);
    fireEvent.click(purgeButtons()[1]!);
    const dialog = await screen.findByRole("dialog", {}, wait);
    fireEvent.click(within(dialog).getByRole("button", { name: "Purge" }));
    await screen.findByText("Purged", {}, wait);
    expect(purgeButtons()).toHaveLength(1);
    expect(calls.some((call) => call.endpoint === "purge")).toBe(true);
  });
});

describe("Settings > Secret files", () => {
  it("lists the readers and the administrators, and links the docs", async () => {
    open(`${REPO}/settings/secrets`);
    const readers = await screen.findByRole("table", { name: "Secret readers" }, wait);
    expect(within(readers).getByRole("link", { name: /jonas/ })).toBeTruthy();
    expect(within(readers).getByRole("button", { name: "Remove jonas" })).toBeTruthy();
    const admins = screen.getByRole("table", {
      name: "Administrators, who always read the secret files",
    });
    expect(within(admins).getByRole("link", { name: /mara/ })).toBeTruthy();
    expect(
      screen.getByRole("link", { name: /Secret files in the docs/ }).getAttribute("href"),
    ).toBe("https://docs.ombud.io/security-and-automation/secret-files");
    expect(screen.getByRole("link", { name: "Secret files" })).toBeTruthy();
  });
});

describe("Settings > Secret files, lending to CI", () => {
  const patterns = () =>
    screen.findByRole("table", { name: "Branch patterns CI is lent the secret files on" }, wait);

  it("lists the branch patterns CI is lent the secret files on", async () => {
    open(`${REPO}/settings/secrets`);
    const table = await patterns();
    expect(within(table).getByText("main")).toBeTruthy();
    expect(within(table).getByRole("button", { name: "Remove main" })).toBeTruthy();
    expect(screen.getByText("1 of 50")).toBeTruthy();
  });

  it("adds a pattern, then removes it once asked", async () => {
    open(`${REPO}/settings/secrets`);
    await patterns();
    fireEvent.change(screen.getByLabelText("Branch pattern"), {
      target: { value: " release/* " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add pattern" }));
    expect(await within(await patterns()).findByText("release/*", {}, wait)).toBeTruthy();
    const added = calls.find((call) => call.endpoint === "addCiLend")!;
    expect(added.request.payload).toEqual({ pattern: "release/*" });
    expect((screen.getByLabelText("Branch pattern") as HTMLInputElement).value).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "Remove release/*" }));
    const dialog = await screen.findByRole("dialog", {}, wait);
    expect(dialog.textContent).toContain("release/*");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(
      () => expect(screen.queryByRole("button", { name: "Remove release/*" })).toBeNull(),
      wait,
    );
    expect(within(await patterns()).getByText("main")).toBeTruthy();
    expect(calls.some((call) => call.endpoint === "removeCiLend")).toBe(true);
  });

  it("shows why the server refuses a pattern", async () => {
    open(`${REPO}/settings/secrets`);
    await patterns();
    const input = screen.getByLabelText("Branch pattern");
    fireEvent.change(input, { target: { value: "refs/heads/main" } });
    fireEvent.click(screen.getByRole("button", { name: "Add pattern" }));
    expect(
      await screen.findByText(
        "Write the branch's name (`main`), not its ref (`refs/heads/main`).",
        {},
        wait,
      ),
    ).toBeTruthy();
    expect(input.getAttribute("aria-invalid")).toBe("true");

    fireEvent.change(input, { target: { value: "main" } });
    fireEvent.click(screen.getByRole("button", { name: "Add pattern" }));
    expect(
      await screen.findByText("Secret files are already lent to CI on main", {}, wait),
    ).toBeTruthy();
    expect(within(await patterns()).getAllByRole("row")).toHaveLength(2);
  });
});

describe("a branch that conflicts on secret files", () => {
  it("says a reader has to resolve each one locally, and shows none of it", async () => {
    open(`${REPO}/branches/config/rotate-ledger-key`);
    const notes = await screen.findAllByText(SECRET_CONFLICT_NOTE, {}, wait);
    expect(notes).toHaveLength(2);
    const list = notes[0]!.closest("ul")!;
    expect(list.textContent).toContain("secrets/production.env");
    expect(list.textContent).toContain("config/ledger.yaml");
    expect(list.textContent).not.toContain("example-");
  });

  it("shows a whole secret file's change in its diff without its pointer", async () => {
    open(`${REPO}/branches/config/rotate-ledger-key`);
    const changes = await screen.findByRole("region", { name: "Changes" }, wait);
    fireEvent.click(await within(changes).findByRole("button", { name: "Expand all" }, wait));
    const file = await within(changes).findByRole(
      "region",
      { name: "secrets/production.env" },
      wait,
    );
    expect(await within(file).findByText("Secret file changed", {}, wait)).toBeTruthy();
    expect(
      within(file).getByRole("button", { name: "Reveal secrets/production.env" }),
    ).toBeTruthy();
    expect(changes.textContent).not.toContain("infrawrench-secret");
    expect(changes.textContent).not.toContain("iwsecret:1:");
  });
});
