/**
 * The new-repository page against the dev mock through the real router:
 * the fields "Start with an agent" adds, what it refuses to send, the
 * request it makes, and that it lands on the new repository's chat with the
 * first turn already answering.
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
import { setChatTurnTransport } from "../../chat/turn";

const calls: Array<{ group: string; endpoint: string; request: unknown }> = [];

/** The dev mock's handlers as a transport, without its artificial delay, keeping what was asked. */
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
    calls.push({ group, endpoint, request });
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
  calls.length = 0;
});

const wait = { timeout: 8000 };

const made = (endpoint: string) =>
  calls.filter((call) => call.group === "repositoryLists" && call.endpoint === endpoint);

/** The form with "Start with an agent" on, and its fields there. */
async function withAgent(name: string) {
  const router = open("/new");
  fireEvent.change(await screen.findByLabelText("Name", {}, wait), { target: { value: name } });
  fireEvent.click(screen.getByLabelText("Start with an agent"));
  await modelsListed();
  return router;
}

/** The environment's models have arrived: until then the Model field only says it is loading. */
const modelsListed = () => screen.findByRole("option", { name: "Claude Opus 5.5" }, wait);

describe("the new-repository page", () => {
  it("creates a plain repository as before, with none of the agent's fields", async () => {
    const router = open("/new");
    fireEvent.change(await screen.findByLabelText("Name", {}, wait), {
      target: { value: "plain-one" },
    });
    expect(screen.queryByLabelText("What to build")).toBeNull();
    expect(screen.queryByRole("group", { name: "Deploy targets" })).toBeNull();
    expect((screen.getByLabelText("Start with an agent") as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Create repository" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/mara/plain-one"), wait);
    expect(made("create")).toHaveLength(1);
    expect(made("create")[0]!.request).toMatchObject({
      payload: { name: "plain-one", initialize: { readme: true } },
    });
    expect(made("bootstrap")).toHaveLength(0);
  });

  it("shows the agent's fields when it is turned on, fully autonomous to begin with", async () => {
    await withAgent("fields");
    expect(screen.getByLabelText("What to build")).toBeTruthy();
    const stackInput = screen.getByLabelText(/^Language or stack/) as HTMLInputElement;
    expect(stackInput).toBeTruthy();
    expect(stackInput.placeholder).toContain("TanStack Router");
    // The agent's repository always starts with a README.
    expect(screen.queryByLabelText("Initialise with a README")).toBeNull();

    const licence = screen.getByLabelText("Licence") as HTMLSelectElement;
    expect([...licence.options].map((option) => option.text)).toEqual([
      "None",
      "MIT License",
      "ISC License",
      "Apache License 2.0",
    ]);

    // Multi-provider deploy target checkboxes were replaced with a single hosting checkbox.
    expect(screen.queryByRole("group", { name: "Deploy targets" })).toBeNull();
    const hostingToggle = screen.getByLabelText(/Host on Ombud/) as HTMLInputElement;
    expect(hostingToggle.checked).toBe(false);
    expect(screen.queryByLabelText("Runtime")).toBeNull();
    fireEvent.click(hostingToggle);
    expect(screen.getByLabelText("Runtime")).toBeTruthy();
    expect(screen.getByLabelText("Branch preview access")).toBeTruthy();
    expect(
      screen.getByLabelText(/Provision Neon Postgres with Cloudflare Hyperdrive/),
    ).toBeTruthy();
    fireEvent.click(hostingToggle);

    const autonomy = screen.getByRole("group", { name: "Autonomy" });
    expect(
      (within(autonomy).getByRole("radio", { name: /^Fully autonomous/ }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    expect(within(autonomy).getByText(/merges without asking/)).toBeTruthy();
    expect(
      within(autonomy).getByRole("radio", { name: /^Ask me before each action/ }),
    ).toBeTruthy();

    // The review pickers: connected environments only, and the environment's models.
    const threads = screen.getByRole("region", { name: "Threads" });
    const environment = within(threads).getByLabelText("Environment") as HTMLSelectElement;
    expect([...environment.options].map((option) => option.text)).toEqual(["Studio", "Mac mini"]);
    expect(within(threads).getByRole("option", { name: "Claude Opus 5.5" })).toBeTruthy();
    // There is no thread or project to pick: the chat starts its own.
    expect(within(threads).queryByLabelText("Thread")).toBeNull();
    expect(screen.getByRole("button", { name: "Create and start" })).toBeTruthy();
  });

  it("sends nothing without what to build, or without a model for the threads", async () => {
    await withAgent("refused");
    fireEvent.click(screen.getByRole("button", { name: "Create and start" }));
    expect(await screen.findByText("Say what the agent is to build")).toBeTruthy();
    expect(screen.getByText("Choose the model its threads run")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("What to build"), {
      target: { value: "A notes app." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create and start" }));
    expect(screen.queryByText("Say what the agent is to build")).toBeNull();
    expect(screen.getByText("Choose the model its threads run")).toBeTruthy();
    expect(made("bootstrap")).toHaveLength(0);
    expect(made("create")).toHaveLength(0);
  });

  it("starts the repository with what was chosen and lands on its chat as it answers", async () => {
    const turns: unknown[] = [];
    setChatTurnTransport((repo, chatId, request, signal) => {
      turns.push(request);
      return mockChatTurn(repo, chatId, request, signal);
    });
    try {
      const router = await withAgent("notes-app");
      fireEvent.change(screen.getByLabelText("What to build"), {
        target: { value: "A notes app people can share.\nMarkdown and tags." },
      });
      fireEvent.change(screen.getByLabelText(/^Language or stack/), {
        target: { value: "Rust + Axum" },
      });
      fireEvent.change(screen.getByLabelText("Licence"), { target: { value: "Apache-2.0" } });
      fireEvent.click(screen.getByLabelText(/Host on Ombud/));
      fireEvent.change(screen.getByLabelText("Runtime"), { target: { value: "hybrid" } });
      fireEvent.change(screen.getByLabelText("Environment"), { target: { value: "t3env_mini" } });
      // Another environment has its own models: they are asked for again.
      await modelsListed();
      fireEvent.change(screen.getByLabelText("Model"), {
        target: { value: "claudeAgent\nclaude-opus-5-5" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Create and start" }));

      await waitFor(
        () => expect(router.state.location.pathname).toMatch(/^\/mara\/notes-app\/chat\/chat_\d+$/),
        wait,
      );
      expect(made("create")).toHaveLength(0);
      expect(made("bootstrap")).toHaveLength(1);
      expect(made("bootstrap")[0]!.request).toEqual({
        payload: {
          owner: "mara",
          name: "notes-app",
          visibility: "private",
          brief: "A notes app people can share.\nMarkdown and tags.",
          stack: "Rust + Axum",
          license: "Apache-2.0",
          targets: ["cloudflare", "neon"],
          hosting: {
            enabled: true,
            runtime: "hybrid",
            database: true,
            hyperdrive: true,
            previewProtection: "auto",
          },
          autonomy: "full",
          t3EnvironmentId: "t3env_mini",
          t3Model: {
            providerId: "claudeAgent",
            model: "claude-opus-5-5",
            reasoning: { optionId: "effort", level: "high" },
          },
        },
      });

      // The first turn is the message the server made from the form.
      expect(turns).toHaveLength(1);
      const message = (turns[0] as { message: string }).message;
      expect(message).toContain("Build this project in mara/notes-app.");
      expect(message).toContain("\nDeploy targets: Cloudflare Workers and Pages, Neon\n");
      expect(message).toContain(
        "Host on Ombud (one-click deploy & branch previews): enabled (runtime=hybrid",
      );

      const log = await screen.findByRole("log", { name: "Messages" }, wait);
      expect(within(log).getByText(/Build this project in mara\/notes-app\./)).toBeTruthy();
      expect(await within(log).findByText(/as you asked/, {}, wait)).toBeTruthy();
      // Fully autonomous: the scaffold's page was opened without asking.
      expect(await within(log).findByText(/a thread has started on it/, {}, wait)).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Approve Start a branch" })).toBeNull();
    } finally {
      setChatTurnTransport(mockChatTurn);
    }
  });

  it("has the chat ask first when the person chose that", async () => {
    const router = await withAgent("asks-first");
    fireEvent.change(screen.getByLabelText("What to build"), { target: { value: "A CLI." } });
    fireEvent.click(screen.getByRole("radio", { name: /^Ask me before each action/ }));
    fireEvent.change(screen.getByLabelText("Model"), {
      target: { value: "claudeAgent\nclaude-haiku-5-5" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create and start" }));
    await waitFor(
      () => expect(router.state.location.pathname).toMatch(/^\/mara\/asks-first\/chat\/chat_\d+$/),
      wait,
    );
    expect(made("bootstrap")[0]!.request).toMatchObject({
      payload: {
        autonomy: "ask",
        targets: [],
        t3EnvironmentId: "t3env_studio",
        t3Model: { providerId: "claudeAgent", model: "claude-haiku-5-5" },
      },
    });
    expect((made("bootstrap")[0]!.request as { payload: object }).payload).not.toHaveProperty(
      "stack",
    );
    expect(
      await screen.findByRole("region", { name: "Approve Start a branch" }, wait),
    ).toBeTruthy();
  });

  it("shows the server's refusal and stays on the form", async () => {
    const router = await withAgent("infra");
    fireEvent.change(screen.getByLabelText("Owner"), { target: { value: "acme" } });
    fireEvent.change(screen.getByLabelText("What to build"), { target: { value: "Anything." } });
    fireEvent.change(screen.getByLabelText("Model"), {
      target: { value: "claudeAgent\nclaude-haiku-5-5" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create and start" }));
    expect(
      await screen.findByText("A repository with that name exists here", {}, wait),
    ).toBeTruthy();
    expect(router.state.location.pathname).toBe("/new");
  });
});
