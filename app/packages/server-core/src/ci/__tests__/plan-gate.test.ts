/**
 * Infrawrench CI on the free plan: free organizations include 100 vCPU-minutes
 * per month; once that allowance is exhausted, everything that starts CI or
 * sets it up is refused with 402 PlanRequiredError before mutating anything,
 * while turning accounts off and deleting values remain allowed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  GIT_FREE_CI_ALLOWANCE_LABEL,
  GIT_FREE_CI_EXHAUSTED,
  GIT_FREE_CI_VCPU_SECONDS_PER_MONTH,
} from "@infrawrench/client-core";

const plan = vi.hoisted(() => ({
  access: { paid: false, reason: "none" } as { paid: boolean; reason: string; status?: string },
  usedVcpuSeconds: 0,
}));
vi.mock("../../entitlements.js", async (orig) => ({
  ...(await orig<typeof import("../../entitlements.js")>()),
  planAccess: async () => plan.access,
}));

// First select inside `ciPlanAllowance` reads this month's vCPU usage; any
// subsequent DB call proves execution passed the plan gate.
const reached = vi.hoisted(() => ({ db: 0, proxy: 0, usageReads: 0 }));
vi.mock("../../db/client.js", () => {
  const touch = (): never => {
    reached.db += 1;
    throw new Error("reached the database");
  };
  return {
    db: {
      select: (shape?: Record<string, unknown>) => {
        if (shape && "vcpu" in shape) {
          reached.usageReads += 1;
          return {
            from: () => ({
              where: async () => [{ vcpu: plan.usedVcpuSeconds }],
            }),
          };
        }
        return touch();
      },
      insert: touch,
      update: touch,
      delete: touch,
    },
  };
});
vi.mock("../proxy.js", async (orig) => ({
  ...(await orig<typeof import("../proxy.js")>()),
  proxyJson: async () => {
    reached.proxy += 1;
    throw new Error("reached the runner pool");
  },
}));

const { PlanRequiredError } = await import("../../entitlements.js");
const { setCiAccount } = await import("../accounts");
const { ciPlanAllowance, requireCiPlan } = await import("../plan");
const { approveRun, retryRun, startManualRun } = await import("../runs");
const { deleteCiValue, setCiValue } = await import("../values");

const ORG = "org-free";
const RUN = "11111111-1111-4111-8111-111111111111";

/** Everything a member can do that starts CI or sets it up. */
const gated: Record<string, () => Promise<unknown>> = {
  "turning CI on for a GitHub account": () => setCiAccount(ORG, 7, true, "user-1"),
  "starting a pipeline by hand": () =>
    startManualRun(ORG, "user-1", "octo", {
      installationId: 7,
      repoFullName: "acme/web",
      pipelineFile: ".infrawrench/ci/deploy.yml",
    }),
  "retrying a run": () => retryRun(ORG, RUN, "user-1", { noTaskCache: false }),
  "approving a fork's commit": () => approveRun(ORG, RUN, "user-1"),
  "setting a secret": () => setCiValue(ORG, 7, null, "secrets", "NPM_TOKEN", "value"),
  "setting a variable": () => setCiValue(ORG, 7, "web", "variables", "REGION", "eu"),
};

beforeEach(() => {
  plan.access = { paid: false, reason: "none" };
  plan.usedVcpuSeconds = 0;
  reached.db = 0;
  reached.proxy = 0;
  reached.usageReads = 0;
});

describe("the CI plan gate", () => {
  for (const [what, call] of Object.entries(gated)) {
    it(`lets ${what} through on the free plan while under the monthly CI allowance`, async () => {
      plan.usedVcpuSeconds = 120;
      await expect(call()).rejects.toThrow("reached the database");
    });

    it(`refuses ${what} on the free plan once the monthly CI allowance is exhausted`, async () => {
      plan.usedVcpuSeconds = GIT_FREE_CI_VCPU_SECONDS_PER_MONTH;
      const refusal = await call().then(
        () => null,
        (error: unknown) => error,
      );
      expect(refusal).toBeInstanceOf(PlanRequiredError);
      expect(refusal).toMatchObject({
        status: 402,
        message: `${GIT_FREE_CI_EXHAUSTED}.`,
      });
      expect(reached.db).toBe(0);
      expect(reached.proxy).toBe(0);
    });

    it(`lets ${what} through on a paid plan without checking free usage`, async () => {
      plan.access = { paid: true, reason: "subscription", status: "active" };
      plan.usedVcpuSeconds = GIT_FREE_CI_VCPU_SECONDS_PER_MONTH * 10;
      await expect(call()).rejects.toThrow("reached the database");
      expect(reached.usageReads).toBe(0);
    });
  }

  it("counts a trial, complimentary, and capacity-slot organization as paid", async () => {
    plan.usedVcpuSeconds = GIT_FREE_CI_VCPU_SECONDS_PER_MONTH * 2;
    for (const reason of ["trial", "complimentary", "capacity_slot"]) {
      plan.access = { paid: true, reason };
      await expect(requireCiPlan(ORG)).resolves.toBeUndefined();
      const allowance = await ciPlanAllowance(ORG);
      expect(allowance.allowed).toBe(true);
      expect(allowance.limitVcpuSeconds).toBeNull();
    }
  });

  it("tells a lapsed subscription to reactivate once its free allowance is exhausted", async () => {
    plan.access = { paid: false, reason: "inactive", status: "canceled" };
    plan.usedVcpuSeconds = GIT_FREE_CI_VCPU_SECONDS_PER_MONTH;
    await expect(requireCiPlan(ORG)).rejects.toThrow(
      `You have used this month's free Infrawrench CI allowance (${GIT_FREE_CI_ALLOWANCE_LABEL}), and this organization's subscription is canceled. Reactivate it under Settings → Billing.`,
    );
  });

  it("never asks before turning an account off or deleting a value", async () => {
    plan.usedVcpuSeconds = GIT_FREE_CI_VCPU_SECONDS_PER_MONTH;
    await expect(setCiAccount(ORG, 7, false, "user-1")).rejects.toThrow("reached the database");
    await expect(deleteCiValue(ORG, 7, null, "secrets", "NPM_TOKEN")).rejects.toThrow(
      "reached the database",
    );
  });
});
