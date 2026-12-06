import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  GIT_AGENT_MACHINE_LIMITS,
  type GitAgentMachineHost,
  type GitAgentMachineSettings,
} from "@infrawrench/client-core";

import { GitAgentMachinesCard } from "../settings/GitAgentMachinesCard.js";
import {
  agentMachineForm,
  agentMachineInput,
  centsAsDollars,
  parseMachineCount,
  parseSpendLimitCents,
} from "../settings/git-agent-machines.js";
import { SettingsHostProvider, type SettingsHostValue } from "../settings/host.js";

/**
 * Settings > Git, the Agent machines card. Which providers can host a
 * machine is the plugins' to say, so these fixtures use made-up ones: the
 * card has to work from the labels the API sends and name nobody itself.
 */

const LIMITED: GitAgentMachineHost = {
  accountId: "acc-1",
  name: "Platform team",
  pluginId: "sandboxes",
  label: "Example Sandboxes",
  models: [
    { id: "model-large", label: "Large" },
    { id: "model-small", label: "Small" },
  ],
  spendLimit: true,
  helpLink: { label: "About Example Sandboxes", url: "https://sandboxes.example/docs" },
};

const UNLIMITED: GitAgentMachineHost = {
  accountId: "acc-2",
  name: "Research",
  pluginId: "runners",
  label: "Example Runners",
  models: [{ id: "runner-1", label: "Runner One" }],
  spendLimit: false,
  helpLink: null,
};

function settings(over: Partial<GitAgentMachineSettings> = {}): GitAgentMachineSettings {
  return {
    enabled: false,
    accountId: null,
    model: null,
    maxMachines: GIT_AGENT_MACHINE_LIMITS.defaultMachines,
    maxCostCents: null,
    hosts: [LIMITED, UNLIMITED],
    running: 0,
    idleMinutes: GIT_AGENT_MACHINE_LIMITS.idleMinutes,
    ...over,
  };
}

interface Harness {
  gets: string[];
  puts: Array<{ path: string; body: unknown }>;
  opened: string[];
}

function renderCard(
  initial: GitAgentMachineSettings,
  opts: {
    canAdmin?: boolean;
    put?: (body: unknown) => GitAgentMachineSettings;
    get?: () => GitAgentMachineSettings;
  } = {},
): Harness {
  const harness: Harness = { gets: [], puts: [], opened: [] };
  const host = {
    orgId: "org-1",
    api: {
      async get<T>(path: string): Promise<T> {
        harness.gets.push(path);
        return (opts.get?.() ?? initial) as T;
      },
      async put<T>(path: string, body?: unknown): Promise<T> {
        harness.puts.push({ path, body });
        if (!opts.put) throw new Error("unexpected PUT");
        return opts.put(body) as T;
      },
      async post<T>(): Promise<T> {
        return {} as T;
      },
      async patch<T>(): Promise<T> {
        return {} as T;
      },
      async delete<T>(): Promise<T> {
        return {} as T;
      },
    },
    has: () => true,
    hasAny: () => true,
    permissionsLoading: false,
    async refreshPermissions() {},
    async fetchText() {
      return "";
    },
    openWorkspace() {},
    openSection() {},
    openExternal(url: string) {
      harness.opened.push(url);
    },
    onAccountDeleted() {},
    approvals: {},
  } as unknown as SettingsHostValue;
  render(
    <SettingsHostProvider value={host}>
      <GitAgentMachinesCard canAdmin={opts.canAdmin ?? true} />
    </SettingsHostProvider>,
  );
  return harness;
}

const connection = () => screen.getByLabelText("Connection") as HTMLSelectElement;
const model = () => screen.getByLabelText("Model") as HTMLSelectElement;
const save = () => screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;

describe("the form's numbers", () => {
  it("takes a whole number of machines within the limit and nothing else", () => {
    expect(parseMachineCount("1")).toBe(1);
    expect(parseMachineCount(` ${GIT_AGENT_MACHINE_LIMITS.maxMachines} `)).toBe(
      GIT_AGENT_MACHINE_LIMITS.maxMachines,
    );
    expect(parseMachineCount("0")).toBeNull();
    expect(parseMachineCount(String(GIT_AGENT_MACHINE_LIMITS.maxMachines + 1))).toBeNull();
    expect(parseMachineCount("2.5")).toBeNull();
    expect(parseMachineCount("")).toBeNull();
  });

  it("reads a spend limit in dollars as cents, and empty as none", () => {
    expect(parseSpendLimitCents("")).toBeNull();
    expect(parseSpendLimitCents("25")).toBe(2500);
    // 19.99 * 100 is 1998.9999999999998 in floating point.
    expect(parseSpendLimitCents("19.99")).toBe(1999);
    expect(parseSpendLimitCents("1.005")).toBe("invalid");
    expect(parseSpendLimitCents("-5")).toBe("invalid");
    expect(parseSpendLimitCents("0.5")).toBe("invalid");
    expect(parseSpendLimitCents(String(GIT_AGENT_MACHINE_LIMITS.maxCostCents / 100 + 1))).toBe(
      "invalid",
    );
    expect(centsAsDollars(2500)).toBe("25");
    expect(centsAsDollars(2550)).toBe("25.50");
  });

  it("sends no spend limit for a provider that holds none, whatever was typed", () => {
    const form = { ...agentMachineForm(settings({ accountId: "acc-2" })), spend: "40" };
    expect(agentMachineInput(form, UNLIMITED)).toEqual({
      input: {
        enabled: false,
        accountId: "acc-2",
        model: null,
        maxMachines: GIT_AGENT_MACHINE_LIMITS.defaultMachines,
        maxCostCents: null,
      },
    });
    expect(agentMachineInput({ ...form, accountId: "acc-1" }, LIMITED)).toEqual({
      input: expect.objectContaining({ accountId: "acc-1", maxCostCents: 4000 }),
    });
    expect(agentMachineInput({ ...form, machines: "0" }, LIMITED)).toEqual({
      problem: "machines",
    });
  });

  it("reads a connection that can no longer host a machine as none", () => {
    expect(agentMachineForm(settings({ accountId: "acc-gone" })).accountId).toBeNull();
  });
});

describe("GitAgentMachinesCard", () => {
  it("says so, and offers nothing to configure, when no connection can host a machine", async () => {
    renderCard(settings({ hosts: [] }));
    expect(await screen.findByText("No connected account can host an agent machine.")).toBeTruthy();
    expect(screen.queryByLabelText("Connection")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("lists each connection by its name and the provider's own label", async () => {
    renderCard(settings());
    await screen.findByLabelText("Connection");
    const options = Array.from(connection().options).map((option) => option.textContent);
    expect(options).toEqual([
      "Choose a connection",
      "Platform team (Example Sandboxes)",
      "Research (Example Runners)",
    ]);
  });

  it("offers the chosen connection's models, with Default for the provider's own", async () => {
    renderCard(settings({ accountId: "acc-1", model: "model-small" }));
    await screen.findByLabelText("Model");
    expect(Array.from(model().options).map((option) => option.textContent)).toEqual([
      "Default",
      "Large",
      "Small",
    ]);
    expect(model().value).toBe("model-small");

    // Another provider's model means nothing on this one.
    fireEvent.change(connection(), { target: { value: "acc-2" } });
    expect(Array.from(model().options).map((option) => option.textContent)).toEqual([
      "Default",
      "Runner One",
    ]);
    expect(model().value).toBe("");
  });

  it("keeps a saved model the provider's list does not name", async () => {
    renderCard(settings({ accountId: "acc-1", model: "model-custom" }));
    await screen.findByLabelText("Model");
    expect(model().value).toBe("model-custom");
    expect(save().disabled).toBe(true);
  });

  it("shows the spend limit and the help link only where the provider has them", async () => {
    const harness = renderCard(settings({ accountId: "acc-1", maxCostCents: 2550 }));
    const spend = (await screen.findByLabelText(
      "Spend limit per machine (USD)",
    )) as HTMLInputElement;
    expect(spend.value).toBe("25.50");
    fireEvent.click(screen.getByRole("button", { name: "About Example Sandboxes" }));
    expect(harness.opened).toEqual(["https://sandboxes.example/docs"]);

    fireEvent.change(connection(), { target: { value: "acc-2" } });
    expect(screen.queryByLabelText("Spend limit per machine (USD)")).toBeNull();
    expect(screen.queryByRole("button", { name: /About/ })).toBeNull();
  });

  it("saves dollars as cents and shows what the server kept", async () => {
    const harness = renderCard(settings(), {
      put: (body) => settings({ ...(body as Partial<GitAgentMachineSettings>), running: 2 }),
    });
    await screen.findByLabelText("Connection");
    expect(save().disabled).toBe(true);

    fireEvent.click(screen.getByRole("switch"));
    fireEvent.change(connection(), { target: { value: "acc-1" } });
    fireEvent.change(model(), { target: { value: "model-large" } });
    fireEvent.change(screen.getByLabelText(/^Machines at once/), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("Spend limit per machine (USD)"), {
      target: { value: "12.5" },
    });
    fireEvent.click(save());

    await waitFor(() => expect(harness.puts).toHaveLength(1));
    expect(harness.puts[0]).toEqual({
      path: "/api/org/org-1/git/agent-machines",
      body: {
        enabled: true,
        accountId: "acc-1",
        model: "model-large",
        maxMachines: 5,
        maxCostCents: 1250,
      },
    });
    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(screen.getByText("Running now: 2")).toBeTruthy();
    expect(save().disabled).toBe(true);
  });

  it("shows the server's refusal as it was sent", async () => {
    renderCard(settings(), {
      put: () => {
        throw new Error("Choose the connection machines run on before turning them on.");
      },
    });
    await screen.findByLabelText("Connection");
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.click(save());
    expect(
      await screen.findByText("Choose the connection machines run on before turning them on."),
    ).toBeTruthy();
    // Still to be saved.
    expect(save().disabled).toBe(false);
  });

  it("stops a number the server would refuse before asking it", async () => {
    const harness = renderCard(settings({ accountId: "acc-1" }), { put: () => settings() });
    fireEvent.change(await screen.findByLabelText(/^Machines at once/), {
      target: { value: String(GIT_AGENT_MACHINE_LIMITS.maxMachines + 1) },
    });
    fireEvent.click(save());
    expect(
      await screen.findByText(
        `Machines at once is a whole number from 1 to ${GIT_AGENT_MACHINE_LIMITS.maxMachines}`,
      ),
    ).toBeTruthy();
    expect(harness.puts).toHaveLength(0);
  });

  it("is read-only without git:admin", async () => {
    renderCard(settings({ enabled: true, accountId: "acc-1" }), { canAdmin: false });
    await screen.findByLabelText("Connection");
    expect(connection().disabled).toBe(true);
    expect(model().disabled).toBe(true);
    expect((screen.getByRole("switch") as HTMLButtonElement).disabled).toBe(true);
    expect(save().disabled).toBe(true);
  });

  it("refreshes the running count without dropping an edit", async () => {
    let running = 1;
    const harness = renderCard(settings({ accountId: "acc-1" }), {
      get: () => settings({ accountId: "acc-1", running }),
    });
    expect(await screen.findByText("Running now: 1")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Machines at once/), { target: { value: "7" } });

    running = 3;
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText("Running now: 3")).toBeTruthy();
    expect(harness.gets).toHaveLength(2);
    expect((screen.getByLabelText(/^Machines at once/) as HTMLInputElement).value).toBe("7");
    expect(save().disabled).toBe(false);
  });
});
