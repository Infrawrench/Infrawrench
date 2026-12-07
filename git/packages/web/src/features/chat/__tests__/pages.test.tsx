/**
 * The Chat tab against the dev mock through the real router: the tab and the
 * reader's chats, a call waiting for approval and approving it, a new chat
 * whose first message streams into its own page, autonomous mode (turned on
 * only after a confirmation, a call then running by itself and saying so,
 * and the mode put back by a limit), and the line a signed-out reader gets.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory, createRouter } from "@tanstack/react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ApiError, setTransport, type Transport } from "../../../api/client";
import { queryClient } from "../../../api/queries";
import { mockChatTurn } from "../../../mock/chats-data";
import { setScenario } from "../../../mock/db";
import { routeTree } from "../../../routeTree.gen";
import { setChatTurnTransport } from "../turn";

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

vi.setConfig({ testTimeout: 20_000 });

beforeAll(() => {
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
  // jsdom has no modal dialogs: the confirmation opens as an ordinary one.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
  setTransport(mockTransport());
  setChatTurnTransport(mockChatTurn);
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
  setScenario("signed-in");
});

const wait = { timeout: 8000 };

describe("the Chat tab", () => {
  it("lists the reader's chats and waits on a call for approval", async () => {
    open("/acme/infra/chat/chat_0002");
    const chats = await screen.findByRole("navigation", { name: "Chats" }, wait);
    expect(
      within(chats).getByRole("link", { name: /Where do the peering routes live/ }),
    ).toBeTruthy();
    expect(
      within(chats)
        .getByRole("link", { name: /Raise the backup retention/ })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(screen.getByRole("link", { name: "Chat" }).getAttribute("href")).toBe(
      "/acme/infra/chat",
    );

    const card = await screen.findByRole("region", { name: "Approve Start a branch" }, wait);
    expect(within(card).getByText(/"branch": "chat\/backup-retention"/)).toBeTruthy();
    // A dot on its row in the list, and a badge with a Stop button over the conversation.
    expect(within(chats).getByText("Container running")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop container" })).toBeTruthy();
    expect(screen.getByRole("log", { name: "Messages" }).getAttribute("aria-live")).toBe("polite");

    fireEvent.click(within(card).getByRole("button", { name: "Approve" }));
    expect(await screen.findByText(/The branch has its page now/, {}, wait)).toBeTruthy();
    await waitFor(
      () => expect(screen.queryByRole("region", { name: "Approve Start a branch" })).toBeNull(),
      wait,
    );
  });

  it("shows what the forge told a chat as a row of its own, not as the reader speaking", async () => {
    open("/acme/infra/chat/chat_0005");
    const log = await screen.findByRole("log", { name: "Messages" }, wait);
    await within(log).findAllByText("Forge events", {}, wait);
    expect(within(log).getAllByText("Forge events")).toHaveLength(2);
    // Each event names its page, as a link to it, and says what happened in words.
    const pages = within(log).getAllByRole("link", {
      name: /#12 Peer with the shared services VPC/,
    });
    expect(pages[0]!.getAttribute("href")).toBe("/acme/infra/branches/feature/vpc-peering");
    expect(within(log).getByText(/version 4 was pushed/)).toBeTruthy();
    expect(within(log).getByText(/its checks failed \(1 failed\)/)).toBeTruthy();
    expect(within(log).getByText(/it was marked ready for review/)).toBeTruthy();
    // The reader said one thing in this chat; the events are not theirs.
    expect(within(log).getAllByText("You:")).toHaveLength(1);
  });

  it("asks about an answer's three calls one at a time, starting with the first", async () => {
    open("/acme/infra/chat/chat_0003");
    const name = { name: "Approve Start work from an ask" };
    const first = await screen.findByRole("region", name, wait);
    // The one card is the first call's; the two after it are rows that have not run.
    expect(screen.getAllByRole("region", name)).toHaveLength(1);
    expect(within(first).getByText(/"branch": "chat\/peering-routes"/)).toBeTruthy();
    const log = screen.getByRole("log", { name: "Messages" });
    expect(within(log).getAllByText(/^Not run yet/)).toHaveLength(2);

    fireEvent.click(within(first).getByRole("button", { name: "Approve" }));
    // It ran, and the card is now the second call's.
    await waitFor(
      () =>
        expect(
          within(screen.getByRole("region", name)).getByText(/"branch": "chat\/flow-logs"/),
        ).toBeTruthy(),
      wait,
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(within(log).queryByText(/not the call waiting/)).toBeNull();
    await waitFor(() => expect(within(log).getAllByText(/^Not run yet/)).toHaveLength(1), wait);

    fireEvent.click(
      within(screen.getByRole("region", name)).getByRole("button", { name: "Approve" }),
    );
    await waitFor(
      () =>
        expect(
          within(screen.getByRole("region", name)).getByText(/"branch": "chat\/nat-per-zone"/),
        ).toBeTruthy(),
      wait,
    );
    fireEvent.click(
      within(screen.getByRole("region", name)).getByRole("button", { name: "Approve" }),
    );
    expect(await screen.findByText(/The branch has its page now/, {}, wait)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("region", name)).toBeNull(), wait);
  });

  it("creates a chat from its first message and streams the answer into its page", async () => {
    const router = open("/acme/infra/chat");
    const field = await screen.findByRole("textbox", { name: "Message" }, wait);
    // The branch the chat reads is picked in the composer, beside the model.
    const composer = field.closest("form");
    expect(composer).not.toBeNull();
    expect(
      within(composer as HTMLElement).getByRole("button", { name: /^Switch branch: / }),
    ).toBeTruthy();
    fireEvent.change(field, { target: { value: "Open a branch that adds flow logs" } });
    fireEvent.keyDown(field, { key: "Enter" });

    await waitFor(
      () => expect(router.state.location.pathname).toMatch(/^\/acme\/infra\/chat\/chat_\d+$/),
      wait,
    );
    const log = await screen.findByRole("log", { name: "Messages" }, wait);
    expect(within(log).getByText("Open a branch that adds flow logs")).toBeTruthy();
    expect(
      await within(log).findByText(/Let me look at the repository first/, {}, wait),
    ).toBeTruthy();
    expect(
      await screen.findByRole("region", { name: "Approve Start a branch" }, wait),
    ).toBeTruthy();
    expect(within(log).getByText("Read a file")).toBeTruthy();
  });

  it("shows a running command's output as it prints, with the row closed", async () => {
    open("/acme/infra/chat");
    const field = await screen.findByRole("textbox", { name: "Message" }, wait);
    fireEvent.change(field, { target: { value: "Run the tests" } });
    fireEvent.keyDown(field, { key: "Enter" });

    const tail = await screen.findByLabelText("Latest output", {}, wait);
    await waitFor(
      () => expect(within(tail).getByText("Initializing modules...")).toBeTruthy(),
      wait,
    );
    // The command shows as itself, not as the JSON it was given.
    const log = screen.getByRole("log", { name: "Messages" });
    expect(
      within(log).getByText("terraform init -backend=false && terraform validate"),
    ).toBeTruthy();
    // Done: the tail goes, and the call reads as finished.
    await waitFor(() => expect(screen.queryByLabelText("Latest output")).toBeNull(), wait);
    expect(await within(log).findByText(/Ask me to open a branch/, {}, wait)).toBeTruthy();
  });

  it("sends the model and effort picked under the field with the message", async () => {
    const sent: unknown[] = [];
    setChatTurnTransport((repo, chatId, request, signal) => {
      sent.push(request);
      return mockChatTurn(repo, chatId, request, signal);
    });
    try {
      open("/acme/infra/chat");
      const field = await screen.findByRole("textbox", { name: "Message" }, wait);
      fireEvent.click(screen.getByRole("button", { name: /Model: Claude Opus 5\.5/ }));
      const models = screen.getByRole("listbox", { name: "Model" });
      // Names only: no vendor marks in the picker, just the tick on the one chosen.
      expect(models.querySelectorAll("img")).toHaveLength(0);
      expect(models.querySelectorAll("svg")).toHaveLength(1);
      fireEvent.click(within(models).getByRole("option", { name: /Claude Sonnet 5\.5/ }));
      fireEvent.click(screen.getByRole("button", { name: /Effort: Medium/ }));
      fireEvent.click(screen.getByRole("menuitemradio", { name: "Low" }));
      expect(screen.getByRole("button", { name: /Model: Claude Sonnet 5\.5/ })).toBeTruthy();

      fireEvent.change(field, { target: { value: "Where are the flow logs?" } });
      fireEvent.keyDown(field, { key: "Enter" });
      await waitFor(() => expect(sent).toHaveLength(1), wait);
      expect(sent[0]).toEqual({
        model: "claude-sonnet-5-5",
        effort: "low",
        message: "Where are the flow logs?",
      });
    } finally {
      setChatTurnTransport(mockChatTurn);
      window.localStorage.clear();
    }
  });

  it("turns autonomous mode on only after a confirmation, and then runs a change by itself", async () => {
    const sent: unknown[] = [];
    const transport = mockTransport();
    setTransport(async (call) => {
      if (call.endpoint === "setAutonomy") sent.push(call.request);
      return transport(call);
    });
    try {
      open("/acme/infra/chat/chat_0001");
      const mode = await screen.findByRole("group", { name: "Changes to the repository" }, wait);
      const ask = within(mode).getByRole("button", { name: "Ask first" });
      const autonomous = within(mode).getByRole("button", { name: "Autonomous" });
      expect(ask.getAttribute("aria-pressed")).toBe("true");

      // Cancelled: nothing is sent, and the chat still asks.
      fireEvent.click(autonomous);
      const asked = within(await screen.findByRole("dialog", undefined, wait));
      expect(asked.getByText(/without asking first/)).toBeTruthy();
      expect(asked.getByText(/It still asks before deleting a branch/)).toBeTruthy();
      expect(asked.getByText(/once it has cost \$10\.00/)).toBeTruthy();
      fireEvent.click(asked.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), wait);
      expect(sent).toHaveLength(0);
      expect(ask.getAttribute("aria-pressed")).toBe("true");

      // Confirmed: the mode is set on the server, and the page follows it.
      fireEvent.click(autonomous);
      fireEvent.click(
        within(await screen.findByRole("dialog", undefined, wait)).getByRole("button", {
          name: "Turn on",
        }),
      );
      await waitFor(() => expect(autonomous.getAttribute("aria-pressed")).toBe("true"), wait);
      expect(sent).toEqual([
        {
          params: { owner: "acme", repo: "infra", chatId: "chat_0001" },
          payload: { autonomy: "full" },
        },
      ]);

      // A change now runs with nobody asked, and its row says so.
      const field = screen.getByRole("textbox", { name: "Message" });
      fireEvent.change(field, { target: { value: "Open a branch for flow logs" } });
      fireEvent.keyDown(field, { key: "Enter" });
      const log = screen.getByRole("log", { name: "Messages" });
      expect(await within(log).findByText("Ran automatically", {}, wait)).toBeTruthy();
      expect(await within(log).findByText(/The branch has its page now/, {}, wait)).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Approve Start a branch" })).toBeNull();
      // It is still marked once the stored conversation is what shows.
      await waitFor(() => expect(screen.queryByText("Answering")).toBeNull(), wait);
      expect(within(log).getByText("Ran automatically")).toBeTruthy();

      // Back to asking is one click, with nothing to confirm.
      fireEvent.click(ask);
      await waitFor(() => expect(ask.getAttribute("aria-pressed")).toBe("true"), wait);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(sent).toHaveLength(2);
      expect(sent[1]).toMatchObject({ payload: { autonomy: "ask" } });
    } finally {
      setTransport(mockTransport());
    }
  });

  it("says why a chat left autonomous mode, and why a call waits in one that is in it", async () => {
    open("/acme/infra/chat/chat_0004");
    // Over the conversation, and again on the call that waits because of it.
    expect(
      await screen.findAllByText(/Autonomous mode is off: this chat has cost \$10/, {}, wait),
    ).toHaveLength(2);
    const mode = screen.getByRole("group", { name: "Changes to the repository" });
    expect(
      within(mode).getByRole("button", { name: "Ask first" }).getAttribute("aria-pressed"),
    ).toBe("true");
    const log = screen.getByRole("log", { name: "Messages" });
    // What ran by itself before the limit stays marked.
    expect(within(log).getAllByText("Ran automatically")).toHaveLength(1);
    const card = screen.getByRole("region", { name: "Approve Merge a branch" });
    expect(within(card).getByText(/Autonomous mode is off/)).toBeTruthy();
  });

  it("asks a signed-out reader to sign in", async () => {
    setScenario("signed-out");
    open("/acme/edge-router/chat");
    const line = await screen.findByText("Sign in to chat with this repository", {}, wait);
    expect(within(line.parentElement!).getByRole("link", { name: "Sign in" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  });
});
