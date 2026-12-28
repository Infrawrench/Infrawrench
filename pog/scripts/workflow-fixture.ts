// Transport for the disposable Electron comparison renderer. The real React
// panel owns all editing, validation, prompts, debugging controls and layout.
// Never evaluate the source, launch a sandbox, or store a credential value.
import type {
  DebugSession,
  MetricValue,
  PromptSpec,
  WorkflowClient,
  WorkflowRunResult,
  WorkflowRunRow,
  WorkflowSecretSummary,
  WorkflowSummary,
} from "../../app/packages/ui/src/workflows/types";

export function workflowScene() {
  return sessionStorage.getItem("fixture-workflow");
}

export const workflowBudgets = [
  {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Development",
    currency: "GBP",
    amountCents: 120000,
  },
  {
    id: "00000000-0000-4000-8000-000000000002",
    name: "Production",
    currency: "USD",
    amountCents: 500000,
  },
];

export const workflowRepos = [
  { fullName: "example/site", installationId: 17, defaultBranch: "trunk" },
];

const log = (message: string, level = "info") => ({ at: 0, message, level });
const success = (message: string, output?: unknown): WorkflowRunResult => ({
  status: "success",
  durationMs: 1,
  logs: [log(message)],
  output,
});

export function workflowFixture(
  askUser?: (spec: PromptSpec) => Promise<MetricValue>,
): WorkflowClient {
  const cloud = !askUser;
  const checked = () => {
    if (workflowScene() !== (cloud ? "workflow-cloud" : "workflows"))
      throw Error("A workflow operation escaped the comparison scene");
  };
  const secrets: WorkflowSecretSummary[] = [];
  const rows: WorkflowSummary[] = [];
  const history = new Map<string, WorkflowRunRow[]>();
  const events: string[] = [];
  let secretLength = 0;
  let starter = "";
  if (cloud) {
    secrets.push({ id: "existing", name: "API_TOKEN", hasValue: true });
    rows.push({
      id: "cloud-one",
      name: "Cloud workflow",
      source: "infra.log(42)",
      enabled: true,
      trigger: { kind: "manual" },
      metricDefs: [],
      assignedSecretIds: ["existing"],
    });
    history.set("cloud-one", [
      {
        id: "push",
        triggerSource: "git",
        status: "failure",
        startedAt: "2026-01-02T00:00:00Z",
        durationMs: 3400,
        error: { message: "No deployment" },
        logs: [log("No changes found", "warn")],
        output: { changed: false },
      },
      {
        id: "older",
        triggerSource: "budget",
        status: "success",
        startedAt: "2026-01-01T00:00:00Z",
        durationMs: 125000,
        logs: [],
      },
    ]);
  }
  function find(id: string) {
    const row = rows.find((row) => row.id === id);
    if (!row) throw Error("Unknown fixture workflow");
    return row;
  }
  function record(id: string, triggerSource: string, result: WorkflowRunResult) {
    const runId = cloud ? "fixture" : crypto.randomUUID();
    const startedAt = cloud ? "2026-01-03T00:00:00Z" : new Date().toISOString();
    history.set(id, [
      { ...result, id: runId, triggerSource, startedAt },
      ...(history.get(id) ?? []),
    ]);
    events.push(triggerSource + "-" + result.status);
    return { runId, result };
  }
  async function outcome(row: WorkflowSummary, debug?: DebugSession): Promise<WorkflowRunResult> {
    const source = row.source.trim();
    if (cloud) {
      if (source !== "infra.log(42)") throw Error("Unexpected cloud fixture source");
      return { ...success("42"), durationMs: 41 };
    }
    if (source === starter) return success("hello from your workflow");
    if (source === starter + "\nawait infra.output({ trigger: infra.event.kind });")
      return success("hello from your workflow", { trigger: "manual" });
    if (source === "throw Error('fixture failure')")
      return { status: "failure", durationMs: 1, error: { message: "fixture failure" }, logs: [] };
    if (
      source ===
      "infra.log(infra.secrets.stripe.apiKey); await infra.output(infra.secrets.stripe.apiKey.length);"
    ) {
      if (!row.assignedSecretIds.includes("added") || !secretLength)
        throw Error("Missing fixture assignment");
      return success("[REDACTED]", secretLength);
    }
    if (
      source ===
      "const n=await infra.prompt({kind:'number',message:'How many replicas?'}); await infra.output(n+1);"
    ) {
      const value = await askUser!({ kind: "number", message: "How many replicas?" });
      if (typeof value !== "number") throw Error("Expected a numeric answer");
      return { status: "success", logs: [], output: value + 1, durationMs: 1 };
    }
    if (debug && source === "infra.log('working'); while (true) {}") {
      debug.onLog?.(log("working"));
      return new Promise((resolve) => {
        debug.stop = () => resolve({ status: "canceled", logs: [log("working")], durationMs: 700 });
      });
    }
    if (
      debug &&
      source === "const a = 3;\nconst b = 4;\n\ninfra.log(a);\nawait infra.output(a+b);"
    ) {
      if (!debug.breakpoints.has(4)) throw Error("No breakpoint at line 4");
      return new Promise((resolve) => {
        debug.step = () => {
          debug.onResumed?.();
          debug.onLog?.(log("3"));
          debug.onLine?.(5);
          debug.onPaused?.(5);
        };
        debug.resume = () => {
          debug.onResumed?.();
          resolve(success("3", 7));
        };
        debug.onLine?.(4);
        debug.onPaused?.(4);
      });
    }
    throw Error("No result defined for this fixture source");
  }
  Object.assign(window, {
    __workflowFixture: {
      cloud,
      events,
      scheduled() {
        checked();
        const row = rows[0];
        if (
          cloud ||
          !row ||
          row.trigger.kind !== "cron" ||
          row.trigger.expression !== "0 9 * * 1-5" ||
          row.trigger.timezone !== "Europe/London"
        )
          throw Error("Unexpected schedule");
        record(row.id, "cron", success("hello from your workflow", { trigger: "cron" }));
      },
      snapshot() {
        return rows.map(({ name, trigger, assignedSecretIds, metricDefs }) => ({
          name,
          trigger,
          assignedSecretIds,
          metricDefs,
        }));
      },
    },
  });
  return {
    list: async () => structuredClone(rows),
    getTypings: async () => "",
    listMetrics: async () => [],
    listRuns: async (id) => structuredClone(history.get(id) ?? []),
    listSecrets: async () => structuredClone(secrets),
    getAssignedSecrets: async (id) => {
      const { assignedSecretIds } = find(id);
      return structuredClone({
        assignedSecretIds,
        secrets: secrets.filter((s) => assignedSecretIds.includes(s.id)),
      });
    },
    create: async (body) => {
      checked();
      if (cloud || !body.source) throw Error("Expected a local starter");
      starter = body.source.trim();
      const row: WorkflowSummary = {
        id: crypto.randomUUID(),
        name: body.name || "Untitled workflow",
        source: body.source,
        enabled: true,
        trigger: { kind: "manual" },
        metricDefs: body.metrics ?? [],
        assignedSecretIds: [],
      };
      rows.unshift(row);
      return structuredClone(row);
    },
    update: async (id, body) => {
      checked();
      const row = find(id);
      if (body.source !== undefined) row.source = body.source;
      if (body.name !== undefined) row.name = body.name;
      if (body.trigger) row.trigger = structuredClone(body.trigger);
      if (body.metrics) row.metricDefs = structuredClone(body.metrics);
      if (body.enabled !== undefined) row.enabled = body.enabled;
      if (body.assignedSecretIds) row.assignedSecretIds = [...body.assignedSecretIds];
      events.push("saved");
      return structuredClone(row);
    },
    remove: async (id) => {
      checked();
      if (cloud || rows.length !== 2 || rows[0].id !== id || !history.get(id)?.length)
        throw Error("Expected the latest disposable workflow");
      rows.shift();
      history.delete(id);
      events.push("removed");
    },
    upsertSecret: async ({ id, name, value }) => {
      checked();
      if (cloud && name === "REFUSED") {
        events.push("refused");
        throw Error("Name taken");
      }
      const expected = id
        ? cloud
          ? "second-test-value"
          : "replacement-test-value"
        : "first-test-value";
      if (name !== "stripe.apiKey" || value !== expected || (id && id !== "added"))
        throw Error("Unexpected synthetic secret request");
      const secret = { id: "added", name, hasValue: true };
      if (!id) secrets.push(secret);
      secretLength = value.length;
      events.push(id ? "rotated" : "created");
      return secret;
    },
    deleteSecret: async (id) => {
      checked();
      if (id !== "added" || secrets.at(-1)?.id !== id) throw Error("Unexpected secret deletion");
      secrets.pop();
      secretLength = 0;
      for (const row of rows)
        row.assignedSecretIds = row.assignedSecretIds.filter((key) => key !== id);
      events.push("deleted");
    },
    run: async (id, debug) => {
      checked();
      return record(id, "manual", await outcome(find(id), debug));
    },
    ...(cloud ? { listPendingApprovals: async () => [] } : {}),
  };
}
