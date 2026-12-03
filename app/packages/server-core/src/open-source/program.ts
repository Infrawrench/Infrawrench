/**
 * Infrawrench for Open Source: granting, keeping and ending an
 * organisation's complimentary plan for a large open source project.
 *
 * - **Verifying** ({@link verifyOpenSource}) takes a GitHub App installation
 *   the organisation already connected (Settings > GitHub, whose setup
 *   callback proved the person who installed it can access it). An
 *   installation on a GitHub *organisation* can only be made or approved by
 *   its owners, which is the proof of control. GitHub is then asked for the
 *   organisation's most-starred public repositories and client-core's
 *   `rankOpenSourceRepositories` decides; one that clears every bar grants
 *   the plan.
 * - **Granting** is `organizations.complimentary`, which planAccess, CI and
 *   storage metering, AI spend and the forge already read, so nothing else
 *   needs to know about this program. The row records whether it turned the
 *   flag on (`granted_complimentary`), and ending only turns off its own.
 * - **Keeping** ({@link runOpenSourcePass}) asks GitHub again every
 *   `recheckDays`. A project that stops qualifying, or whose installation is
 *   gone, is `ending` for `graceDays` and then `ended`; qualifying again in
 *   the meantime puts it back. GitHub being unreachable changes nothing.
 */
import { and, asc, eq, inArray, isNull, lte, ne } from "drizzle-orm";
import {
  OPEN_SOURCE_PROGRAM,
  openSourceShortfallText,
  rankOpenSourceRepositories,
  type OpenSourceProgramStatus,
  type OpenSourceRepositoryResult,
} from "@infrawrench/client-core";

import { db } from "../db/client.js";
import { isUniqueViolation } from "../db/errors.js";
import { githubInstallations, openSourcePrograms, organizations } from "../db/schema.js";
import {
  GithubUnavailableError,
  installationAccount,
  organizationRepositories,
  type InstallationAccount,
} from "./github.js";

export { GithubUnavailableError } from "./github.js";

const DAY_MS = 24 * 60 * 60_000;
/** How long a claimed row is held before another pass may take it again. */
const CLAIM_LEASE_MS = 60 * 60_000;

export type OpenSourceProgramRow = typeof openSourcePrograms.$inferSelect;

/** The organisation's program, current or past, or null when it never had one. */
export async function openSourceProgram(
  organizationId: string,
): Promise<OpenSourceProgramRow | null> {
  const [row] = await db
    .select()
    .from(openSourcePrograms)
    .where(eq(openSourcePrograms.organizationId, organizationId))
    .limit(1);
  return row ?? null;
}

/** Whether the organisation holds a live open source plan (active or in its grace period). */
export function isLiveProgram(row: Pick<OpenSourceProgramRow, "status"> | null): boolean {
  return row !== null && row.status !== "ended";
}

/** The GitHub App installations the organisation has connected, the candidates to verify through. */
export async function connectedInstallations(
  organizationId: string,
): Promise<
  Array<{ installationId: number; accountLogin: string | null; accountType: string | null }>
> {
  return db
    .select({
      installationId: githubInstallations.installationId,
      accountLogin: githubInstallations.accountLogin,
      accountType: githubInstallations.accountType,
    })
    .from(githubInstallations)
    .where(
      and(
        eq(githubInstallations.organizationId, organizationId),
        isNull(githubInstallations.deletedAt),
      ),
    )
    .orderBy(asc(githubInstallations.createdAt));
}

export type VerifyOutcome =
  /** The installation is not one this organisation connected. */
  | { kind: "not_connected" }
  /** GitHub says the installation no longer exists. */
  | { kind: "uninstalled" }
  /** It is on a person's account, not an organisation. */
  | { kind: "not_organization"; login: string }
  /** Another Infrawrench organisation's live plan is backed by this GitHub organisation. */
  | { kind: "taken"; login: string }
  | {
      kind: "ineligible";
      login: string;
      repositories: OpenSourceRepositoryResult[];
    }
  | {
      kind: "granted";
      login: string;
      program: OpenSourceProgramRow;
      repositories: OpenSourceRepositoryResult[];
    };

/**
 * Checks a connected installation's GitHub organisation and grants the plan
 * when it qualifies. Throws {@link GithubUnavailableError} when GitHub cannot
 * be asked; nothing is written then.
 */
export async function verifyOpenSource(input: {
  organizationId: string;
  userId: string | null;
  installationId: number;
  now?: Date;
}): Promise<VerifyOutcome> {
  const { organizationId, installationId } = input;
  const now = input.now ?? new Date();
  const [connected] = await db
    .select({ id: githubInstallations.id })
    .from(githubInstallations)
    .where(
      and(
        eq(githubInstallations.organizationId, organizationId),
        eq(githubInstallations.installationId, installationId),
        isNull(githubInstallations.deletedAt),
      ),
    )
    .limit(1);
  if (!connected) return { kind: "not_connected" };

  const account = await installationAccount(installationId);
  if (!account || account.suspended) return { kind: "uninstalled" };
  if (account.type !== "Organization") return { kind: "not_organization", login: account.login };
  if (await heldElsewhere(account.id, organizationId)) {
    return { kind: "taken", login: account.login };
  }

  const repositories = rankOpenSourceRepositories(
    await organizationRepositories(installationId, account.login),
    now,
  );
  const best = repositories[0];
  if (!best || best.shortfalls.length > 0) {
    return { kind: "ineligible", login: account.login, repositories };
  }

  try {
    const program = await grant({
      organizationId,
      userId: input.userId,
      installationId,
      account,
      repository: best,
      now,
    });
    return { kind: "granted", login: account.login, program, repositories };
  } catch (err) {
    // Two organisations verifying the same GitHub organisation at once.
    if (isUniqueViolation(err)) return { kind: "taken", login: account.login };
    throw err;
  }
}

async function heldElsewhere(githubAccountId: number, organizationId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: openSourcePrograms.id })
    .from(openSourcePrograms)
    .where(
      and(
        eq(openSourcePrograms.githubAccountId, githubAccountId),
        ne(openSourcePrograms.status, "ended"),
        ne(openSourcePrograms.organizationId, organizationId),
      ),
    )
    .limit(1);
  return row !== undefined;
}

async function grant(input: {
  organizationId: string;
  userId: string | null;
  installationId: number;
  account: InstallationAccount;
  repository: OpenSourceRepositoryResult;
  now: Date;
}): Promise<OpenSourceProgramRow> {
  const { organizationId, account, repository, now } = input;
  return db.transaction(async (tx) => {
    const [org] = await tx
      .select({ complimentary: organizations.complimentary })
      .from(organizations)
      .where(eq(organizations.id, organizationId))
      .for("update");
    if (!org) throw new Error(`organisation ${organizationId} does not exist`);
    const [existing] = await tx
      .select({
        status: openSourcePrograms.status,
        grantedComplimentary: openSourcePrograms.grantedComplimentary,
      })
      .from(openSourcePrograms)
      .where(eq(openSourcePrograms.organizationId, organizationId));
    const turnOn = !org.complimentary;
    // A live program that turned the flag on still owns it; one that did not
    // (an admin's grant was already there) owns it only if it turns it on now.
    const granted =
      turnOn ||
      (existing !== undefined && existing.status !== "ended" && existing.grantedComplimentary);
    if (turnOn) {
      await tx
        .update(organizations)
        .set({ complimentary: true, updatedAt: now })
        .where(eq(organizations.id, organizationId));
    }
    const values = {
      status: "active" satisfies OpenSourceProgramStatus,
      installationId: input.installationId,
      githubAccountId: account.id,
      githubLogin: account.login,
      repositoryFullName: repository.fullName,
      stars: repository.stars,
      contributors: repository.contributors,
      license: repository.license ?? "",
      grantedComplimentary: granted,
      verifiedByUserId: input.userId,
      verifiedAt: now,
      checkedAt: now,
      nextCheckAt: new Date(now.getTime() + OPEN_SOURCE_PROGRAM.recheckDays * DAY_MS),
      endsAt: null,
      endReason: null,
      updatedAt: now,
    };
    const [row] = await tx
      .insert(openSourcePrograms)
      .values({ id: crypto.randomUUID(), organizationId, createdAt: now, ...values })
      .onConflictDoUpdate({ target: openSourcePrograms.organizationId, set: values })
      .returning();
    if (!row) throw new Error("the program row was not written");
    return row;
  });
}

/** Why a re-check did not qualify, as a sentence for the settings page. Pure. */
export function endReasonOf(
  outcome:
    | { kind: "uninstalled" }
    | { kind: "not_organization"; login: string }
    | { kind: "ineligible"; login: string; repositories: OpenSourceRepositoryResult[] },
): string {
  switch (outcome.kind) {
    case "uninstalled":
      return "The Infrawrench GitHub App is no longer installed on the GitHub organisation.";
    case "not_organization":
      return `${outcome.login} is no longer a GitHub organisation.`;
    case "ineligible": {
      const best = outcome.repositories[0];
      if (!best)
        return `${outcome.login} has no public repositories that are not forks or archived.`;
      return `No repository in ${outcome.login} qualifies. The closest, ${best.fullName}: ${best.shortfalls
        .map(openSourceShortfallText)
        .join(" ")}`;
    }
  }
}

/**
 * Claims up to `limit` live programs due a check and checks each. Never
 * throws; returns how many were checked.
 */
export async function runOpenSourcePass(
  options: { limit?: number; now?: Date } = {},
): Promise<number> {
  const now = options.now ?? new Date();
  let claimed: OpenSourceProgramRow[];
  try {
    const due = db
      .select({ id: openSourcePrograms.id })
      .from(openSourcePrograms)
      .where(and(ne(openSourcePrograms.status, "ended"), lte(openSourcePrograms.nextCheckAt, now)))
      .orderBy(asc(openSourcePrograms.nextCheckAt))
      .limit(options.limit ?? 10)
      .for("update", { skipLocked: true });
    claimed = await db
      .update(openSourcePrograms)
      .set({ nextCheckAt: new Date(now.getTime() + CLAIM_LEASE_MS) })
      .where(inArray(openSourcePrograms.id, due))
      .returning();
  } catch (err) {
    console.error("[open-source] claim failed:", err);
    return 0;
  }
  let checked = 0;
  for (const row of claimed) {
    try {
      await recheck(row, now);
      checked++;
    } catch (err) {
      // The lease runs out and a later pass tries again.
      if (err instanceof GithubUnavailableError) {
        console.warn(`[open-source] ${row.organizationId}: ${err.message}; will retry`);
      } else {
        console.error(`[open-source] checking ${row.organizationId} failed:`, err);
      }
    }
  }
  return checked;
}

/** One program's check: still qualifying, into its grace period, or ended. */
export async function recheck(row: OpenSourceProgramRow, now: Date): Promise<void> {
  const next = new Date(now.getTime() + OPEN_SOURCE_PROGRAM.recheckDays * DAY_MS);
  const outcome = await currentStanding(row, now);
  if (outcome.kind === "qualifies") {
    await db
      .update(openSourcePrograms)
      .set({
        status: "active",
        githubLogin: outcome.login,
        repositoryFullName: outcome.repository.fullName,
        stars: outcome.repository.stars,
        contributors: outcome.repository.contributors,
        license: outcome.repository.license ?? "",
        checkedAt: now,
        nextCheckAt: next,
        endsAt: null,
        endReason: null,
        updatedAt: now,
      })
      .where(eq(openSourcePrograms.id, row.id));
    return;
  }
  const reason = endReasonOf(outcome);
  const endsAt =
    row.status === "ending" && row.endsAt
      ? row.endsAt
      : new Date(now.getTime() + OPEN_SOURCE_PROGRAM.graceDays * DAY_MS);
  if (endsAt.getTime() > now.getTime()) {
    await db
      .update(openSourcePrograms)
      .set({
        status: "ending",
        endsAt,
        endReason: reason,
        checkedAt: now,
        nextCheckAt: next,
        updatedAt: now,
      })
      .where(eq(openSourcePrograms.id, row.id));
    if (row.status === "active") {
      console.log(
        `[open-source] ${row.organizationId}'s plan ends ${endsAt.toISOString()}: ${reason}`,
      );
    }
    return;
  }
  await end(row, reason, now);
}

type Standing =
  | { kind: "qualifies"; login: string; repository: OpenSourceRepositoryResult }
  | { kind: "uninstalled" }
  | { kind: "not_organization"; login: string }
  | { kind: "ineligible"; login: string; repositories: OpenSourceRepositoryResult[] };

async function currentStanding(row: OpenSourceProgramRow, now: Date): Promise<Standing> {
  // Disconnected in the app counts as uninstalled: the organisation gave up
  // the proof of control the plan rests on.
  const [connected] = await db
    .select({ id: githubInstallations.id })
    .from(githubInstallations)
    .where(
      and(
        eq(githubInstallations.organizationId, row.organizationId),
        eq(githubInstallations.installationId, row.installationId),
        isNull(githubInstallations.deletedAt),
      ),
    )
    .limit(1);
  if (!connected) return { kind: "uninstalled" };
  const account = await installationAccount(row.installationId);
  if (!account || account.suspended || account.id !== row.githubAccountId) {
    return { kind: "uninstalled" };
  }
  if (account.type !== "Organization") return { kind: "not_organization", login: account.login };
  const repositories = rankOpenSourceRepositories(
    await organizationRepositories(row.installationId, account.login),
    now,
  );
  const best = repositories[0];
  if (best && best.shortfalls.length === 0) {
    return { kind: "qualifies", login: account.login, repository: best };
  }
  return { kind: "ineligible", login: account.login, repositories };
}

/** Ends a program and takes back the complimentary flag if it was the one that set it. */
async function end(row: OpenSourceProgramRow, reason: string, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(openSourcePrograms)
      .set({
        status: "ended",
        endsAt: now,
        endReason: reason,
        checkedAt: now,
        grantedComplimentary: false,
        updatedAt: now,
      })
      .where(eq(openSourcePrograms.id, row.id));
    if (row.grantedComplimentary) {
      await tx
        .update(organizations)
        .set({ complimentary: false, updatedAt: now })
        .where(eq(organizations.id, row.organizationId));
    }
  });
  console.log(`[open-source] ${row.organizationId}'s plan ended: ${reason}`);
}
