/**
 * Settings > Usernames against the dev mock, through the real router: who
 * sees the page, what the name field refuses, and a username reserved, given
 * (to someone with no username, and to someone who has one) and released.
 *
 * The mock's state is the module's, so each test leaves what the next reads.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory, createRouter } from "@tanstack/react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ApiError, setTransport, type Transport } from "../../../api/client";
import { queryClient } from "../../../api/queries";
import { setScenario } from "../../../mock/db";
import { routeTree } from "../../../routeTree.gen";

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

const wait = { timeout: 10_000 };
vi.setConfig({ testTimeout: 20_000 });

beforeAll(() => {
  // jsdom has no layout: dialogs open by attribute.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
  window.scrollTo = () => {};
  setTransport(mockTransport());
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  localStorage.clear();
  setScenario("signed-in");
});

function open(scenario: "admin" | "signed-in" = "admin") {
  setScenario(scenario);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/settings/usernames"] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const reservedTable = async () =>
  within(await screen.findByRole("table", { name: "Reserved usernames" }, wait));
const givenTable = () => within(screen.getByRole("table", { name: "Given usernames" }));
const rowOf = (table: ReturnType<typeof within>, username: string) =>
  within(table.getByRole("cell", { name: username }).closest("tr")!);
const usernameField = () => screen.getByRole("textbox", { name: "Username" }) as HTMLInputElement;
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });

/** Open the dialog for a reserved username, find a person and pick them. */
async function chooseFor(username: string, words: string, email: string) {
  fireEvent.click(
    rowOf(await reservedTable(), username).getByRole("button", { name: "Give to a person" }),
  );
  const dialog = within(await screen.findByRole("dialog", undefined, wait));
  expect(dialog.getByRole("heading", { name: `Give ${username}` })).toBeTruthy();
  // Nobody is chosen yet.
  expect(
    (dialog.getByRole("button", { name: "Give username" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  type(dialog.getByRole("searchbox", { name: "Find a person" }), words);
  fireEvent.click(await dialog.findByRole("button", { name: new RegExp(email) }, wait));
  return dialog;
}

describe("Settings > Usernames", () => {
  it("is there for a platform admin only", async () => {
    open("signed-in");
    expect(await screen.findByText("Page not found", undefined, wait)).toBeTruthy();
    const nav = within(screen.getByRole("navigation", { name: "Settings" }));
    expect(nav.queryByRole("link", { name: "Usernames" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Username" })).toBeNull();
    cleanup();
    queryClient.clear();

    open();
    await reservedTable();
    expect(
      within(screen.getByRole("navigation", { name: "Settings" }))
        .getByRole("link", { name: "Usernames" })
        .getAttribute("href"),
    ).toBe("/settings/usernames");
  });

  it("lists what is kept back and what was given", async () => {
    open();
    const reserved = await reservedTable();
    const nova = rowOf(reserved, "nova");
    expect(nova.getByText("Nova Labs, until their founder signs up")).toBeTruthy();
    expect(nova.getByText(/by mara@acme\.example/)).toBeTruthy();
    expect(nova.getByRole("button", { name: "Release nova" })).toBeTruthy();
    expect(rowOf(reserved, "kit").getByRole("button", { name: "Give to a person" })).toBeTruthy();

    const given = rowOf(givenTable(), "jonas");
    expect(given.getByText("jonas@acme.example")).toBeTruthy();
    expect(given.getByRole("link", { name: "jonas" }).getAttribute("href")).toBe("/jonas");
  });

  it("refuses a name that cannot be reserved, under the field", async () => {
    open();
    await reservedTable();
    const reserve = () => screen.getByRole("button", { name: "Reserve" }) as HTMLButtonElement;
    expect(reserve().disabled).toBe(true);

    type(usernameField(), "not a name");
    expect(screen.getByRole("alert").textContent).toMatch(/letters, digits/i);
    expect(reserve().disabled).toBe(true);

    // A name in use, and one that is reserved already: the one list of names says taken.
    for (const taken of ["acme", "nova"]) {
      type(usernameField(), taken);
      expect((await screen.findByRole("alert", undefined, wait)).textContent).toBe(
        "That username is taken",
      );
      expect(reserve().disabled).toBe(true);
    }
  });

  it("reserves a username with who it is for", async () => {
    open();
    await reservedTable();
    type(usernameField(), "orbit");
    type(screen.getByRole("textbox", { name: /Kept for/ }), "Orbit's maintainers");
    expect(await screen.findByText("Available", undefined, wait)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reserve" }));

    const reserved = await reservedTable();
    await reserved.findByRole("cell", { name: "orbit" }, wait);
    expect(rowOf(reserved, "orbit").getByText("Orbit's maintainers")).toBeTruthy();
    // The form is ready for the next one.
    await waitFor(() => expect(usernameField().value).toBe(""), wait);
  });

  it("gives a username to someone who has none, saying they are not charged", async () => {
    open();
    const dialog = await chooseFor("nova", "lena", "lena@northwind.example");
    expect(dialog.getByText("nova becomes their username. They are not charged.")).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Give username" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), wait);
    await waitFor(
      async () => expect((await reservedTable()).queryByRole("cell", { name: "nova" })).toBeNull(),
      wait,
    );
    const given = rowOf(givenTable(), "nova");
    expect(given.getByText("lena@northwind.example")).toBeTruthy();
    expect(given.getByRole("link", { name: "nova" }).getAttribute("href")).toBe("/nova");
  });

  it("says what a change of username breaks before giving one to someone who has one", async () => {
    open();
    const dialog = await chooseFor("kit", "priya", "priya@acme.example");
    expect(
      dialog.getByText(
        "Their username changes from priya to kit, and links to git.infrawrench.com/priya stop working. They are not charged.",
      ),
    ).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Give username" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), wait);
    await waitFor(
      () => expect(rowOf(givenTable(), "kit").getByText("priya@acme.example")).toBeTruthy(),
      wait,
    );
  });

  it("releases a reserved username after asking", async () => {
    open();
    fireEvent.click(
      rowOf(await reservedTable(), "orbit").getByRole("button", { name: "Release orbit" }),
    );
    const dialog = within(await screen.findByRole("dialog", undefined, wait));
    expect(dialog.getByText("Anyone can claim orbit once it is released.")).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Release" }));
    // The last one: the table gives way to the empty state.
    expect(await screen.findByText("No reserved usernames", undefined, wait)).toBeTruthy();
  });
});
