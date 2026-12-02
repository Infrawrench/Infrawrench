import { describe, expect, it } from "vitest";
import {
  HOSTING_CRON_LOOKBACK_MS,
  hostingCronDueMinute,
  hostingCronPlacementProblem,
  hostingCronRunId,
  nextHostingCronRun,
  validateHostingCronSchedule,
} from "../index";

const at = (iso: string) => new Date(iso);

describe("hosting cron schedules", () => {
  it("accepts five-field cron and refuses what the parser cannot read", () => {
    expect(validateHostingCronSchedule("0 3 * * *")).toBeNull();
    expect(validateHostingCronSchedule("*/15 9-17 * * MON-FRI")).toBeNull();
    expect(validateHostingCronSchedule("0 3 * *")).not.toBeNull();
    expect(validateHostingCronSchedule("0 3 ? * *")).not.toBeNull();
    expect(validateHostingCronSchedule("@daily")).not.toBeNull();
  });

  it("finds the most recent due minute within the window, in UTC", () => {
    const every5 = "*/5 * * * *";
    expect(hostingCronDueMinute(every5, at("2026-12-02T15:05:20Z"))).toEqual(
      at("2026-12-02T15:05:00Z"),
    );
    // 15:04 is not due; 15:00 is outside a two-minute window.
    expect(hostingCronDueMinute(every5, at("2026-12-02T15:04:30Z"))).toBeNull();
    expect(
      hostingCronDueMinute(every5, at("2026-12-02T15:04:30Z"), { lookbackMs: 10 * 60_000 }),
    ).toEqual(at("2026-12-02T15:00:00Z"));
    // Only the latest of several due minutes in the window.
    expect(hostingCronDueMinute("* * * * *", at("2026-12-02T15:05:59Z"))).toEqual(
      at("2026-12-02T15:05:00Z"),
    );
    expect(hostingCronDueMinute("0 3 * * *", at("2026-12-02T03:01:10Z"))).toEqual(
      at("2026-12-02T03:00:00Z"),
    );
    expect(HOSTING_CRON_LOOKBACK_MS).toBe(120_000);
  });

  it("never fires a minute from before the release went live", () => {
    const now = at("2026-12-02T15:00:40Z");
    expect(
      hostingCronDueMinute("* * * * *", now, { notBefore: at("2026-12-02T15:00:30Z") }),
    ).toBeNull();
    expect(
      hostingCronDueMinute("* * * * *", now, { notBefore: at("2026-12-02T14:59:30Z") }),
    ).toEqual(at("2026-12-02T15:00:00Z"));
    expect(hostingCronDueMinute("not cron", now)).toBeNull();
  });

  it("gives the next run, or null for a schedule that never or cannot run", () => {
    expect(nextHostingCronRun("0 3 * * *", at("2026-12-02T03:00:00Z"))).toEqual(
      at("2026-12-03T03:00:00Z"),
    );
    expect(nextHostingCronRun("0 0 30 2 *", at("2026-12-02T03:00:00Z"))).toBeNull();
    expect(nextHostingCronRun("nope", at("2026-12-02T03:00:00Z"))).toBeNull();
  });

  it("derives one run id per environment, service, release and minute", () => {
    const base = {
      environmentId: "env-1",
      serviceId: "svc-1",
      releaseId: "rel-1",
      minute: at("2026-12-02T15:05:00Z"),
    };
    const id = hostingCronRunId(base);
    expect(id).toMatch(/^cron-202612021505-[0-9a-z]{7}$/);
    expect(id.length).toBeLessThanOrEqual(128);
    // Seconds into the minute name the same run.
    expect(hostingCronRunId({ ...base, minute: at("2026-12-02T15:05:42Z") })).toBe(id);
    for (const change of [
      { environmentId: "env-2" },
      { serviceId: "svc-2" },
      { releaseId: "rel-2" },
      { minute: at("2026-12-02T15:06:00Z") },
    ]) {
      expect(hostingCronRunId({ ...base, ...change })).not.toBe(id);
    }
  });

  it("runs cron only on our VMs", () => {
    expect(
      hostingCronPlacementProblem({
        serviceName: "nightly",
        placementKind: "infrawrench",
        runtime: "vm",
      }),
    ).toBeNull();
    expect(
      hostingCronPlacementProblem({
        serviceName: "nightly",
        placementKind: "infrawrench",
        runtime: "workers",
      }),
    ).toContain("Workers tier");
    expect(
      hostingCronPlacementProblem({
        serviceName: "nightly",
        placementKind: "account",
        runtime: "vm",
      }),
    ).toContain("connected account");
  });
});
