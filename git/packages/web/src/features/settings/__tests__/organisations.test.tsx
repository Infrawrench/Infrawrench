/**
 * Settings > Organisations against the dev mock, through the real router:
 * what each organisation shows, the name form's refusals, and a claim.
 *
 * The mock's state is the module's, so the claim that succeeds is last.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory, createRouter } from "@tanstack/react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NAMESPACE_PLAN_REQUIRED } from "@infrawrench/git-contract";
import { ApiError, setTransport, type Transport } from "../../../api/client";
import { queryClient } from "../../../api/queries";
import { setScenario } from "../../../mock/db";
import { routeTree } from "../../../routeTree.gen";

/** Answers the next claim with this instead of the mock's. */
let refuseClaim: ApiError | null = null;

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
    if (key === "namespaces.claimForOrganization" && refuseClaim !== null) {
      const refusal = refuseClaim;
      refuseClaim = null;
      throw refusal;
    }
    const handler = table.get(key);
    if (handler === undefined) throw new ApiError(501, `No mock handler for ${key}`);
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
  refuseClaim = null;
});

async function open() {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/settings/organisations"] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return within(await screen.findByRole("list", { name: "Organisations" }, wait));
}

const rowOf = (list: ReturnType<typeof within>, name: string) =>
  within(list.getByText(name).closest("li")!);

const nameField = (row: ReturnType<typeof within>) =>
  row.getByRole("textbox", { name: "Name for Northwind Labs" }) as HTMLInputElement;

describe("Settings > Organisations", () => {
  it("shows each organisation's name here, or who can give it one", async () => {
    const list = await open();
    // Its own rows: an organisation's commit emails are a list inside one.
    expect(
      list
        .getAllByRole("listitem")
        .filter(
          (item) =>
            item.parentElement?.parentElement === null ||
            item.parentElement?.getAttribute("aria-label") === "Organisations",
        ),
    ).toHaveLength(5);

    const acme = rowOf(list, "Acme");
    expect(acme.getByRole("link", { name: "ombud.io/acme" }).getAttribute("href")).toBe("/acme");
    expect(acme.getByRole("link", { name: "Create a repository" }).getAttribute("href")).toBe(
      "/new?owner=acme",
    );
    expect(acme.queryByRole("textbox", { name: /^Name for/ })).toBeNull();

    // Not an administrator there: nothing to fill in.
    const harbour = rowOf(list, "Harbour Works");
    expect(
      harbour.getByText("Ask an administrator of Harbour Works to claim its name"),
    ).toBeTruthy();
    expect(harbour.queryByRole("textbox")).toBeNull();
    expect(harbour.queryByRole("button")).toBeNull();

    // An administrator of an organisation on the free plan can claim a 7+
    // character name for free; short names (6 chars or fewer) ask to upgrade.
    const saltmarsh = rowOf(list, "Saltmarsh Studio");
    const saltmarshInput = saltmarsh.getByRole("textbox", {
      name: "Name for Saltmarsh Studio",
    }) as HTMLInputElement;
    expect(saltmarshInput.value).toBe("saltmarsh-studio");
    expect(await saltmarsh.findByText("Available", undefined, wait)).toBeTruthy();
    fireEvent.change(saltmarshInput, { target: { value: "salt" } });
    expect(saltmarsh.getByText(/Short names \(6 characters or fewer\) require Pro/)).toBeTruthy();
    expect(saltmarsh.getByRole("link", { name: "upgrade" }).getAttribute("href")).toBe(
      "https://app.infrawrench.com/org/org_saltmarsh/settings/billing",
    );
    expect((saltmarsh.getByRole("button", { name: "Claim" }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    // The paid one to claim starts from the organisation's own name.
    const northwind = rowOf(list, "Northwind Labs");
    expect(nameField(northwind).value).toBe("northwind-labs");
    expect(await northwind.findByText("Available", undefined, wait)).toBeTruthy();
  });

  it("is in the settings navigation", async () => {
    await open();
    const nav = within(screen.getByRole("navigation", { name: "Settings" }));
    const link = nav.getByRole("link", { name: "Organisations" });
    expect(link.getAttribute("href")).toBe("/settings/organisations");
    expect(link.getAttribute("aria-current")).toBe("page");
    // And, while there is a name to claim, in the workspace switcher.
    fireEvent.click(screen.getByRole("button", { name: /^Workspace: / }));
    expect(
      (await screen.findByRole("menuitem", { name: "Add an organisation" }, wait)).getAttribute(
        "href",
      ),
    ).toBe("/settings/organisations");
  });

  it("refuses a name the rules do not allow before it is sent", async () => {
    const northwind = rowOf(await open(), "Northwind Labs");
    const claim = northwind.getByRole("button", { name: "Claim" }) as HTMLButtonElement;

    fireEvent.change(nameField(northwind), { target: { value: "-nope" } });
    expect(northwind.getByRole("alert").textContent).toMatch(/start with a letter/i);
    expect(claim.disabled).toBe(true);

    fireEvent.change(nameField(northwind), { target: { value: "explore" } });
    expect(northwind.getByRole("alert").textContent).toMatch(/reserved/i);
    expect(claim.disabled).toBe(true);
  });

  it("says a name is taken as it is typed, and when the server says so", async () => {
    const northwind = rowOf(await open(), "Northwind Labs");
    fireEvent.change(nameField(northwind), { target: { value: "acme" } });
    await waitFor(
      () => expect(northwind.getByRole("alert").textContent).toBe("That name is taken"),
      wait,
    );
    expect((northwind.getByRole("button", { name: "Claim" }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    // Sent before the check came back: the answer lands under the field.
    fireEvent.change(nameField(northwind), { target: { value: "Tidewater" } });
    fireEvent.submit(nameField(northwind).closest("form")!);
    await waitFor(
      () => expect(northwind.getByRole("alert").textContent).toBe("That name is taken"),
      wait,
    );
    expect(nameField(northwind).value).toBe("Tidewater");
  });

  it("shows why when the server refuses someone who is not an administrator", async () => {
    const northwind = rowOf(await open(), "Northwind Labs");
    await northwind.findByText("Available", undefined, wait);
    refuseClaim = new ApiError(403, "This needs git:admin in the organisation");
    fireEvent.click(northwind.getByRole("button", { name: "Claim" }));
    await waitFor(
      () =>
        expect(northwind.getByRole("alert").textContent).toBe(
          "This needs git:admin in the organisation",
        ),
      wait,
    );
    // Nothing was claimed: the form is still there.
    expect(nameField(northwind).value).toBe("northwind-labs");
  });

  it("shows the plan's refusal when the server gives it", async () => {
    const northwind = rowOf(await open(), "Northwind Labs");
    await northwind.findByText("Available", undefined, wait);
    refuseClaim = new ApiError(402, NAMESPACE_PLAN_REQUIRED, "plan_required");
    fireEvent.click(northwind.getByRole("button", { name: "Claim" }));
    await waitFor(
      () => expect(northwind.getByRole("alert").textContent).toBe(NAMESPACE_PLAN_REQUIRED),
      wait,
    );
  });

  it("claims the name, and the organisation is then a place for repositories", async () => {
    const list = await open();
    const northwind = rowOf(list, "Northwind Labs");
    fireEvent.change(nameField(northwind), { target: { value: "northwind" } });
    await northwind.findByText("Available", undefined, wait);
    fireEvent.click(northwind.getByRole("button", { name: "Claim" }));

    const link = await list.findByRole("link", { name: "ombud.io/northwind" }, wait);
    expect(link.getAttribute("href")).toBe("/northwind");
    const claimed = rowOf(list, "Northwind Labs");
    expect(claimed.queryByRole("textbox", { name: /^Name for/ })).toBeNull();
    // With a name it has repositories, so the reader's commit emails there are asked for.
    expect(claimed.getByRole("region", { name: "Commit emails in Northwind Labs" })).toBeTruthy();
    expect(claimed.getByRole("link", { name: "Create a repository" }).getAttribute("href")).toBe(
      "/new?owner=northwind",
    );
    // The sidebar's workspaces are read from the same session; Saltmarsh Studio
    // is still unclaimed so the switcher continues offering this page.
    fireEvent.click(screen.getByRole("button", { name: /^Workspace: / }));
    expect(await screen.findByRole("menuitemradio", { name: "Northwind Labs" }, wait)).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Add an organisation" })).toBeTruthy();
  });

  it("lists the reader's commit emails under each organisation with a name", async () => {
    const list = await open();
    const acme = within(await list.findByRole("region", { name: "Commit emails in Acme" }, wait));
    expect(acme.getByRole("heading", { name: "Commit emails" })).toBeTruthy();
    const rows = within(acme.getByRole("list", { name: "Commit emails in Acme" }));
    const [verified, added] = rows.getAllByRole("listitem");
    expect(verified!.textContent).toContain("mara@lindqvist.example");
    expect(within(verified!).getByText("Verified")).toBeTruthy();
    expect(within(verified!).queryByRole("button", { name: "Verify" })).toBeNull();
    // One that was only added counts all the same: nothing says it is waiting.
    expect(added!.textContent).toContain("mara.lindqvist@harbour.example");
    expect(within(added!).queryByText("Verified")).toBeNull();
    expect(within(added!).queryByText(/pending|waiting|unverified/i)).toBeNull();
    expect(within(added!).getByRole("button", { name: "Verify" })).toBeTruthy();
    expect(within(added!).queryByRole("textbox")).toBeNull();
    // Tidewater has a name and none yet; one without a name is not asked.
    const tidewater = within(list.getByRole("region", { name: "Commit emails in Tidewater" }));
    expect(tidewater.queryByRole("list")).toBeNull();
    expect(tidewater.getByRole("textbox", { name: "Add an address in Tidewater" })).toBeTruthy();
    expect(list.queryByRole("region", { name: "Commit emails in Harbour Works" })).toBeNull();
    expect(list.queryByRole("region", { name: "Commit emails in Saltmarsh Studio" })).toBeNull();
  });

  it("verifies an address when asked, with the code's field in that row only", async () => {
    const list = await open();
    const acme = within(await list.findByRole("region", { name: "Commit emails in Acme" }, wait));
    const name = "Code sent to mara.lindqvist@harbour.example";
    expect(acme.queryByRole("textbox", { name })).toBeNull();
    fireEvent.click(acme.getByRole("button", { name: "Verify" }));
    const field = () => acme.getByRole("textbox", { name });
    expect(field()).toBeTruthy();
    // The one field, beside the one for adding.
    expect(acme.getAllByRole("textbox")).toHaveLength(2);
    // Cancel puts the row back as it was, and the address still counts.
    fireEvent.click(acme.getByRole("button", { name: "Cancel" }));
    expect(acme.queryByRole("textbox", { name })).toBeNull();
    fireEvent.click(acme.getByRole("button", { name: "Verify" }));

    fireEvent.change(field(), { target: { value: "WXYZ-9999" } });
    fireEvent.click(acme.getByRole("button", { name: "Verify" }));
    expect((await acme.findByRole("alert", undefined, wait)).textContent).toBe(
      "That code is not right",
    );
    // As the message shows it or not: any case, with or without the dash.
    fireEvent.change(field(), { target: { value: "abcd2345" } });
    fireEvent.click(acme.getByRole("button", { name: "Verify" }));
    await waitFor(() => expect(acme.getAllByText("Verified")).toHaveLength(2), wait);
    expect(acme.queryByRole("button", { name: "Verify" })).toBeNull();
    expect(acme.queryByRole("textbox", { name })).toBeNull();
  });

  it("adds an address, which counts at once, and removes one after asking", async () => {
    const list = await open();
    const tidewater = within(
      await list.findByRole("region", { name: "Commit emails in Tidewater" }, wait),
    );
    const input = tidewater.getByRole("textbox", { name: "Add an address in Tidewater" });
    const addButton = tidewater.getByRole("button", { name: "Add" }) as HTMLButtonElement;
    expect(addButton.disabled).toBe(true);

    // Another member's address, and a bot's, are refused in a sentence under the field.
    fireEvent.change(input, { target: { value: "jonas@acme.example" } });
    fireEvent.click(addButton);
    expect((await tidewater.findByRole("alert", undefined, wait)).textContent).toBe(
      "That address belongs to another member of the organisation",
    );
    fireEvent.change(input, { target: { value: "noreply@anthropic.com" } });
    fireEvent.click(addButton);
    expect(
      await tidewater.findByText("That address belongs to a bot account", undefined, wait),
    ).toBeTruthy();

    fireEvent.change(input, { target: { value: "Mara@Old.Example" } });
    fireEvent.click(addButton);
    expect(await tidewater.findByText("mara@old.example", undefined, wait)).toBeTruthy();
    // No code is asked for: the row offers to verify, and no more.
    expect(tidewater.queryByRole("textbox", { name: /^Code sent to/ })).toBeNull();
    expect(tidewater.getByRole("button", { name: "Verify" })).toBeTruthy();
    expect((input as HTMLInputElement).value).toBe("");
    // The same address is its own in another organisation: Acme's list is as it was.
    expect(
      within(list.getByRole("region", { name: "Commit emails in Acme" })).queryByText(
        "mara@old.example",
      ),
    ).toBeNull();

    // Removing asks first, and Cancel keeps the address.
    fireEvent.click(tidewater.getByRole("button", { name: "Remove mara@old.example" }));
    const asked = within(await screen.findByRole("dialog", undefined, wait));
    expect(asked.getByText("Remove commit email")).toBeTruthy();
    fireEvent.click(asked.getByRole("button", { name: "Cancel" }));
    expect(tidewater.getByText("mara@old.example")).toBeTruthy();
    fireEvent.click(tidewater.getByRole("button", { name: "Remove mara@old.example" }));
    fireEvent.click(
      within(await screen.findByRole("dialog", undefined, wait)).getByRole("button", {
        name: "Remove",
      }),
    );
    await waitFor(() => expect(tidewater.queryByText("mara@old.example")).toBeNull(), wait);
  });

  it("shows an address another member added as waiting for its code", async () => {
    const list = await open();
    const tidewater = within(
      await list.findByRole("region", { name: "Commit emails in Tidewater" }, wait),
    );
    fireEvent.change(tidewater.getByRole("textbox", { name: "Add an address in Tidewater" }), {
      target: { value: "builds@harbour.example" },
    });
    fireEvent.click(tidewater.getByRole("button", { name: "Add" }));
    const field = await tidewater.findByRole(
      "textbox",
      { name: "Code sent to builds@harbour.example" },
      wait,
    );
    expect(
      tidewater.getByText("Another member added this address. It counts for you once verified."),
    ).toBeTruthy();
    // Its code is the only way on: there is nothing to cancel back to.
    expect(tidewater.queryByRole("button", { name: "Cancel" })).toBeNull();
    fireEvent.change(field, { target: { value: "ABCD-2345" } });
    fireEvent.click(tidewater.getByRole("button", { name: "Verify" }));
    expect(await tidewater.findByText("Verified", undefined, wait)).toBeTruthy();
    expect(tidewater.queryByText(/Another member added/)).toBeNull();
    // Left as it was found for the next test.
    fireEvent.click(tidewater.getByRole("button", { name: "Remove builds@harbour.example" }));
    fireEvent.click(
      within(await screen.findByRole("dialog", undefined, wait)).getByRole("button", {
        name: "Remove",
      }),
    );
    await waitFor(() => expect(tidewater.queryByText("builds@harbour.example")).toBeNull(), wait);
  });

  it("claims a free organisation's 7+ character name and renames it", async () => {
    const list = await open();
    const saltmarsh = rowOf(list, "Saltmarsh Studio");
    const saltmarshInput = saltmarsh.getByRole("textbox", {
      name: "Name for Saltmarsh Studio",
    }) as HTMLInputElement;
    expect(saltmarshInput.value).toBe("saltmarsh-studio");
    await saltmarsh.findByText("Available", undefined, wait);
    fireEvent.click(saltmarsh.getByRole("button", { name: "Claim" }));
    expect(
      (await list.findByRole("link", { name: "ombud.io/saltmarsh-studio" }, wait)).getAttribute(
        "href",
      ),
    ).toBe("/saltmarsh-studio");

    // A free org administrator can also rename to another 7+ character name.
    const claimedSaltmarsh = rowOf(list, "Saltmarsh Studio");
    fireEvent.click(claimedSaltmarsh.getByRole("button", { name: "Rename" }));
    const renameInput = claimedSaltmarsh.getByRole("textbox", {
      name: "Rename saltmarsh-studio",
    }) as HTMLInputElement;
    fireEvent.change(renameInput, { target: { value: "salt" } });
    expect(
      claimedSaltmarsh.getByText(/Short names \(6 characters or fewer\) require Pro/),
    ).toBeTruthy();
    expect(
      (claimedSaltmarsh.getByRole("button", { name: "Save name" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.change(renameInput, { target: { value: "saltmarsh-hq" } });
    await claimedSaltmarsh.findByText("Available", undefined, wait);
    fireEvent.click(claimedSaltmarsh.getByRole("button", { name: "Save name" }));
    expect(
      (await list.findByRole("link", { name: "ombud.io/saltmarsh-hq" }, wait)).getAttribute("href"),
    ).toBe("/saltmarsh-hq");

    // With nothing left to claim, the switcher stops offering this page.
    fireEvent.click(screen.getByRole("button", { name: /^Workspace: / }));
    expect(
      await screen.findByRole("menuitemradio", { name: "Saltmarsh Studio" }, wait),
    ).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Add an organisation" })).toBeNull();
  });
});
