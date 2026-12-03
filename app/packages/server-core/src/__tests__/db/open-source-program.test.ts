/**
 * Infrawrench for Open Source against a real Postgres: verifying grants the
 * complimentary flag and records that it did, one GitHub organisation backs
 * one plan, the weekly check puts a project that stopped qualifying into its
 * grace period and ends the plan after it, and ending never takes back a
 * grant the platform made. GitHub is stubbed; nothing leaves the machine.
 *
 * Skipped unless DATABASE_URL is set, migrations applied, scratch databases
 * only: it writes organisations, installations and programs, and deletes
 * them after.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenSourceRepositoryFacts } from "@infrawrench/client-core";

const configured = !!process.env["DATABASE_URL"];

const github = vi.hoisted(() => ({
  account: {
    id: 0,
    login: "",
    type: "Organization",
    suspended: false,
  } as { id: number; login: string; type: string; suspended: boolean } | null,
  repositories: [] as OpenSourceRepositoryFacts[],
  /** Whether the repository read fails as GitHub being unavailable. */
  unavailable: false,
}));

vi.mock("../../open-source/github", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../open-source/github")>();
  return {
    ...real,
    installationAccount: async () => github.account,
    organizationRepositories: async () => {
      if (github.unavailable) throw new real.GithubUnavailableError("GitHub answered 502");
      return github.repositories;
    },
  };
});

const suffix = randomUUID().slice(0, 8);
const orgA = `test-oss-a-${suffix}`;
const orgB = `test-oss-b-${suffix}`;
const orgAdmin = `test-oss-admin-${suffix}`;
const installA = 900_000_000 + Math.floor(Math.random() * 90_000_000);
const installB = installA + 1;
const installAdmin = installA + 2;
const githubAccount = 700_000_000 + Math.floor(Math.random() * 90_000_000);

const NOW = new Date("2026-12-01T00:00:00Z");
const DAY = 24 * 60 * 60_000;

const qualifying: OpenSourceRepositoryFacts = {
  fullName: `acme-${suffix}/engine`,
  private: false,
  fork: false,
  archived: false,
  stars: 4200,
  contributors: 130,
  license: "Apache-2.0",
  pushedAt: "2026-11-20T00:00:00Z",
};

describe.skipIf(!configured)("the open source plan", () => {
  async function modules() {
    const { db } = await import("../../db/client");
    const schema = await import("../../db/schema");
    const program = await import("../../open-source/program");
    const { planAccess } = await import("../../entitlements");
    const { eq } = await import("drizzle-orm");
    return { db, schema, program, planAccess, eq };
  }

  async function complimentary(orgId: string): Promise<boolean> {
    const { db, schema, eq } = await modules();
    const [row] = await db
      .select({ c: schema.organizations.complimentary })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, orgId));
    return row?.c === true;
  }

  beforeEach(() => {
    github.account = {
      id: githubAccount,
      login: `acme-${suffix}`,
      type: "Organization",
      suspended: false,
    };
    github.repositories = [qualifying];
    github.unavailable = false;
  });

  afterAll(async () => {
    if (!configured) return;
    const { db, schema } = await modules();
    const { inArray } = await import("drizzle-orm");
    const all = [orgA, orgB, orgAdmin];
    await db
      .delete(schema.openSourcePrograms)
      .where(inArray(schema.openSourcePrograms.organizationId, all));
    await db
      .delete(schema.githubInstallations)
      .where(inArray(schema.githubInstallations.organizationId, all));
    await db.delete(schema.organizations).where(inArray(schema.organizations.id, all));
  });

  it("sets everything up", async () => {
    const { db, schema } = await modules();
    await db.insert(schema.organizations).values([
      { id: orgA, displayName: "A" },
      { id: orgB, displayName: "B" },
      { id: orgAdmin, displayName: "Admin", complimentary: true },
    ]);
    await db.insert(schema.githubInstallations).values([
      {
        id: randomUUID(),
        organizationId: orgA,
        installationId: installA,
        accountType: "Organization",
      },
      {
        id: randomUUID(),
        organizationId: orgB,
        installationId: installB,
        accountType: "Organization",
      },
      {
        id: randomUUID(),
        organizationId: orgAdmin,
        installationId: installAdmin,
        accountType: "Organization",
      },
    ]);
  });

  it("refuses an installation the organisation did not connect, and a personal account", async () => {
    const { program } = await modules();
    expect(
      await program.verifyOpenSource({
        organizationId: orgA,
        userId: null,
        installationId: installB,
        now: NOW,
      }),
    ).toEqual({ kind: "not_connected" });
    github.account = { id: githubAccount, login: "someone", type: "User", suspended: false };
    expect(
      await program.verifyOpenSource({
        organizationId: orgA,
        userId: null,
        installationId: installA,
        now: NOW,
      }),
    ).toEqual({ kind: "not_organization", login: "someone" });
    expect(await complimentary(orgA)).toBe(false);
  });

  it("lists what each repository missed and grants nothing when none qualifies", async () => {
    const { program } = await modules();
    github.repositories = [{ ...qualifying, contributors: 4 }];
    const outcome = await program.verifyOpenSource({
      organizationId: orgA,
      userId: null,
      installationId: installA,
      now: NOW,
    });
    expect(outcome.kind).toBe("ineligible");
    expect(outcome.kind === "ineligible" && outcome.repositories[0]!.shortfalls).toEqual([
      "contributors",
    ]);
    expect(await complimentary(orgA)).toBe(false);
    expect(await program.openSourceProgram(orgA)).toBeNull();
  });

  it("grants the plan, which every paid gate reads through planAccess", async () => {
    const { program, planAccess } = await modules();
    const outcome = await program.verifyOpenSource({
      organizationId: orgA,
      userId: "user-1",
      installationId: installA,
      now: NOW,
    });
    expect(outcome.kind).toBe("granted");
    const row = await program.openSourceProgram(orgA);
    expect(row).toMatchObject({
      status: "active",
      githubAccountId: githubAccount,
      repositoryFullName: qualifying.fullName,
      stars: 4200,
      contributors: 130,
      license: "Apache-2.0",
      grantedComplimentary: true,
    });
    expect(row!.nextCheckAt.getTime()).toBe(NOW.getTime() + 7 * DAY);
    expect(await complimentary(orgA)).toBe(true);
    expect(await planAccess(orgA)).toEqual({ paid: true, reason: "complimentary" });
  });

  it("lets one GitHub organisation back one plan", async () => {
    const { program } = await modules();
    expect(
      await program.verifyOpenSource({
        organizationId: orgB,
        userId: null,
        installationId: installB,
        now: NOW,
      }),
    ).toEqual({ kind: "taken", login: `acme-${suffix}` });
    expect(await complimentary(orgB)).toBe(false);
  });

  it("gives a project that stops qualifying its grace period, and takes it back if it qualifies again", async () => {
    const { program } = await modules();
    github.repositories = [{ ...qualifying, archived: true }];
    const week = new Date(NOW.getTime() + 7 * DAY);
    expect(await program.runOpenSourcePass({ now: week })).toBe(1);
    let row = await program.openSourceProgram(orgA);
    expect(row).toMatchObject({ status: "ending" });
    expect(row!.endsAt!.getTime()).toBe(week.getTime() + 30 * DAY);
    expect(row!.endReason).toContain("It is archived.");
    expect(await complimentary(orgA)).toBe(true);

    // Not due again yet: nothing is claimed.
    expect(await program.runOpenSourcePass({ now: week })).toBe(0);

    github.repositories = [qualifying];
    const twoWeeks = new Date(NOW.getTime() + 14 * DAY);
    expect(await program.runOpenSourcePass({ now: twoWeeks })).toBe(1);
    row = await program.openSourceProgram(orgA);
    expect(row).toMatchObject({ status: "active", endsAt: null, endReason: null });
  });

  it("changes nothing while GitHub is unavailable, and keeps a project too large to count", async () => {
    const { program, db, schema, eq } = await modules();
    const due = new Date(NOW.getTime() + 21 * DAY);
    github.unavailable = true;
    expect(await program.runOpenSourcePass({ now: due })).toBe(0);
    let row = await program.openSourceProgram(orgA);
    expect(row).toMatchObject({ status: "active", contributors: 130 });
    // Held for the lease, then due again.
    expect(row!.nextCheckAt.getTime()).toBe(due.getTime() + 60 * 60_000);

    github.unavailable = false;
    github.repositories = [{ ...qualifying, contributors: null, contributorListTooLarge: true }];
    const later = new Date(due.getTime() + 60 * 60_000);
    expect(await program.runOpenSourcePass({ now: later })).toBe(1);
    row = await program.openSourceProgram(orgA);
    expect(row).toMatchObject({ status: "active", contributors: null, endReason: null });

    // Back on the schedule the next case expects.
    await db
      .update(schema.openSourcePrograms)
      .set({ nextCheckAt: due })
      .where(eq(schema.openSourcePrograms.organizationId, orgA));
  });

  it("ends the plan when the grace runs out, and turns off only its own grant", async () => {
    const { program, db, schema } = await modules();
    // The platform had already made this organisation complimentary.
    expect(
      (
        await program.verifyOpenSource({
          organizationId: orgAdmin,
          userId: null,
          installationId: installAdmin,
          now: NOW,
        })
      ).kind,
    ).toBe("taken");
    // A second GitHub organisation for the admin-granted one.
    github.account = {
      id: githubAccount + 1,
      login: `other-${suffix}`,
      type: "Organization",
      suspended: false,
    };
    expect(
      (
        await program.verifyOpenSource({
          organizationId: orgAdmin,
          userId: null,
          installationId: installAdmin,
          now: NOW,
        })
      ).kind,
    ).toBe("granted");
    expect((await program.openSourceProgram(orgAdmin))!.grantedComplimentary).toBe(false);

    // Both installations disconnected in the app: the proof of control is gone.
    const { inArray } = await import("drizzle-orm");
    await db
      .update(schema.githubInstallations)
      .set({ deletedAt: NOW })
      .where(inArray(schema.githubInstallations.installationId, [installA, installAdmin]));

    let at = new Date(NOW.getTime() + 21 * DAY);
    await program.runOpenSourcePass({ now: at });
    expect((await program.openSourceProgram(orgA))!.status).toBe("ending");
    expect((await program.openSourceProgram(orgAdmin))!.status).toBe("ending");

    at = new Date(at.getTime() + 31 * DAY);
    await program.runOpenSourcePass({ now: at });
    expect(await program.openSourceProgram(orgA)).toMatchObject({
      status: "ended",
      grantedComplimentary: false,
    });
    expect((await program.openSourceProgram(orgA))!.endReason).toContain("no longer installed");
    expect(await complimentary(orgA)).toBe(false);
    expect((await program.openSourceProgram(orgAdmin))!.status).toBe("ended");
    expect(await complimentary(orgAdmin)).toBe(true);

    // An ended plan frees its GitHub organisation for someone else.
    github.account = {
      id: githubAccount,
      login: `acme-${suffix}`,
      type: "Organization",
      suspended: false,
    };
    expect(
      (
        await program.verifyOpenSource({
          organizationId: orgB,
          userId: null,
          installationId: installB,
          now: at,
        })
      ).kind,
    ).toBe("granted");
  });
});
