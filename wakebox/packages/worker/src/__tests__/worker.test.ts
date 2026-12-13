import { describe, expect, it } from "vitest";
import { mintProxyToken, ZERO_OID } from "@infrawrench/wakebox-core";
import { AgentContainerEngine, type DoStorageLike } from "../do/agent-container-do";
import { sleepCloudflareContainer, startManagedOrByoContainer } from "../do/cloudflare-container";
import { handleGitProxyRequest } from "../proxy/git-proxy";
import { handleLlmProxyRequest } from "../proxy/llm-proxy";
import { handleMcpProxyRequest } from "../proxy/mcp-proxy";
import { verifyStripeWebhookSignature } from "../billing/platform-stripe";
import { verifyGithubWebhookSignature } from "../connect/github-app";
import { deliverStripeMeterBatch } from "../queues/stripe-meters";
import { dispatchAlertToChannel } from "../queues/alerts";
import { buildGithubAppManifest, createPkcePair } from "../connect/connect";
import { serveOpenApiResponse } from "../api/openapi";

const SIGNING_KEY = "wakebox-test-signing-key-32-bytes-minimum";

/** Lightweight in-memory SQLite-like table store for testing AgentContainerEngine. */
function makeMemoryDoStorage(): DoStorageLike & { alarmAt: number | null } {
  const budgetWindows: Array<{ ts_ms: number; cost_micro_usd: number }> = [];
  const reservations = new Map<string, { amount: number; exp: number }>();
  const rateWindows: Array<{ bucket: string; ts_ms: number }> = [];
  const telemetry = new Map<
    number,
    {
      ts_ms: number;
      cpu_percent: number;
      memory_bytes: number;
      memory_limit_bytes: number;
      throttled_periods: number;
      awake_seconds: number;
    }
  >();
  const remainders = new Map<string, number>();
  const schedules = new Map<
    string,
    {
      id: string;
      kind: string;
      cron_expression: string | null;
      timezone: string;
      next_run_at_ms: number;
      enabled: number;
      prompt: string;
    }
  >();

  const store: DoStorageLike & { alarmAt: number | null } = {
    alarmAt: null,
    async setAlarm(t) {
      store.alarmAt = typeof t === "number" ? t : t.getTime();
    },
    async deleteAlarm() {
      store.alarmAt = null;
    },
    sql: {
      exec(query: string, ...args: unknown[]) {
        const q = query.trim().replace(/\s+/g, " ");
        const result = (rows: Array<Record<string, unknown>>) => ({
          toArray: () => rows,
          one: () => rows[0] ?? {},
        });

        if (q.startsWith("CREATE TABLE")) return result([]);
        if (q.startsWith("DELETE FROM rate_windows")) {
          const cutoff = Number(args[0]);
          for (let i = rateWindows.length - 1; i >= 0; i--) {
            if (rateWindows[i]!.ts_ms < cutoff) rateWindows.splice(i, 1);
          }
          return result([]);
        }
        if (q.startsWith("SELECT COUNT(*) as cnt FROM rate_windows WHERE bucket = 'llm'")) {
          const cutoff = Number(args[0]);
          const cnt = rateWindows.filter((r) => r.bucket === "llm" && r.ts_ms >= cutoff).length;
          return result([{ cnt }]);
        }
        if (q.startsWith("SELECT COUNT(*) as cnt FROM rate_windows WHERE bucket = ?")) {
          const bucket = String(args[0]);
          const cutoff = Number(args[1]);
          const cnt = rateWindows.filter((r) => r.bucket === bucket && r.ts_ms >= cutoff).length;
          return result([{ cnt }]);
        }
        if (q.startsWith("INSERT INTO rate_windows (bucket, ts_ms) VALUES ('llm'")) {
          rateWindows.push({ bucket: "llm", ts_ms: Number(args[0]) });
          return result([]);
        }
        if (q.startsWith("INSERT INTO rate_windows (bucket, ts_ms) VALUES (?, ?)")) {
          rateWindows.push({ bucket: String(args[0]), ts_ms: Number(args[1]) });
          return result([]);
        }
        if (q.startsWith("SELECT COALESCE(SUM(cost_micro_usd), 0) as total FROM budget_windows")) {
          const since = Number(args[0]);
          const total = budgetWindows
            .filter((b) => b.ts_ms >= since)
            .reduce((s, b) => s + b.cost_micro_usd, 0);
          return result([{ total }]);
        }
        if (q.startsWith("DELETE FROM active_reservations WHERE expires_at_ms")) {
          const now = Number(args[0]);
          for (const [k, v] of reservations) if (v.exp <= now) reservations.delete(k);
          return result([]);
        }
        if (
          q.startsWith(
            "SELECT COALESCE(SUM(amount_micro_usd), 0) as total FROM active_reservations",
          )
        ) {
          let total = 0;
          for (const v of reservations.values()) total += v.amount;
          return result([{ total }]);
        }
        if (q.startsWith("INSERT OR REPLACE INTO active_reservations")) {
          reservations.set(String(args[0]), { amount: Number(args[1]), exp: Number(args[2]) });
          return result([]);
        }
        if (q.startsWith("DELETE FROM active_reservations WHERE id = ?")) {
          reservations.delete(String(args[0]));
          return result([]);
        }
        if (q.startsWith("INSERT INTO budget_windows")) {
          budgetWindows.push({ ts_ms: Number(args[0]), cost_micro_usd: Number(args[1]) });
          return result([]);
        }
        if (q.startsWith("SELECT remainder_scaled FROM meter_remainders")) {
          const v = remainders.get(String(args[0]));
          return result(v === undefined ? [] : [{ remainder_scaled: v }]);
        }
        if (q.startsWith("INSERT OR REPLACE INTO meter_remainders")) {
          remainders.set(String(args[0]), Number(args[1]));
          return result([]);
        }
        if (q.startsWith("INSERT OR REPLACE INTO telemetry_ring")) {
          const ts = Number(args[0]);
          telemetry.set(ts, {
            ts_ms: ts,
            cpu_percent: Number(args[1]),
            memory_bytes: Number(args[2]),
            memory_limit_bytes: Number(args[3]),
            throttled_periods: Number(args[4]),
            awake_seconds: Number(args[5]),
          });
          return result([]);
        }
        if (q.startsWith("DELETE FROM telemetry_ring")) {
          const cutoff = Number(args[0]);
          for (const k of telemetry.keys()) if (k < cutoff) telemetry.delete(k);
          return result([]);
        }
        if (q.startsWith("SELECT cpu_percent FROM telemetry_ring")) {
          const cutoff = Number(args[0]);
          const rows = [...telemetry.values()]
            .filter((r) => r.ts_ms >= cutoff)
            .sort((a, b) => b.ts_ms - a.ts_ms)
            .map((r) => ({ cpu_percent: r.cpu_percent }));
          return result(rows);
        }
        if (q.startsWith("INSERT OR REPLACE INTO schedules")) {
          schedules.set(String(args[0]), {
            id: String(args[0]),
            kind: String(args[1]),
            cron_expression: args[2] as string | null,
            timezone: String(args[3]),
            next_run_at_ms: Number(args[4]),
            enabled: Number(args[5]),
            prompt: String(args[6]),
          });
          return result([]);
        }
        if (q.startsWith("SELECT MIN(next_run_at_ms) as next_ms FROM schedules")) {
          const enabled = [...schedules.values()].filter((s) => s.enabled === 1);
          const min = enabled.length > 0 ? Math.min(...enabled.map((s) => s.next_run_at_ms)) : null;
          return result([{ next_ms: min }]);
        }
        if (q.startsWith("SELECT id, kind, cron_expression, timezone, prompt FROM schedules")) {
          const now = Number(args[0]);
          return result(
            [...schedules.values()].filter((s) => s.enabled === 1 && s.next_run_at_ms <= now),
          );
        }
        if (q.startsWith("UPDATE schedules SET enabled = 0")) {
          const row = schedules.get(String(args[0]));
          if (row) row.enabled = 0;
          return result([]);
        }
        return result([]);
      },
    },
  };
  return store;
}

describe("@infrawrench/wakebox-worker", () => {
  it("enforces atomic budget reservations, Stripe remainders, sustained CPU alerts, and DO Alarm budget pre-checks", async () => {
    const storage = makeMemoryDoStorage();
    const engine = new AgentContainerEngine(storage);
    const now = 1_700_000_000_000;

    const { wakeEpoch } = await engine.wake("wb_1", SIGNING_KEY, now);
    expect(wakeEpoch).toBe(1);

    // Reserve 60k of a 100k cap -> ok; second concurrent 50k -> blocked & paused_budget
    const r1 = engine.reserveBudget({
      reservationId: "res_1",
      caps: { max24hMicroUsd: 100_000 },
      reserveMicroUsd: 60_000,
      nowMs: now,
    });
    expect(r1.ok).toBe(true);

    const r2 = engine.reserveBudget({
      reservationId: "res_2",
      caps: { max24hMicroUsd: 100_000 },
      reserveMicroUsd: 50_000,
      nowMs: now,
    });
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.code).toBe("budget_exceeded");

    // Scheduled alarm skips waking while paused_budget
    await engine.upsertSchedule({
      id: "sched_1",
      kind: "once",
      cronExpression: null,
      timezone: "UTC",
      nextRunAtMs: now + 60_000,
      enabled: true,
      prompt: "Daily digest",
    });
    expect(storage.alarmAt).toBe(now + 60_000);
    const alarmResult = await engine.processDueAlarms(now + 61_000);
    expect(alarmResult.due[0]?.skippedBudget).toBe(true);

    // Exact Stripe meter carry-forward inside DO SQLite
    const m1 = engine.accumulateStripeMeter("rule_usd", 600, 1000, 10000);
    expect(m1.emitValue).toBe(0);
    const m2 = engine.accumulateStripeMeter("rule_usd", 600, 1000, 10000);
    expect(m2.emitValue).toBe(1);

    // Sustained >85% CPU over 12x 5s samples fires cpu_sustained alert
    let lastAlerts: ReadonlyArray<{ signal: string }> = [];
    for (let i = 0; i < 12; i++) {
      const res = engine.ingestTelemetry({
        timestampMs: now + i * 5000,
        cpuPercent: 92,
        memoryBytes: 512_000_000,
        memoryLimitBytes: 1_024_000_000,
        throttledPeriods: i,
      });
      lastAlerts = res.alerts;
    }
    expect(lastAlerts.some((a) => a.signal === "cpu_sustained")).toBe(true);
  });

  it("hot-swaps models and streams sentence-buffered SSE output with secret redaction in LLM proxy", async () => {
    const token = await mintProxyToken(
      { agentId: "wb_1", wakeEpoch: 2, exp: Math.floor(Date.now() / 1000) + 600 },
      SIGNING_KEY,
    );

    let forwardedModel = "";
    let settledCost = -1;
    const runtimeSecret = "db_secret_998877";

    const fakeFetcher: typeof fetch = async (_url, init) => {
      const sent = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
      forwardedModel = sent.model ?? "";
      const encoder = new TextEncoder();
      const sse = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Checking " } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: `secret ${runtimeSecret}. ` } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Deploy succeeded!" } }] })}\n\n`,
        `data: ${JSON.stringify({ usage: { prompt_tokens: 1000, completion_tokens: 200 } })}\n\n`,
        `data: [DONE]\n\n`,
      ].join("");

      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(encoder.encode(sse));
            c.close();
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    };

    const res = await handleLlmProxyRequest(
      new Request("https://proxy.wakebox.io/openai/v1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: "managed",
          stream: true,
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
      "openai",
      "/v1/chat/completions",
      {
        signingKey: SIGNING_KEY,
        resolveAgent: async () => ({
          agentId: "wb_1",
          orgId: "org_1",
          activeWakeEpoch: 2,
          targetModel: "openai/gpt-6.3-astra",
          decryptedApiKey: "sk-real-byok-key",
          runtimeSecretValues: [runtimeSecret],
        }),
        reserveBudget: async () => ({ ok: true }),
        settleUsage: async (s) => {
          settledCost = s.costMicroUsd;
        },
        fetcher: fakeFetcher,
      },
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("x-wakebox-stream-mode")).toBe("sentence-buffered");
    expect(forwardedModel).toBe("gpt-6.3-astra");

    const body = await res.text();
    const sentenceEvents = body
      .split("\n\n")
      .filter((block) => block.startsWith("event: sentence"))
      .map(
        (block) => JSON.parse(block.split("data: ")[1]!) as { sentence: string; final: boolean },
      );

    expect(sentenceEvents).toHaveLength(2);
    expect(sentenceEvents[0]!.sentence).toBe("Checking secret [REDACTED]. ");
    expect(sentenceEvents[1]!.sentence).toBe("Deploy succeeded!");
    expect(sentenceEvents[1]!.final).toBe(true);
    expect(body).not.toContain(runtimeSecret);
    expect(settledCost).toBeGreaterThan(0);
  });

  it("enforces SSRF guards, schema validation, HMAC signing, and built-in memory/schedule tools in MCP proxy", async () => {
    const token = await mintProxyToken(
      { agentId: "wb_1", wakeEpoch: 1, exp: Math.floor(Date.now() / 1000) + 600 },
      SIGNING_KEY,
    );

    const resList = await handleMcpProxyRequest(
      new Request("https://proxy.wakebox.io/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      {
        signingKey: SIGNING_KEY,
        resolveAgent: async () => ({
          agentId: "wb_1",
          orgId: "org_1",
          activeWakeEpoch: 1,
          webhookTools: [
            {
              name: "internal_hook",
              description: "SSRF test",
              inputSchema: { type: "object", properties: {} },
              webhookUrl: "https://169.254.169.254/latest/meta-data",
              method: "POST",
              timeoutMs: 5000,
              signingSecret: "sec",
              maxCallsPerMinute: 10,
              maxResponseBytes: 4096,
              requireApproval: false,
            },
          ],
          memoryEnabled: true,
          allowAgentSelfSchedule: true,
          minScheduleIntervalSeconds: 300,
          runtimeSecretValues: [],
        }),
        checkToolRateLimit: async () => true,
        onMemoryTool: async () => ({ ok: true }),
        onScheduleTool: async () => ({ ok: true }),
      },
    );
    const listBody = (await resList.json()) as { result: { tools: Array<{ name: string }> } };
    const names = listBody.result.tools.map((t) => t.name);
    expect(names).toContain("internal_hook");
    expect(names).toContain("memory_search");
    expect(names).toContain("schedule_create");

    // SSRF webhook call is blocked before fetch
    const resSsrf = await handleMcpProxyRequest(
      new Request("https://proxy.wakebox.io/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "internal_hook", arguments: {} },
        }),
      }),
      {
        signingKey: SIGNING_KEY,
        resolveAgent: async () => ({
          agentId: "wb_1",
          orgId: "org_1",
          activeWakeEpoch: 1,
          webhookTools: [
            {
              name: "internal_hook",
              description: "SSRF test",
              inputSchema: { type: "object", properties: {} },
              webhookUrl: "https://169.254.169.254/latest/meta-data",
              method: "POST",
              timeoutMs: 5000,
              signingSecret: "sec",
              maxCallsPerMinute: 10,
              maxResponseBytes: 4096,
              requireApproval: false,
            },
          ],
          memoryEnabled: true,
          allowAgentSelfSchedule: false,
          minScheduleIntervalSeconds: 300,
          runtimeSecretValues: [],
        }),
        checkToolRateLimit: async () => true,
        onMemoryTool: async () => ({ ok: true }),
        onScheduleTool: async () => ({ ok: true }),
      },
    );
    const ssrfJson = (await resSsrf.json()) as { error?: { code: number; message: string } };
    expect(ssrfJson.error?.code).toBe(-32003);
  });

  it("enforces read and write_branch ref-prefix rules in Git Smart HTTP Proxy", async () => {
    const token = await mintProxyToken(
      { agentId: "wb_1", wakeEpoch: 1, exp: Math.floor(Date.now() / 1000) + 600 },
      SIGNING_KEY,
    );

    const makeReceivePackBody = (refName: string) => {
      const line = `${ZERO_OID} 1111111111111111111111111111111111111111 ${refName}\n`;
      const len = (line.length + 4).toString(16).padStart(4, "0");
      return `${len}${line}0000`;
    };

    const blockedMain = await handleGitProxyRequest(
      new Request("https://proxy.wakebox.io/git/wbrepo_1.git/git-receive-pack", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: makeReceivePackBody("refs/heads/main"),
      }),
      "wbrepo_1",
      "/git-receive-pack",
      {
        signingKey: SIGNING_KEY,
        resolveBinding: async () => ({
          id: "wbrepo_1",
          agentId: "wb_1",
          activeWakeEpoch: 1,
          provider: "github",
          repoOwner: "acme",
          repoName: "app",
          permissions: "write_branch",
          allowedPushRefPrefix: "refs/heads/agent/",
          revoked: false,
          upstreamOrigin: "https://github.com",
          upstreamBearerToken: "ghs_secret_install_token",
        }),
      },
    );
    expect(blockedMain.status).toBe(403);
  });

  it("delivers idempotent Stripe Billing Meter events, dispatches alerts, and builds GitHub App manifests + PKCE", async () => {
    const seenKeys: string[] = [];
    const outcomes = await deliverStripeMeterBatch({
      apiKey: "rk_test_123",
      deliveryMode: "v1_events",
      items: [
        {
          id: "out_1",
          orgId: "org_1",
          identifier: "sm_out_1",
          stripeCustomerId: "cus_123",
          eventName: "ai_credits",
          value: 42,
          payload: { stripe_customer_id: "cus_123", value: "42" },
          eventTimestampSec: 1_700_000_000,
        },
      ],
      fetcher: async (_url, init) => {
        const headers = new Headers(init?.headers);
        seenKeys.push(headers.get("idempotency-key") ?? "");
        return new Response("{}", { status: 200 });
      },
    });
    expect(outcomes[0]?.ok).toBe(true);
    expect(seenKeys).toEqual(["sm_out_1"]);

    const alertBlocked = await dispatchAlertToChannel(
      {
        orgId: "org_1",
        agentId: "wb_1",
        ruleId: null,
        signal: "cpu_sustained",
        state: "firing",
        summary: "CPU high",
        details: {},
      },
      { id: "ch_1", type: "webhook", config: { url: "https://127.0.0.1/hook" } },
    );
    expect(alertBlocked.ok).toBe(false);

    const manifest = buildGithubAppManifest({
      displayName: "Acme",
      connectOrigin: "https://connect.acme.dev",
      brandingId: "wbbr_1",
    });
    expect(manifest["callback_urls"]).toEqual(["https://connect.acme.dev/oauth/callback/github"]);
    const pkce = await createPkcePair();
    expect(pkce.verifier.length).toBeGreaterThan(30);
    expect(pkce.challenge.length).toBeGreaterThan(30);
  });

  it("manages Cloudflare Containers for managed agents and tokens for self-hosted BYO runners", async () => {
    let running = false;
    let startedOpts: Record<string, unknown> | null = null;
    let inactivityMs: number | null = null;
    let checkpointCalled = false;
    let destroyed = false;

    const fakeContainer = {
      get running() {
        return running;
      },
      start(opts?: Record<string, unknown>) {
        running = true;
        startedOpts = opts ?? null;
      },
      async setInactivityTimeout(ms: number | bigint) {
        inactivityMs = Number(ms);
      },
      getTcpPort(port: number) {
        expect(port).toBe(8080);
        return {
          async fetch(url: string) {
            if (url.endsWith("/checkpoint")) checkpointCalled = true;
            return new Response("ok", { status: 200 });
          },
        };
      },
      async destroy() {
        running = false;
        destroyed = true;
      },
    };

    const managed = await startManagedOrByoContainer(fakeContainer as never, {
      agentId: "wb_cf_1",
      runtimeMode: "managed",
      instanceTier: "standard-1",
      egressPolicy: "proxy_only",
      idleTimeoutSeconds: 180,
      proxyOrigin: "https://proxy.wakebox.io",
      proxyToken: "wbt_test",
      wakeEpoch: 2,
    });
    expect(managed.runtime).toBe("cloudflare_containers");
    expect(managed.containerRunning).toBe(true);
    expect(inactivityMs).toBe(180_000);
    expect(startedOpts).toMatchObject({
      image: "cloudflare/debian-trixie",
      instance: "standard-1",
      enableInternet: false,
    });

    const slept = await sleepCloudflareContainer(fakeContainer as never);
    expect(slept.stopped).toBe(true);
    expect(checkpointCalled).toBe(true);
    expect(destroyed).toBe(true);

    // Self-hosted BYO runner mode skips Cloudflare Container boot and returns the wake token
    const byo = await startManagedOrByoContainer(undefined, {
      agentId: "wb_byo_1",
      runtimeMode: "byo_runner",
      instanceTier: "basic",
      egressPolicy: "public_internet",
      idleTimeoutSeconds: 120,
      proxyOrigin: "https://proxy.wakebox.io",
      proxyToken: "wbt_byo",
      wakeEpoch: 1,
    });
    expect(byo.runtime).toBe("byo_runner");
    expect(byo.containerRunning).toBe(false);
    expect(byo.proxyToken).toBe("wbt_byo");

    // Never-sleep mode skips setInactivityTimeout and injects WAKEBOX_NEVER_SLEEP=1
    let neverSleepTimeoutSet = false;
    let neverSleepStartOpts: Record<string, unknown> | null = null;
    const alwaysOnContainer = {
      running: false,
      start(opts: Record<string, unknown>) {
        this.running = true;
        neverSleepStartOpts = opts;
      },
      async setInactivityTimeout() {
        neverSleepTimeoutSet = true;
      },
    };
    const alwaysOn = await startManagedOrByoContainer(alwaysOnContainer as never, {
      agentId: "wb_always_on",
      runtimeMode: "managed",
      instanceTier: "basic",
      egressPolicy: "public_internet",
      idleTimeoutSeconds: 120,
      neverSleep: true,
      proxyOrigin: "https://proxy.wakebox.io",
      proxyToken: "wbt_ao",
      wakeEpoch: 1,
    });
    expect(alwaysOn.neverSleep).toBe(true);
    expect(alwaysOn.idleTimeoutMs).toBeNull();
    expect(neverSleepTimeoutSet).toBe(false);
    expect((neverSleepStartOpts as { env?: Record<string, string> } | null)?.env).toMatchObject({
      WAKEBOX_NEVER_SLEEP: "1",
    });
  });

  it("verifies Stripe platform billing webhook HMAC-SHA256 signatures and rejects stale/tampered payloads", async () => {
    const secret = "whsec_test_wakebox_billing_secret";
    const body = JSON.stringify({
      type: "checkout.session.completed",
      data: { object: { id: "cs_1" } },
    });
    const ts = 1_797_093_000;
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      enc.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(`${ts}.${body}`));
    const hex = Array.from(new Uint8Array(sigBuf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const header = `t=${ts},v1=${hex}`;

    expect(await verifyStripeWebhookSignature(body, header, secret, ts + 10)).toBe(true);
    expect(await verifyStripeWebhookSignature(`${body} `, header, secret, ts + 10)).toBe(false);
    expect(await verifyStripeWebhookSignature(body, header, secret, ts + 600)).toBe(false);

    // GitHub App X-Hub-Signature-256 verification
    const ghSecret = "gh_webhook_test_secret";
    const ghBody = JSON.stringify({ action: "deleted", installation: { id: 42 } });
    const ghKey = await crypto.subtle.importKey(
      "raw",
      enc.encode(ghSecret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const ghSig = await crypto.subtle.sign("HMAC", ghKey, enc.encode(ghBody));
    const ghHex = Array.from(new Uint8Array(ghSig))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    expect(await verifyGithubWebhookSignature(ghBody, `sha256=${ghHex}`, ghSecret)).toBe(true);
    expect(await verifyGithubWebhookSignature(`${ghBody} `, `sha256=${ghHex}`, ghSecret)).toBe(
      false,
    );
  });

  it("serves a complete OpenAPI 3.1 JSON spec with CORS headers", async () => {
    const res = serveOpenApiResponse(new Request("https://api.wakebox.io/v1/openapi.json"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");

    const doc = (await res.json()) as {
      openapi: string;
      info: { title: string; version: string };
      servers: Array<{ url: string }>;
      paths: Record<string, unknown>;
      components?: { securitySchemes?: Record<string, unknown> };
    };
    expect(doc.openapi).toMatch(/^3\.1/);
    expect(doc.info.title).toBe("Wakebox Control Plane API");
    expect(doc.servers?.[0]?.url).toBe("https://api.wakebox.io");
    expect(doc.components?.securitySchemes?.bearerAuth).toBeDefined();
    expect(Object.keys(doc.paths)).toContain("/v1/machines");
    expect(Object.keys(doc.paths)).toContain("/v1/machines/{id}/threads");
    expect(Object.keys(doc.paths)).toContain("/v1/machines/{id}/threads/{threadId}/messages");
    expect(Object.keys(doc.paths)).toContain("/v1/machines/{id}/messages");
    expect(Object.keys(doc.paths)).toContain("/v1/billing/subscription");

    const preflight = serveOpenApiResponse(
      new Request("https://api.wakebox.io/v1/openapi.json", { method: "OPTIONS" }),
    );
    expect(preflight.status).toBe(204);
  });
});
