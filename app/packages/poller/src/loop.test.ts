import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// --- Claim mock: the loop's only source of work ---
const claimDueAccounts = vi.fn();
const claimDueWorkflows = vi.fn();
vi.mock("./claim", () => ({
  claimDueAccounts: (...a: unknown[]) => claimDueAccounts(...a),
  claimDueWorkflows: (...a: unknown[]) => claimDueWorkflows(...a),
  ACCOUNT_LEASE_MS: 5 * 60 * 1000,
  COST_LEASE_MS: 30 * 60 * 1000,
}));

// The capability lookups the account passes make. Unit tests must not load
// the real registry: it is a dynamic import of every plugin, slow enough that
// a fake-timer tick finishes before the passes after it run.
vi.mock("@infrawrench/server-core/plugin-loader", () => ({
  loadPlugins: async () => [],
  getPlugin: async () => undefined,
}));

// --- DB mock: only the workflow-reschedule update path remains in the loop ---
const updateWhere = vi.fn();
const updateSet = vi.fn((_values: unknown) => ({ where: updateWhere }));
const update = vi.fn((_table: unknown) => ({ set: updateSet }));
vi.mock("@infrawrench/server-core/db/client", () => ({
  db: { update: (t: unknown) => update(t) },
}));

// The loop itself only touches `workflows`, but running a workflow can page,
// and paging reaches Slack and Microsoft Teams, so the schema mock has to
// cover what that import chain reads, not just what the loop reads.
vi.mock("@infrawrench/server-core/db/schema", () => ({
  workflows: { id: "id" },
  slackChannels: { id: "id" },
  slackInstallations: { id: "id" },
  msteamsWebhooks: { id: "id" },
  // The digest's claim columns are read at module scope (`DUE_COLUMNS` in
  // `digest/weekly.ts`), so they have to exist on the mock even though this
  // suite only asserts that the digest pass is called.
  orgDigestSettings: {
    organizationId: "organizationId",
    timezone: "timezone",
    sendDay: "sendDay",
    sendHour: "sendHour",
    narrativeEnabled: "narrativeEnabled",
    attemptCount: "attemptCount",
    lastSentWeekStart: "lastSentWeekStart",
  },
  // The expiry/quota/posture radars build their dailyWindowStore at module
  // scope (`table:` in each store config), so their settings tables (and the
  // engine's own `accounts` import) have to exist on the mock too.
  orgExpirySettings: { organizationId: "organizationId" },
  orgQuotaSettings: { organizationId: "organizationId" },
  orgPostureSettings: { organizationId: "organizationId" },
  orgVulnerabilitySettings: { organizationId: "organizationId" },
  orgExtendedSupportSettings: { organizationId: "organizationId" },
  accounts: { id: "id", organizationId: "organizationId" },
}));

// Partial: the analytics schema is built with `sql` at module load, so a
// wholesale mock of drizzle-orm takes the whole import graph down with it.
vi.mock("drizzle-orm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("drizzle-orm")>()),
  eq: (a: unknown, b: unknown) => ({ eq: [a, b] }),
}));

const pollAccount = vi.fn();
vi.mock("./poll-account", () => ({
  pollAccount: (...a: unknown[]) => pollAccount(...a),
}));

const runOrgWorkflow = vi.fn();
vi.mock("@infrawrench/server-core/workflows/runner", () => ({
  runOrgWorkflow: (...a: unknown[]) => runOrgWorkflow(...a),
}));

const pruneResourceChanges = vi.fn();
vi.mock("@infrawrench/server-core/resource-changes", () => ({
  pruneResourceChanges: (...a: unknown[]) => pruneResourceChanges(...a),
  CHANGE_RETENTION_INTERVAL_MS: 60 * 60 * 1000,
}));

// Same isolation as resource-changes: the real retention pass pulls the SSH
// recording store (and a drizzle `sql` template) that this suite does not set up.
const pruneSessionRecordings = vi.fn();
const settleAbandonedRecordings = vi.fn();
vi.mock("@infrawrench/server-core/ssh-recording/retention", () => ({
  pruneSessionRecordings: (...a: unknown[]) => pruneSessionRecordings(...a),
  settleAbandonedRecordings: (...a: unknown[]) => settleAbandonedRecordings(...a),
}));

// The trial reaper's destroy path lists the analytics tables at module scope,
// which the schema mock above does not carry; this suite never reaps a trial.
vi.mock("@infrawrench/server-core/trials/pass", () => ({
  runTrialExpiryPass: () => Promise.resolve({ due: 0, destroyed: 0, failed: 0 }),
}));

// Hosting's passes reach plugins, Cloudflare, the router and the fleet; the
// engine's own suite drives them (`server-core/src/hosting/__tests__`).
vi.mock("@infrawrench/server-core/hosting/passes", () => ({
  HOSTING_DEPLOY_LOOP_MS: 2_000,
  HOSTING_CRON_LOOP_MS: 15_000,
  HOSTING_UPKEEP_INTERVAL_MS: 60_000,
  HOSTING_BILLING_INTERVAL_MS: 3_600_000,
  HOSTING_REAPER_INTERVAL_MS: 21_600_000,
  runHostingDeployPass: () => Promise.resolve(),
  runHostingCronPass: () => Promise.resolve(),
  runHostingRouterPass: () => Promise.resolve(),
  runHostingUpkeepPass: () => Promise.resolve(),
  runHostingBillingPass: () => Promise.resolve(),
  runHostingReaperPass: () => Promise.resolve(),
}));

// The forge's commit emails read their columns at module scope, which the
// schema mock above does not carry; the pass is driven against a real
// database by the forge's own suite (`git/packages/worker`, `commit-emails`).
vi.mock("@infrawrench/server-core/git/commit-emails", () => ({
  runGitCommitEmailPass: () => Promise.resolve(0),
}));

// The analytics prune issues DELETEs this suite has no database for.
const pruneAnalytics = vi.fn();
vi.mock("@infrawrench/server-core/analytics/retention", () => ({
  pruneAnalytics: (...a: unknown[]) => pruneAnalytics(...a),
  ANALYTICS_RETENTION_INTERVAL_MS: 60 * 60 * 1000,
}));

const pruneCreditSnapshots = vi.fn();
vi.mock("@infrawrench/server-core/credits/feed", () => ({
  pruneCreditSnapshots: (...a: unknown[]) => pruneCreditSnapshots(...a),
}));

// Mocked so a tick never reaches out to the ECB: the pass has its own suite.
const runFxRateFeedPass = vi.fn(async () => ({ claimed: false }));
vi.mock("@infrawrench/server-core/cost/fx-feed-pass", () => ({
  runFxRateFeedPass: () => runFxRateFeedPass(),
}));

// The KEV pass fetches CISA's feed over the network; never from a unit test.
vi.mock("@infrawrench/server-core/vulnerabilities/kev", () => ({
  KEV_REFRESH_INTERVAL_MS: 12 * 60 * 60 * 1000,
  runKevFeedPass: () => Promise.resolve(),
}));

// Mocked like the workflow runner: the real pass pulls in the analytics
// reader chain, which this suite has no business importing.
const runMetricAlertPass = vi.fn();
vi.mock("@infrawrench/server-core/metric-alerts/pass", () => ({
  runMetricAlertPass: (...a: unknown[]) => runMetricAlertPass(...a),
}));

// The SLO pass reads the metric rollups too; mocked for the metric-alert reason.
const runSloPass = vi.fn();
vi.mock("@infrawrench/server-core/slos/pass", () => ({
  runSloPass: (...a: unknown[]) => runSloPass(...a),
}));

// The scorecard pass runs org-wide posture, orphan and backup scans.
const runScorecardPass = vi.fn();
vi.mock("@infrawrench/server-core/scorecards/pass", () => ({
  runScorecardPass: (...a: unknown[]) => runScorecardPass(...a),
}));

// Mocked for the same reason as the metric-alert pass: the real module pulls
// in the whole instantiate chain (plugin loading, org account clients), which
// this suite has no business importing.
const runEnvironmentRepairPass = vi.fn();
const runEnvironmentReconcilePass = vi.fn();
vi.mock("@infrawrench/server-core/environments/pass", () => ({
  runEnvironmentRepairPass: (...a: unknown[]) => runEnvironmentRepairPass(...a),
  runEnvironmentReconcilePass: (...a: unknown[]) => runEnvironmentReconcilePass(...a),
}));

// The importer pass reads customers' systems through plugin clients; the loop
// suite only cares that a failing tick cannot take the loop down.
vi.mock("@infrawrench/server-core/cost/metric-import-pass", () => ({
  runBusinessMetricImportPass: vi.fn().mockResolvedValue(0),
}));

import { PollerLoop } from "./loop";

function row(id: string) {
  return {
    id,
    organizationId: "org",
    pluginId: "aws",
    displayName: id,
    pollFailureCount: 0,
  };
}

function workflowRow(id: string, trigger: unknown) {
  return { id, organizationId: "org", trigger };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  claimDueAccounts.mockResolvedValue([]);
  claimDueWorkflows.mockResolvedValue([]);
  pollAccount.mockResolvedValue(undefined);
  runOrgWorkflow.mockResolvedValue(undefined);
  updateWhere.mockResolvedValue(undefined);
  pruneResourceChanges.mockResolvedValue({
    cutoff: new Date(0),
    organizationsScanned: 0,
    deleted: 0,
    failed: 0,
    truncated: false,
  });
  pruneSessionRecordings.mockResolvedValue({
    organizationsScanned: 0,
    deleted: 0,
    failed: 0,
    truncated: false,
  });
  settleAbandonedRecordings.mockResolvedValue(0);
  pruneCreditSnapshots.mockResolvedValue(0);
  runMetricAlertPass.mockResolvedValue({ claimed: 0 });
  runSloPass.mockResolvedValue({ claimed: 0 });
  runScorecardPass.mockResolvedValue({ claimed: 0 });
  runEnvironmentRepairPass.mockResolvedValue({ claimed: 0, repaired: 0, failed: 0 });
  runEnvironmentReconcilePass.mockResolvedValue({ organizations: 0 });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PollerLoop", () => {
  // Regression: every ephemeral-environment recovery layer used to hang off
  // `GET /instances`, so a member left holding a live resource with no lease
  // was only repaired while somebody had the page open, and the environment
  // whose creation failed badly is the one nobody opens again, and the one
  // still billing. The poller must reach it with no read involved.
  it("repairs stranded environment members on a tick, with no instance-list read", async () => {
    runEnvironmentRepairPass.mockResolvedValue({ claimed: 1, repaired: 1, failed: 0 });
    const loop = new PollerLoop();
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(runEnvironmentRepairPass).toHaveBeenCalledTimes(1);
    expect(runEnvironmentRepairPass).toHaveBeenCalledWith({ limit: 4 });
    expect(runEnvironmentReconcilePass).toHaveBeenCalledWith({ limit: 10 });
    await loop.stop();
  });

  it("keeps ticking environments after a repair pass throws", async () => {
    runEnvironmentRepairPass.mockRejectedValueOnce(new Error("database down"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const loop = new PollerLoop({ tickMs: 1000 });
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    // A throwing repair must not take the reconcile half down with it, nor
    // the next tick: this is the pass that stops resources billing forever.
    expect(runEnvironmentReconcilePass).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(runEnvironmentRepairPass).toHaveBeenCalledTimes(2);
    errSpy.mockRestore();
    await loop.stop();
  });

  it("does nothing on a tick when no rows are due", async () => {
    const loop = new PollerLoop();
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(pollAccount).not.toHaveBeenCalled();
    expect(runOrgWorkflow).not.toHaveBeenCalled();
    await loop.stop();
  });

  it("polls each claimed account on the first immediate tick", async () => {
    claimDueAccounts.mockResolvedValue([row("a"), row("b")]);
    const loop = new PollerLoop({ concurrency: 8 });
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(pollAccount).toHaveBeenCalledTimes(2);
    await loop.stop();
  });

  it("passes the shared bucket registry to pollAccount", async () => {
    claimDueAccounts.mockResolvedValue([row("a")]);
    const loop = new PollerLoop();
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(pollAccount).toHaveBeenCalledWith(
      expect.objectContaining({ id: "a" }),
      expect.anything(),
    );
    // same registry reused across ticks
    const firstReg = pollAccount.mock.calls[0]![1];
    await vi.advanceTimersByTimeAsync(15_000);
    const secondReg = pollAccount.mock.calls[pollAccount.mock.calls.length - 1]![1];
    expect(secondReg).toBe(firstReg);
    await loop.stop();
  });

  it("claims with the configured concurrency", async () => {
    const loop = new PollerLoop({ concurrency: 3 });
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(claimDueAccounts).toHaveBeenCalledWith(3, "all");
    await loop.stop();
  });

  it("schedules subsequent ticks on the configured interval", async () => {
    claimDueAccounts.mockResolvedValue([row("a")]);
    const loop = new PollerLoop({ tickMs: 5_000 });
    loop.start();
    await vi.advanceTimersByTimeAsync(0); // first immediate tick
    expect(pollAccount).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5_000); // second tick
    expect(pollAccount).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5_000); // third tick
    expect(pollAccount).toHaveBeenCalledTimes(3);
    await loop.stop();
  });

  it("swallows a failing pollAccount so other accounts still run", async () => {
    claimDueAccounts.mockResolvedValue([row("a"), row("b")]);
    pollAccount.mockRejectedValueOnce(new Error("nope"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const loop = new PollerLoop();
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(pollAccount).toHaveBeenCalledTimes(2);
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
    await loop.stop();
  });

  it("logs and recovers when the account claim throws during a tick", async () => {
    claimDueAccounts.mockRejectedValueOnce(new Error("db down"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const loop = new PollerLoop();
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(errSpy).toHaveBeenCalledWith("[poller] tick failed:", expect.any(Error));
    // next tick still works
    claimDueAccounts.mockResolvedValue([row("a")]);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(pollAccount).toHaveBeenCalledTimes(1);
    errSpy.mockRestore();
    await loop.stop();
  });

  it("start() is idempotent (does not double-schedule)", async () => {
    claimDueAccounts.mockResolvedValue([row("a")]);
    const loop = new PollerLoop();
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(15_000);
    const callsAfterTwoTicks = pollAccount.mock.calls.length;
    loop.start(); // timer already set -> no-op
    await vi.advanceTimersByTimeAsync(15_000);
    // only one additional tick worth of polls
    expect(pollAccount.mock.calls.length).toBe(callsAfterTwoTicks + 1);
    await loop.stop();
  });

  it("stop() clears the timer and prevents further ticks", async () => {
    claimDueAccounts.mockResolvedValue([row("a")]);
    const loop = new PollerLoop();
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(pollAccount).toHaveBeenCalledTimes(1);
    await loop.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pollAccount).toHaveBeenCalledTimes(1);
  });

  it("stop() waits for an in-flight tick to drain", async () => {
    let resolvePoll: () => void = () => {};
    claimDueAccounts.mockResolvedValue([row("a")]);
    pollAccount.mockImplementation(
      () =>
        new Promise<void>((r) => {
          resolvePoll = r;
        }),
    );
    const loop = new PollerLoop();
    loop.start();
    await vi.advanceTimersByTimeAsync(0); // tick begins, pollAccount pending
    const stopPromise = loop.stop();
    // drain loop polls every 100ms; resolve the in-flight poll then let it settle
    resolvePoll();
    await vi.advanceTimersByTimeAsync(200);
    await stopPromise;
    expect(pollAccount).toHaveBeenCalledTimes(1);
  });

  it("skips overlapping ticks when one is still running", async () => {
    let resolvePoll: () => void = () => {};
    claimDueAccounts.mockResolvedValue([row("a")]);
    pollAccount.mockImplementationOnce(
      () =>
        new Promise<void>((r) => {
          resolvePoll = r;
        }),
    );
    const loop = new PollerLoop({ tickMs: 1_000 });
    loop.start();
    await vi.advanceTimersByTimeAsync(0); // first tick running, blocked on pollAccount
    // even though we advance, the running guard prevents a second concurrent tick
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pollAccount).toHaveBeenCalledTimes(1);
    resolvePoll();
    await vi.advanceTimersByTimeAsync(0); // let the in-flight tick settle
    const stopPromise = loop.stop();
    await vi.advanceTimersByTimeAsync(200); // drain loop
    await stopPromise;
  });
});

describe("PollerLoop change-timeline retention", () => {
  it("prunes on the first tick", async () => {
    const loop = new PollerLoop();
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(pruneResourceChanges).toHaveBeenCalledTimes(1);
    expect(pruneSessionRecordings).toHaveBeenCalledTimes(1);
    expect(settleAbandonedRecordings).toHaveBeenCalledTimes(1);
    expect(pruneCreditSnapshots).toHaveBeenCalledTimes(1);
    await loop.stop();
  });

  it("does not prune again on every tick", async () => {
    const loop = new PollerLoop({ tickMs: 1_000 });
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(10_000); // ten more ticks
    expect(pruneResourceChanges).toHaveBeenCalledTimes(1);
    expect(pruneSessionRecordings).toHaveBeenCalledTimes(1);
    expect(settleAbandonedRecordings).toHaveBeenCalledTimes(1);
    await loop.stop();
  });

  it("prunes again once the hourly interval has elapsed", async () => {
    // The interval is measured on the clock, not in ticks, so a 10-minute
    // tick reaches the hour in six ticks. Every tick runs every pass, so a
    // one-minute tick made this sixty ticks of work, enough to time out on a
    // loaded CI runner.
    const loop = new PollerLoop({ tickMs: 10 * 60 * 1000 });
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(pruneResourceChanges).toHaveBeenCalledTimes(1);
    expect(pruneSessionRecordings).toHaveBeenCalledTimes(1);
    // Five more ticks, the last at 50 minutes: still within the hour.
    await vi.advanceTimersByTimeAsync(50 * 60 * 1000);
    expect(pruneResourceChanges).toHaveBeenCalledTimes(1);
    expect(pruneSessionRecordings).toHaveBeenCalledTimes(1);
    expect(settleAbandonedRecordings).toHaveBeenCalledTimes(1);
    // The tick at 60 minutes is the first a full hour after the last prune.
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(pruneResourceChanges).toHaveBeenCalledTimes(2);
    expect(pruneSessionRecordings).toHaveBeenCalledTimes(2);
    expect(settleAbandonedRecordings).toHaveBeenCalledTimes(2);
    await loop.stop();
  });

  it("swallows a failing prune so account polling still runs", async () => {
    claimDueAccounts.mockResolvedValue([row("a")]);
    pruneResourceChanges.mockRejectedValueOnce(new Error("db down"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const loop = new PollerLoop();
    loop.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(pollAccount).toHaveBeenCalledTimes(1);
    expect(errSpy).toHaveBeenCalledWith("[poller] retention tick failed:", expect.any(Error));
    errSpy.mockRestore();
    await loop.stop();
  });

  it("does not retry a failed prune before the next interval", async () => {
    pruneResourceChanges.mockRejectedValueOnce(new Error("db down"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const loop = new PollerLoop({ tickMs: 1_000 });
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(pruneResourceChanges).toHaveBeenCalledTimes(1);
    errSpy.mockRestore();
    await loop.stop();
  });
});

describe("PollerLoop SLOs", () => {
  it("runs the SLO pass on every tick with a bounded batch", async () => {
    const loop = new PollerLoop({ tickMs: 1_000 });
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(runSloPass).toHaveBeenCalledWith({ limit: 10 });
    await loop.stop();
  });

  it("swallows a failing SLO pass so account polling still runs", async () => {
    claimDueAccounts.mockResolvedValue([row("a")]);
    runSloPass.mockRejectedValueOnce(new Error("database down"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const loop = new PollerLoop();
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(pollAccount).toHaveBeenCalledTimes(1);
    expect(errSpy).toHaveBeenCalledWith("[slos] tick failed:", expect.any(Error));
    errSpy.mockRestore();
    await loop.stop();
  });
});

describe("PollerLoop scorecards", () => {
  it("runs the scorecard pass on every tick with a bounded batch", async () => {
    const loop = new PollerLoop({ tickMs: 1_000 });
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(runScorecardPass).toHaveBeenCalledWith({ limit: 5 });
    await loop.stop();
  });

  it("swallows a failing scorecard pass so account polling still runs", async () => {
    claimDueAccounts.mockResolvedValue([row("a")]);
    runScorecardPass.mockRejectedValueOnce(new Error("posture scan failed"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const loop = new PollerLoop();
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(pollAccount).toHaveBeenCalledTimes(1);
    expect(errSpy).toHaveBeenCalledWith("[scorecards] tick failed:", expect.any(Error));
    errSpy.mockRestore();
    await loop.stop();
  });
});

describe("PollerLoop metric alerts", () => {
  it("runs the metric alert pass on every tick with a bounded batch", async () => {
    const loop = new PollerLoop({ tickMs: 1_000 });
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(runMetricAlertPass).toHaveBeenCalledTimes(1);
    expect(runMetricAlertPass).toHaveBeenCalledWith({ limit: 8 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runMetricAlertPass).toHaveBeenCalledTimes(2);
    await loop.stop();
  });

  it("swallows a failing metric alert pass so account polling still runs", async () => {
    claimDueAccounts.mockResolvedValue([row("a")]);
    runMetricAlertPass.mockRejectedValueOnce(new Error("database down"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const loop = new PollerLoop();
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(pollAccount).toHaveBeenCalledTimes(1);
    expect(errSpy).toHaveBeenCalledWith("[poller] metric alert tick failed:", expect.any(Error));
    errSpy.mockRestore();
    await loop.stop();
  });
});

describe("PollerLoop workflows", () => {
  it("runs a claimed cron workflow and reschedules it to its true next fire", async () => {
    claimDueWorkflows.mockResolvedValue([
      workflowRow("w1", { kind: "cron", expression: "*/5 * * * *" }),
    ]);
    const loop = new PollerLoop();
    loop.start();
    await vi.advanceTimersByTimeAsync(0);

    // The 10-minute claim lease gets replaced with the real cron next-fire.
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({ nextRunAt: expect.any(Date) }),
    );
    expect(runOrgWorkflow).toHaveBeenCalledWith({
      organizationId: "org",
      workflowId: "w1",
      triggerSource: "cron",
    });
    await loop.stop();
  });

  it("de-schedules a workflow whose trigger is no longer parseable cron", async () => {
    claimDueWorkflows.mockResolvedValue([
      workflowRow("w1", { kind: "cron", expression: "not a cron" }),
    ]);
    const loop = new PollerLoop();
    loop.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ nextRunAt: null }));
    // It still runs this one time: de-scheduling only stops future fires.
    expect(runOrgWorkflow).toHaveBeenCalledTimes(1);
    await loop.stop();
  });

  it("swallows a failing workflow run so other workflows and accounts continue", async () => {
    claimDueAccounts.mockResolvedValue([row("a")]);
    claimDueWorkflows.mockResolvedValue([
      workflowRow("w1", { kind: "cron", expression: "*/5 * * * *" }),
      workflowRow("w2", { kind: "cron", expression: "*/5 * * * *" }),
    ]);
    runOrgWorkflow.mockRejectedValueOnce(new Error("boom"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const loop = new PollerLoop();
    loop.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(runOrgWorkflow).toHaveBeenCalledTimes(2);
    expect(pollAccount).toHaveBeenCalledTimes(1);
    expect(errSpy).toHaveBeenCalledWith("[poller] workflow w1 run failed:", expect.any(Error));
    errSpy.mockRestore();
    await loop.stop();
  });

  it("still runs the workflow when the reschedule write fails (lease bounds the retry)", async () => {
    claimDueWorkflows.mockResolvedValue([
      workflowRow("w1", { kind: "cron", expression: "*/5 * * * *" }),
    ]);
    updateWhere.mockRejectedValueOnce(new Error("db down"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const loop = new PollerLoop();
    loop.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(runOrgWorkflow).toHaveBeenCalledTimes(1);
    expect(errSpy).toHaveBeenCalledWith(
      "[poller] workflow w1 reschedule failed:",
      expect.any(Error),
    );
    errSpy.mockRestore();
    await loop.stop();
  });

  it("logs and recovers when the workflow claim throws", async () => {
    claimDueAccounts.mockResolvedValue([row("a")]);
    claimDueWorkflows.mockRejectedValueOnce(new Error("db down"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const loop = new PollerLoop();
    loop.start();
    await vi.advanceTimersByTimeAsync(0);

    // Account polling in the same tick is unaffected.
    expect(pollAccount).toHaveBeenCalledTimes(1);
    expect(errSpy).toHaveBeenCalledWith("[poller] workflow tick failed:", expect.any(Error));
    errSpy.mockRestore();
    await loop.stop();
  });
});
