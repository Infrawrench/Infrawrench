import { describe, expect, it } from "vitest";
import {
  accumulateMeterDelta,
  buildMemorySystemPromptBlock,
  buildStripeMeterPayload,
  COMPUTE_DOWNRAMP_THRESHOLD_SECONDS,
  computeAwakeCostMicroUsd,
  computeLlmCostMicroUsd,
  createSecretMasker,
  createSentenceStreamBuffer,
  createSentenceTransformStream,
  crossedBudgetThresholds,
  estimateMonthlyComputeUsd,
  estimatePreflightCostMicroUsd,
  evaluateBudgetCaps,
  evaluateLoopBreaker,
  isBlockedIp,
  mintProxyToken,
  parseModelSpec,
  parseReceivePackRefUpdates,
  REDACTED_MARKER,
  stripeMeterIdentifier,
  validateCronSchedule,
  validateGitPushPolicy,
  validatePublicHttpsUrl,
  validateToolArguments,
  verifyProxyToken,
  ZERO_OID,
} from "../index";

function encodePktLine(line: string): Uint8Array {
  const payload = new TextEncoder().encode(line);
  const len = (payload.length + 4).toString(16).padStart(4, "0");
  const out = new Uint8Array(payload.length + 4);
  out.set(new TextEncoder().encode(len), 0);
  out.set(payload, 4);
  return out;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

describe("@infrawrench/wakebox-core", () => {
  describe("pricing and model hot-swapping", () => {
    it("resolves virtual OpenCode providers across Anthropic, OpenAI, and Google", () => {
      expect(parseModelSpec("anthropic/claude-sonnet-5-5")).toMatchObject({
        provider: "anthropic",
        virtualProviderId: "proxy-anthropic",
        upstreamModel: "claude-sonnet-5-5",
      });
      expect(parseModelSpec("openai/gpt-6.3-astra")).toMatchObject({
        provider: "openai",
        virtualProviderId: "proxy-openai",
        upstreamModel: "gpt-6.3-astra",
      });
      expect(parseModelSpec("google/gemini-4-carbon")).toMatchObject({
        provider: "google",
        virtualProviderId: "proxy-google",
        upstreamModel: "gemini-4-carbon",
      });
    });

    it("computes exact LLM cost with cache discounts and preflight reservations", () => {
      const cost = computeLlmCostMicroUsd("anthropic/claude-sonnet-5-5", {
        inputTokens: 1000,
        outputTokens: 500,
        cachedInputTokens: 2000,
      });
      // 1000*2 + 500*10 + 2000*0.1 = 2000 + 5000 + 200 = 7_200 micro-USD
      expect(cost).toBe(7_200);
      expect(estimatePreflightCostMicroUsd("openai/gpt-6.2-sol", 2000, 1000)).toBe(14_000);
    });

    it("computes managed container awake cost at Wakebox rates with 30h down-ramp", () => {
      // basic tier: 0.25 vCPU, 1 GiB RAM, 4 GB disk; 1 hour awake at 25% CPU (225 active vCPU-sec)
      const firstHourCost = computeAwakeCostMicroUsd("basic", 3600, 225, 0);
      // 225*15 + 3600*1*1.9 + 3600*4*0.052 = 3375 + 6840 + 748.8 = 10964 micro-USD (~$0.011/hr)
      expect(firstHourCost).toBe(10_964);

      // Hours beyond 30h/mo down-ramp sharply (~53% discount)
      const after30hCost = computeAwakeCostMicroUsd(
        "basic",
        3600,
        225,
        COMPUTE_DOWNRAMP_THRESHOLD_SECONDS,
      );
      expect(after30hCost).toBeLessThan(firstHourCost * 0.5);

      // Spanning the 30h boundary splits seamlessly
      const straddleCost = computeAwakeCostMicroUsd(
        "basic",
        3600,
        225,
        COMPUTE_DOWNRAMP_THRESHOLD_SECONDS - 1800,
      );
      expect(straddleCost).toBeGreaterThan(after30hCost);
      expect(straddleCost).toBeLessThan(firstHourCost);

      // Largest tier (standard-4) 24/7 full month (730h) is ~$50/mo
      expect(estimateMonthlyComputeUsd("standard-4", 730)).toBeCloseTo(49.97, 2);
      // First 30 hours unchanged at $0.1398/hr -> $4.19
      expect(estimateMonthlyComputeUsd("standard-4", 30)).toBeCloseTo(4.19, 2);
    });
  });

  describe("atomic budget enforcement and loop breaker", () => {
    it("prevents concurrent reservations from racing past any configured cap", () => {
      const verdict = evaluateBudgetCaps(
        { max1hMicroUsd: 100_000, max24hMicroUsd: 500_000 },
        {
          turnSpentMicroUsd: 0,
          window1hMicroUsd: 60_000,
          window24hMicroUsd: 60_000,
          window30dMicroUsd: 60_000,
          lifetimeMicroUsd: 60_000,
          orgSpentMicroUsd: 60_000,
          activeReservedMicroUsd: 30_000,
        },
        20_000,
      );
      expect(verdict).toEqual({
        allowed: false,
        breachedWindow: "1h",
        capMicroUsd: 100_000,
        projectedMicroUsd: 110_000,
      });
    });

    it("detects crossed threshold alerts and loop breaker trips", () => {
      expect(crossedBudgetThresholds(49_000, 82_000, 100_000)).toEqual([50, 80]);
      expect(
        evaluateLoopBreaker({ llmCallsLast60s: 31, consecutiveIdenticalToolErrors: 0 }),
      ).toMatchObject({ tripped: true, reason: "llm_call_velocity" });
      expect(
        evaluateLoopBreaker({ llmCallsLast60s: 3, consecutiveIdenticalToolErrors: 5 }),
      ).toMatchObject({ tripped: true, reason: "repeated_tool_errors" });
    });
  });

  describe("Stripe Billing Meter exact remainder carry-forward", () => {
    it("carries sub-credit remainders across calls with 1.25x markup without drift", () => {
      // 1 credit = 1000 microUSD ($0.001), markup = 1.25x (12500 bps)
      // Four calls of 400 microUSD each -> 1600 * 1.25 = 2000 microUSD = exactly 2 credits
      let rem = 0;
      let totalEmitted = 0;
      for (let i = 0; i < 4; i++) {
        const res = accumulateMeterDelta({
          rawUnits: 400,
          previousRemainderScaled: rem,
          unitDivisor: 1000,
          markupBps: 12500,
        });
        totalEmitted += res.emitValue;
        rem = res.nextRemainderScaled;
      }
      expect(totalEmitted).toBe(2);
      expect(rem).toBe(0);
      expect(stripeMeterIdentifier("out_123")).toBe("sm_out_123");
      expect(
        buildStripeMeterPayload({
          stripeCustomerId: "cus_abc",
          customerPayloadKey: "stripe_customer_id",
          valuePayloadKey: "value",
          emitValue: 2,
          enabledDimensions: ["model", "agent_id"],
          dimensions: { model: "openai/gpt-6.3-astra", agent_id: "wb_1", provider: "openai" },
        }),
      ).toEqual({
        stripe_customer_id: "cus_abc",
        value: "2",
        model: "openai/gpt-6.3-astra",
        agent_id: "wb_1",
      });
    });
  });

  describe("timezone-aware cron validation", () => {
    it("blocks sub-minimum interval spam like * * * * *", () => {
      const rejected = validateCronSchedule({
        expression: "* * * * *",
        timezone: "America/New_York",
        minIntervalSeconds: 300,
        from: new Date("2026-12-12T12:00:00Z"),
      });
      expect(rejected.ok).toBe(false);

      const accepted = validateCronSchedule({
        expression: "*/15 * * * *",
        timezone: "America/New_York",
        minIntervalSeconds: 300,
        from: new Date("2026-12-12T12:00:00Z"),
      });
      expect(accepted.ok).toBe(true);
      if (accepted.ok) {
        expect(accepted.observedMinIntervalSeconds).toBe(900);
      }
    });
  });

  describe("MCP webhook tool JSON Schema validation", () => {
    it("validates required properties, integer bounds, and rejects invalid payloads", () => {
      const schema = {
        type: "object",
        required: ["invoiceId", "amountCents"],
        additionalProperties: false,
        properties: {
          invoiceId: { type: "string", minLength: 3 },
          amountCents: { type: "integer", minimum: 1 },
        },
      };
      expect(validateToolArguments({ invoiceId: "inv_1", amountCents: 2500 }, schema)).toEqual({
        valid: true,
      });
      const bad = validateToolArguments({ invoiceId: "x", amountCents: 0, extra: true }, schema);
      expect(bad.valid).toBe(false);
    });
  });

  describe("Git Smart HTTP pkt-line parser & permission policies", () => {
    const oldOid = "1111111111111111111111111111111111111111";
    const newOid = "2222222222222222222222222222222222222222";

    it("parses ref updates and enforces read / write_branch / write modes", () => {
      const payload = concatBytes(
        encodePktLine(`${oldOid} ${newOid} refs/heads/agent/fix-1\0report-status\n`),
        new TextEncoder().encode("0000PACK..."),
      );
      const updates = parseReceivePackRefUpdates(payload);
      expect(updates).toEqual([{ oldOid, newOid, refName: "refs/heads/agent/fix-1" }]);

      expect(validateGitPushPolicy(updates, "read").allowed).toBe(false);
      expect(validateGitPushPolicy(updates, "write_branch", "refs/heads/agent/").allowed).toBe(
        true,
      );
      expect(
        validateGitPushPolicy(
          [{ oldOid, newOid, refName: "refs/heads/main" }],
          "write_branch",
          "refs/heads/agent/",
        ).allowed,
      ).toBe(false);
      expect(
        validateGitPushPolicy(
          [{ oldOid, newOid: ZERO_OID, refName: "refs/heads/agent/fix-1" }],
          "write_branch",
          "refs/heads/agent/",
        ).allowed,
      ).toBe(false);
      expect(
        validateGitPushPolicy([{ oldOid, newOid, refName: "refs/tags/v1.0.0" }], "write").allowed,
      ).toBe(true);
    });
  });

  describe("SSRF guard", () => {
    it("blocks loopback, RFC1918, cloud metadata, ULA, and non-HTTPS URLs", () => {
      expect(isBlockedIp("127.0.0.1")).toBe(true);
      expect(isBlockedIp("169.254.169.254")).toBe(true);
      expect(isBlockedIp("10.0.0.4")).toBe(true);
      expect(isBlockedIp("172.16.5.1")).toBe(true);
      expect(isBlockedIp("192.168.1.1")).toBe(true);
      expect(isBlockedIp("::1")).toBe(true);
      expect(isBlockedIp("fe80::1")).toBe(true);
      expect(isBlockedIp("fc00::1")).toBe(true);
      expect(isBlockedIp("::ffff:127.0.0.1")).toBe(true);
      expect(isBlockedIp("8.8.8.8")).toBe(false);

      expect(validatePublicHttpsUrl("http://api.example.com/hook").ok).toBe(false);
      expect(validatePublicHttpsUrl("https://169.254.169.254/latest/meta-data").ok).toBe(false);
      expect(validatePublicHttpsUrl("https://localhost/hook").ok).toBe(false);
      expect(validatePublicHttpsUrl("https://api.customer.com/agent-tools/refund").ok).toBe(true);
    });
  });

  describe("wake-epoch PROXY_TOKEN", () => {
    it("mints, verifies, and rejects stale wake epochs or expired tokens", async () => {
      const key = "test-signing-key-32-bytes-minimum-length";
      const token = await mintProxyToken({ agentId: "wb_abc", wakeEpoch: 3, exp: 2000 }, key);
      expect(token.startsWith("wbt_wb_abc.3.2000.")).toBe(true);

      const ok = await verifyProxyToken(token, key, { nowSec: 1500, expectedWakeEpoch: 3 });
      expect(ok).toEqual({ valid: true, claims: { agentId: "wb_abc", wakeEpoch: 3, exp: 2000 } });

      const stale = await verifyProxyToken(token, key, { nowSec: 1500, expectedWakeEpoch: 4 });
      expect(stale.valid).toBe(false);

      const expired = await verifyProxyToken(token, key, { nowSec: 2000, expectedWakeEpoch: 3 });
      expect(expired.valid).toBe(false);
    });
  });

  describe("streaming secret masker", () => {
    it("redacts raw, base64, URL-encoded, and chunk-split secrets", () => {
      const secret = "super_secret_token_98765/abc";
      const masker = createSecretMasker([secret]);
      const b64 = btoa(secret);
      const encoded = encodeURIComponent(secret);

      const combined = `raw=${secret} b64=${b64} url=${encoded} key=rk_live_abcdefghijklmnopqrst`;
      // Split across arbitrary 7-byte chunks to verify boundary safety
      let output = "";
      for (let i = 0; i < combined.length; i += 7) {
        output += masker.push(combined.slice(i, i + 7));
      }
      output += masker.flush();

      expect(output).not.toContain(secret);
      expect(output).not.toContain(b64);
      expect(output).not.toContain(encoded);
      expect(output).not.toContain("rk_live_");
      expect(output).toContain(REDACTED_MARKER);
    });
  });

  describe("centralized memory system prompt injection", () => {
    it("renders active scopes, bounded pinned memories, and key index", () => {
      const block = buildMemorySystemPromptBlock({
        policy: {
          enabled: true,
          agentAccess: "read_write",
          endUserAccess: "read_write",
          orgAccess: "read_only",
          maxPinnedTokens: 500,
        },
        pinned: [
          {
            id: "mem_1",
            scope: "org",
            namespace: "runbooks",
            key: "deploy-checklist",
            content: "Always run smoke tests before promoting.",
            locked: true,
          },
        ],
        keyIndex: [
          { id: "mem_2", scope: "end_user", namespace: "prefs", key: "tone", tags: ["ux"] },
        ],
      });
      expect(block).toContain("agent: read/write, end_user: read/write, org: read-only");
      expect(block).toContain("[org] runbooks/deploy-checklist (locked)");
      expect(block).toContain("end_user:prefs/tone");
    });
  });

  describe("sentence-buffered LLM output streaming", () => {
    it("buffers token deltas by sentence without splitting decimals, URLs, or abbreviations", () => {
      const buf = createSentenceStreamBuffer();
      const emitted: string[] = [];
      const deltas = [
        "Spent $1.",
        "42 on ",
        "wakebox.io ",
        "(e.g. Claude",
        " Sonnet). ",
        "Next step: ",
        "deploy now! ",
        "Ready?",
      ];
      for (const delta of deltas) {
        for (const chunk of buf.push(delta)) {
          emitted.push(chunk.sentence);
        }
      }
      for (const chunk of buf.flush()) {
        emitted.push(chunk.sentence);
      }

      expect(emitted).toEqual([
        "Spent $1.42 on wakebox.io (e.g. Claude Sonnet). ",
        "Next step: deploy now! ",
        "Ready?",
      ]);
    });

    it("streams via TransformStream and masks secrets per emitted sentence", async () => {
      const secret = "wb_runtime_secret_xyz";
      const stream = new ReadableStream<string>({
        start(controller) {
          controller.enqueue(`Using token ${secret}. `);
          controller.enqueue("All checks passed.");
          controller.close();
        },
      }).pipeThrough(createSentenceTransformStream({ masker: createSecretMasker([secret]) }));

      const reader = stream.getReader();
      const chunks: Array<{ index: number; sentence: string; final: boolean }> = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
      }

      expect(chunks).toHaveLength(2);
      expect(chunks[0]!.sentence).toBe(`Using token ${REDACTED_MARKER}. `);
      expect(chunks[0]!.final).toBe(false);
      expect(chunks[1]!.sentence).toBe("All checks passed.");
      expect(chunks[1]!.final).toBe(true);
    });
  });
});
