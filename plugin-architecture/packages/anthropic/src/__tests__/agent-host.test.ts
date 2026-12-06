import { hostClient } from "@infrawrench/plugin-base/effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnthropicClient } from "../client.js";

interface Call {
  method: string;
  path: string;
  body: unknown;
  headers: Record<string, string>;
}

let calls: Call[] = [];

const answer = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  }) as unknown as Response;

function install(handler: (call: Call) => Response) {
  vi.spyOn(globalThis, "fetch").mockImplementation((async (url: string, init?: RequestInit) => {
    const parsed = new URL(String(url));
    const call: Call = {
      method: init?.method ?? "GET",
      path: `${parsed.pathname}${parsed.search}`,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      headers: (init?.headers ?? {}) as Record<string, string>,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch);
}

const client = () => hostClient(new AnthropicClient({ apiKey: "sk-ant-api03-test" }));

const spec = {
  name: "acme/app fix-login",
  prompt: "Fix the login form.",
  system: "You work on one branch.",
  hosts: ["git.example.test"],
  secrets: [{ name: "FORGE_TOKEN", value: "iwj_not-a-real-token", hosts: ["git.example.test"] }],
  tags: { "infrawrench-agent": "org-1", "infrawrench-agent-machine": "m-1" },
};

beforeEach(() => {
  calls = [];
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("agentHostStart", () => {
  it("makes the agent and environment once, a vault for the secret, and a session that starts working", async () => {
    install((call) => {
      if (call.path === "/v1/agents") return answer({ id: "agent_1" });
      if (call.path === "/v1/environments") return answer({ id: "env_1" });
      if (call.path === "/v1/vaults") return answer({ id: "vlt_1" });
      if (call.path === "/v1/vaults/vlt_1/credentials") return answer({ id: "vcrd_1" });
      if (call.path === "/v1/sessions") return answer({ id: "sesn_1", status: "running" });
      return answer({ error: { message: "unexpected" } }, 500);
    });

    const started = await client().agentHostStart!(spec);

    expect(started.handle).toEqual({
      id: "sesn_1",
      label: "Claude session sesn_1",
      data: { vaultId: "vlt_1" },
    });
    expect(started.setup).toMatchObject({ agentId: "agent_1", environmentId: "env_1" });
    for (const call of calls) {
      expect(call.headers["anthropic-beta"]).toBe("managed-agents-2026-04-01");
      expect(call.headers["x-api-key"]).toBe("sk-ant-api03-test");
    }

    const agent = calls.find((c) => c.path === "/v1/agents")!.body as {
      system: string;
      tools: Array<{ default_config: { permission_policy: { type: string } } }>;
    };
    expect(agent.system).toBe("You work on one branch.");
    expect(agent.tools[0]!.default_config.permission_policy.type).toBe("always_allow");

    const credential = calls.find((c) => c.path === "/v1/vaults/vlt_1/credentials")!.body;
    expect(credential).toEqual({
      display_name: "FORGE_TOKEN",
      auth: {
        type: "environment_variable",
        secret_name: "FORGE_TOKEN",
        secret_value: "iwj_not-a-real-token",
        networking: { type: "limited", allowed_hosts: ["git.example.test"] },
        injection_location: { header: true },
      },
    });

    const session = calls.find((c) => c.path === "/v1/sessions")!.body as Record<string, unknown>;
    expect(session["agent"]).toBe("agent_1");
    expect(session["environment_id"]).toBe("env_1");
    expect(session["vault_ids"]).toEqual(["vlt_1"]);
    expect(session["metadata"]).toEqual({ ...spec.tags, "infrawrench-vault": "vlt_1" });
    expect(session["initial_events"]).toEqual([
      { type: "user.message", content: [{ type: "text", text: "Fix the login form." }] },
    ]);
    // The secret is in the vault and nowhere else.
    expect(JSON.stringify(session)).not.toContain("iwj_not-a-real-token");
  });

  it("reuses what an earlier start made, and updates the agent when its instructions changed", async () => {
    install((call) => {
      if (call.method === "GET" && call.path === "/v1/agents/agent_1") {
        return answer({ id: "agent_1", archived_at: null });
      }
      if (call.method === "POST" && call.path === "/v1/agents/agent_1") {
        return answer({ id: "agent_1" });
      }
      if (call.path === "/v1/environments/env_1") return answer({ id: "env_1" });
      if (call.path === "/v1/vaults") return answer({ id: "vlt_2" });
      if (call.path.endsWith("/credentials")) return answer({ id: "vcrd_2" });
      if (call.path === "/v1/sessions") return answer({ id: "sesn_2" });
      return answer({ error: { message: "unexpected" } }, 500);
    });

    const started = await client().agentHostStart!({
      ...spec,
      model: "claude-sonnet-5-5",
      maxCostMinor: 2500,
      setup: { agentId: "agent_1", agentSystem: "stale", environmentId: "env_1" },
    });

    expect(calls.some((c) => c.method === "POST" && c.path === "/v1/agents")).toBe(false);
    expect(calls.some((c) => c.method === "POST" && c.path === "/v1/environments")).toBe(false);
    expect(calls.find((c) => c.method === "POST" && c.path === "/v1/agents/agent_1")!.body).toEqual(
      { system: "You work on one branch." },
    );
    expect(started.setup["agentSystem"]).not.toBe("stale");
    const session = calls.find((c) => c.path === "/v1/sessions")!.body as Record<string, unknown>;
    expect(session["agent"]).toEqual({
      type: "agent_with_overrides",
      id: "agent_1",
      model: "claude-sonnet-5-5",
    });
    expect(session["budget"]).toEqual({
      type: "limit",
      max_list_cost: { amount: "2500", currency: "USD" },
    });
  });

  it("makes a new agent when the stored one is archived or gone", async () => {
    install((call) => {
      if (call.method === "GET" && call.path === "/v1/agents/agent_old") {
        return answer({ id: "agent_old", archived_at: "2026-11-01T00:00:00Z" });
      }
      if (call.method === "GET" && call.path === "/v1/environments/env_old") {
        return answer({ type: "error", error: { message: "not found" } }, 404);
      }
      if (call.path === "/v1/agents") return answer({ id: "agent_new" });
      if (call.path === "/v1/environments") return answer({ id: "env_new" });
      if (call.path === "/v1/sessions") return answer({ id: "sesn_3" });
      return answer({ error: { message: "unexpected" } }, 500);
    });

    const started = await client().agentHostStart!({
      ...spec,
      secrets: [],
      setup: { agentId: "agent_old", environmentId: "env_old" },
    });

    expect(started.setup).toMatchObject({ agentId: "agent_new", environmentId: "env_new" });
    expect(started.handle.data).toBeUndefined();
  });

  it("deletes the vault when the session cannot be made, and says why without the secret", async () => {
    install((call) => {
      if (call.path === "/v1/agents") return answer({ id: "agent_1" });
      if (call.path === "/v1/environments") return answer({ id: "env_1" });
      if (call.path === "/v1/vaults") return answer({ id: "vlt_1" });
      if (call.path.endsWith("/credentials")) return answer({ id: "vcrd_1" });
      if (call.method === "DELETE") return answer(undefined, 204);
      if (call.path === "/v1/sessions") {
        return answer(
          { type: "error", error: { type: "invalid_request_error", message: "No credit." } },
          400,
        );
      }
      return answer({ error: { message: "unexpected" } }, 500);
    });

    const failure = await client().agentHostStart!(spec).then(
      () => null,
      (error: unknown) => error as Error,
    );

    expect(failure?.message).toBe("Anthropic API error 400 for /v1/sessions: No credit.");
    expect(failure?.message).not.toContain("iwj_");
    expect(calls.some((c) => c.method === "DELETE" && c.path === "/v1/vaults/vlt_1")).toBe(true);
  });
});

describe("agentHostStatus", () => {
  const handle = { id: "sesn_1", label: "Claude session sesn_1" };

  it("is working while the session runs or is being rescheduled", async () => {
    install(() => answer({ id: "sesn_1", status: "rescheduling" }));
    expect(await client().agentHostStatus!(handle)).toEqual({ activity: "working" });
  });

  it("is idle after a finished turn, with what the session has cost", async () => {
    install((call) =>
      call.path === "/v1/sessions/sesn_1"
        ? answer({
            status: "idle",
            usage: { list_cost: { amount: "137", currency: "USD" } },
          })
        : answer({ data: [{ type: "session.status_idle", stop_reason: { type: "end_turn" } }] }),
    );
    expect(await client().agentHostStatus!(handle)).toEqual({
      activity: "idle",
      costMinor: 137,
      currency: "USD",
    });
    expect(calls[1]!.path).toBe(
      "/v1/sessions/sesn_1/events?order=desc&limit=10&types[]=session.status_idle&types[]=session.error",
    );
  });

  it("is failed with the session's own error when retries ran out", async () => {
    install((call) =>
      call.path === "/v1/sessions/sesn_1"
        ? answer({ status: "idle" })
        : answer({
            data: [
              { type: "session.status_idle", stop_reason: { type: "retries_exhausted" } },
              { type: "session.error", error: { message: "The model is overloaded." } },
            ],
          }),
    );
    expect(await client().agentHostStatus!(handle)).toEqual({
      activity: "failed",
      detail: "The model is overloaded.",
    });
  });

  it("is blocked at a spend limit", async () => {
    install((call) =>
      call.path === "/v1/sessions/sesn_1"
        ? answer({ status: "idle" })
        : answer({
            data: [{ type: "session.status_idle", stop_reason: { type: "budget_reached" } }],
          }),
    );
    expect((await client().agentHostStatus!(handle)).activity).toBe("blocked");
  });

  it("is ended when the session is terminated or no longer exists", async () => {
    install(() => answer({ status: "terminated" }));
    expect((await client().agentHostStatus!(handle)).activity).toBe("ended");
    vi.restoreAllMocks();
    install(() => answer({ type: "error", error: { message: "not found" } }, 404));
    expect((await client().agentHostStatus!(handle)).activity).toBe("ended");
  });
});

describe("agentHostSend", () => {
  it("queues a user message", async () => {
    install(() => answer({ data: [] }));
    await client().agentHostSend!({ id: "sesn_1", label: "x" }, "Checks failed.");
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/v1/sessions/sesn_1/events",
      body: {
        events: [{ type: "user.message", content: [{ type: "text", text: "Checks failed." }] }],
      },
    });
  });
});

describe("agentHostStop", () => {
  const handle = { id: "sesn_1", label: "x", data: { vaultId: "vlt_1" } };

  it("deletes the session and its vault", async () => {
    install(() => answer(undefined, 204));
    await client().agentHostStop!(handle);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "DELETE /v1/sessions/sesn_1",
      "DELETE /v1/vaults/vlt_1",
    ]);
  });

  it("succeeds when both are already gone", async () => {
    install(() => answer({ type: "error", error: { message: "not found" } }, 404));
    await expect(client().agentHostStop!(handle)).resolves.toBeUndefined();
  });

  it("interrupts a session that refuses to be deleted, and fails so the host tries again", async () => {
    install((call) =>
      call.method === "DELETE"
        ? answer({ type: "error", error: { message: "The session is running." } }, 409)
        : answer({ data: [] }),
    );
    await expect(client().agentHostStop!(handle)).rejects.toThrow("409");
    expect(calls[1]).toMatchObject({
      method: "POST",
      path: "/v1/sessions/sesn_1/events",
      body: { events: [{ type: "user.interrupt" }] },
    });
    expect(calls.some((c) => c.path === "/v1/vaults/vlt_1")).toBe(false);
  });
});

describe("agentHostList", () => {
  it("lists nothing before the first start", async () => {
    install(() => answer({ data: [] }));
    expect(await client().agentHostList!("infrawrench-agent", {})).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("walks the agent's sessions and returns the tagged ones with their vault", async () => {
    install((call) =>
      call.path.includes("page=p2")
        ? answer({
            data: [{ id: "sesn_b", metadata: { other: "x" } }],
            next_page: null,
          })
        : answer({
            data: [
              {
                id: "sesn_a",
                created_at: "2026-12-01T10:00:00Z",
                metadata: {
                  "infrawrench-agent": "org-1",
                  "infrawrench-agent-machine": "m-1",
                  "infrawrench-vault": "vlt_a",
                },
              },
            ],
            next_page: "p2",
          }),
    );
    const listed = await client().agentHostList!("infrawrench-agent", { agentId: "agent_1" });
    expect(calls[0]!.path).toBe("/v1/sessions?agent_id=agent_1&limit=100");
    expect(listed).toEqual([
      {
        handle: { id: "sesn_a", label: "Claude session sesn_a", data: { vaultId: "vlt_a" } },
        tags: { "infrawrench-agent": "org-1", "infrawrench-agent-machine": "m-1" },
        createdAt: "2026-12-01T10:00:00Z",
      },
    ]);
  });
});
