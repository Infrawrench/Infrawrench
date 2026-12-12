/**
 * Claimable temporary organisations and temporary user accounts (`ombud.io/auth.md`).
 *
 * Both kinds create real Postgres rows so the entire forge (REST API, Git
 * smart HTTP, branch pages, Infrawrench CI) works with zero special-casing,
 * while keeping anonymous callers safely isolated:
 * - Zero AI spend (`chatMonthlyCapMicros = 0`) until a human claims the account.
 * - Free-tier limits (unlimited public repos, 10 private repos / 2 GiB for orgs,
 *   5 private repos / 1 GiB for users, 100 vCPU-min/month free CI).
 * - Non-OG slugs only (7+ characters).
 * - Fleet-wide per-IP and global hourly rate limits in Postgres.
 * - Automatic 7-day expiry pruned by the Worker's hourly cron (destroying R2/DO
 *   repository storage before deleting the temporary rows).
 */
import { and, count, desc, eq, gt, gte, isNull, lte } from "drizzle-orm";
import {
  FORGE_LIMITS,
  FREE_CI_VCPU_MINUTES_PER_MONTH,
  NAME_MAX_LENGTH,
  ORG_SHORT_NAME_PLAN_REQUIRED,
  SHORT_USERNAME_MAX_LENGTH,
  SHORT_USERNAME_PAYMENT_REQUIRED,
  nameProblemMessage,
  namespaceSlugProblem,
  suggestSlug,
} from "@infrawrench/git-contract";
import {
  ciGitRepositories,
  ciRuns,
  ciSchedules,
  gitAccessTokens,
  gitNamespaces,
  gitRepositories,
  gitTemporaryAccounts,
  gitUsers,
  organizationMembers,
  organizations,
  users,
} from "@infrawrench/server-core/db/schema";
import { planAccess } from "@infrawrench/server-core/entitlements";
import { gitUsernameHeld, gitUsernameReserved } from "@infrawrench/server-core/git/short-usernames";
import {
  ensureSystemRoles,
  getSystemRole,
} from "@infrawrench/server-core/permissions/system-role-rows";
import { randomBytes, sha256Hex } from "../auth/encoding";
import { mintAccessToken } from "../auth/tokens";
import { type Env } from "../env";
import { describeError } from "../http/log";
import { type RepoReaderFactory, repoReaderFor } from "../repo/select";
import { db, isUniqueViolation, newId } from "./client";
import { getNamespaceForOrganization, getNamespaceForUser, isSlugTaken } from "./namespaces";

export const TEMP_USER_PREFIX = "temp_git_";

/** Whether `userId` belongs to a synthetic temporary migration account. */
export const isTemporaryUserId = (userId: string): boolean => userId.startsWith(TEMP_USER_PREFIX);

export const TEMPORARY_ACCOUNT_TTL_DAYS = 7;
export const TEMPORARY_ACCOUNT_TTL_MS = TEMPORARY_ACCOUNT_TTL_DAYS * 24 * 60 * 60 * 1000;
export const TEMPORARY_CREATIONS_PER_IP_PER_HOUR = 10;
export const TEMPORARY_CREATIONS_GLOBAL_PER_HOUR = 500;

const CLAIM_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ0123456789";
const CLAIM_CODE_LENGTH = 8;
const SLUG_SUFFIX_ALPHABET = "abcdefghjkmnpqrstvwxyz0123456789";
const MAX_DISPLAY_NAME_LENGTH = 100;
const MIN_FREE_SLUG_LENGTH = SHORT_USERNAME_MAX_LENGTH + 1;

/** Mint an 8-character high-entropy claim code (~1.1e12 space), rejection-free on 32 symbols. */
export const mintTemporaryClaimCode = (): string => {
  const bytes = randomBytes(CLAIM_CODE_LENGTH);
  let out = "";
  for (let i = 0; i < CLAIM_CODE_LENGTH; i++) {
    out += CLAIM_CODE_ALPHABET[bytes[i]! & 31]!;
  }
  return out;
};

/** Format an 8-char code as `XXXX-XXXX`. */
export const formatTemporaryClaimCode = (code: string): string =>
  `${code.slice(0, 4)}-${code.slice(4)}`;

/** Normalize user input (`k7mp-2q9x` -> `K7MP2Q9X`), or null when malformed. */
export const normalizeTemporaryClaimCode = (input: string): string | null => {
  const cleaned = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (cleaned.length !== CLAIM_CODE_LENGTH) return null;
  for (const ch of cleaned) {
    if (!CLAIM_CODE_ALPHABET.includes(ch)) return null;
  }
  return cleaned;
};

const hashClaimCode = (normalizedCode: string): Promise<string> =>
  sha256Hex(`ombud:temp-claim:${normalizedCode}`);

const randomSlugSuffix = (length = 6): string => {
  const bytes = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += SLUG_SUFFIX_ALPHABET[bytes[i]! & 31]!;
  }
  return out;
};

export class TemporaryAccountError extends Error {
  constructor(
    readonly status: 400 | 402 | 404 | 409 | 429,
    readonly code:
      | "name_invalid"
      | "username_invalid"
      | "username_reserved"
      | "namespace_taken"
      | "username_taken"
      | "plan_required"
      | "username_payment_required"
      | "code_invalid"
      | "rate_limited",
    message: string,
  ) {
    super(message);
    this.name = "TemporaryAccountError";
  }
}

const assertCreationRateLimit = async (ip: string | null, now: Date): Promise<void> => {
  const since = new Date(now.getTime() - 60 * 60 * 1000);
  const [global] = await db
    .select({ n: count() })
    .from(gitTemporaryAccounts)
    .where(gte(gitTemporaryAccounts.createdAt, since));
  if ((global?.n ?? 0) >= TEMPORARY_CREATIONS_GLOBAL_PER_HOUR) {
    throw new TemporaryAccountError(
      429,
      "rate_limited",
      "Temporary account creation is temporarily paused. Please try again later.",
    );
  }
  if (!ip) return;
  const [perIp] = await db
    .select({ n: count() })
    .from(gitTemporaryAccounts)
    .where(
      and(eq(gitTemporaryAccounts.createdFromIp, ip), gte(gitTemporaryAccounts.createdAt, since)),
    );
  if ((perIp?.n ?? 0) >= TEMPORARY_CREATIONS_PER_IP_PER_HOUR) {
    throw new TemporaryAccountError(
      429,
      "rate_limited",
      `At most ${TEMPORARY_CREATIONS_PER_IP_PER_HOUR} temporary accounts or organisations can be created per hour from one address.`,
    );
  }
};

/**
 * Validate an explicitly requested non-OG slug for a temporary org or user.
 */
const validateRequestedSlug = async (slug: string, kind: "org" | "user"): Promise<string> => {
  const problem = namespaceSlugProblem(slug);
  if (problem !== null) {
    throw new TemporaryAccountError(
      400,
      problem === "reserved"
        ? "username_reserved"
        : kind === "org"
          ? "name_invalid"
          : "username_invalid",
      nameProblemMessage(problem, NAME_MAX_LENGTH),
    );
  }
  if (slug.length < MIN_FREE_SLUG_LENGTH) {
    throw kind === "org"
      ? new TemporaryAccountError(402, "plan_required", ORG_SHORT_NAME_PLAN_REQUIRED)
      : new TemporaryAccountError(
          402,
          "username_payment_required",
          SHORT_USERNAME_PAYMENT_REQUIRED,
        );
  }
  if (await isSlugTaken(slug)) {
    throw new TemporaryAccountError(
      409,
      kind === "org" ? "namespace_taken" : "username_taken",
      kind === "org" ? "That name is taken" : "That username is taken",
    );
  }
  return slug;
};

/**
 * Generate a guaranteed-valid, non-OG (7+ chars), available slug from an optional
 * display name hint.
 */
const generateAvailableSlug = async (
  hint: string | undefined,
  fallbackPrefix: string,
): Promise<string> => {
  const rawBase = hint ? suggestSlug(hint).toLowerCase() : "";
  const base = rawBase.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "").slice(0, NAME_MAX_LENGTH - 8);
  const stem = base.length > 0 ? base : fallbackPrefix;

  for (let attempt = 0; attempt < 8; attempt++) {
    const suffix = randomSlugSuffix(6);
    const candidate = `${stem}-${suffix}`.slice(0, NAME_MAX_LENGTH);
    if (
      candidate.length >= MIN_FREE_SLUG_LENGTH &&
      namespaceSlugProblem(candidate) === null &&
      !(await isSlugTaken(candidate))
    ) {
      return candidate;
    }
  }
  return `${fallbackPrefix}-${randomSlugSuffix(10)}`;
};

const cleanDisplayName = (input: string | undefined, fallback: string): string => {
  const trimmed = (input ?? "").trim().replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
  if (trimmed === "") return fallback;
  return trimmed.slice(0, MAX_DISPLAY_NAME_LENGTH);
};

export interface CreatedTemporaryAccount {
  readonly id: string;
  readonly kind: "org" | "user";
  readonly namespace: string;
  readonly username: string | null;
  readonly organizationId: string;
  readonly displayName: string;
  readonly token: string;
  readonly gitUsername: string;
  readonly claimCode: string;
  readonly expiresAt: Date;
  readonly ciEnabled: true;
  readonly limits: {
    readonly publicRepositories: "unlimited";
    readonly privateRepositories: number;
    readonly privateStorageBytes: number;
    readonly ciFreeVcpuMinutesPerMonth: number;
  };
}

export const createTemporaryOrg = async (input: {
  readonly name?: string | undefined;
  readonly slug?: string | undefined;
  readonly ip?: string | null | undefined;
  readonly now?: Date | undefined;
}): Promise<CreatedTemporaryAccount> => {
  const now = input.now ?? new Date();
  await assertCreationRateLimit(input.ip ?? null, now);

  const displayName = cleanDisplayName(input.name, "Temporary organisation");
  const slug =
    input.slug !== undefined && input.slug.trim() !== ""
      ? await validateRequestedSlug(input.slug.trim(), "org")
      : await generateAvailableSlug(input.name, "temp-org");

  const id = newId();
  const organizationId = newId();
  const userId = `${TEMP_USER_PREFIX}${id}`;
  const namespaceId = newId();
  const tokenId = newId();
  const expiresAt = new Date(now.getTime() + TEMPORARY_ACCOUNT_TTL_MS);
  const rawCode = mintTemporaryClaimCode();
  const claimCodeHash = await hashClaimCode(rawCode);
  const token = await mintAccessToken();

  try {
    await db.transaction(async (tx) => {
      if (await gitUsernameReserved(slug, tx)) {
        throw new TemporaryAccountError(409, "namespace_taken", "That name is taken");
      }
      await tx.insert(organizations).values({
        id: organizationId,
        displayName,
        chatMonthlyCapMicros: 0,
      });
      await tx.insert(users).values({
        id: userId,
        email: `temp-${id}@temporary.ombud.io`,
        displayName: `${displayName} (migration agent)`,
      });
      await tx.insert(gitUsers).values({
        userId,
        onboardedAt: now,
      });
      await tx.insert(gitNamespaces).values({
        id: namespaceId,
        slug,
        slugLower: slug.toLowerCase(),
        kind: "org",
        organizationId,
        displayName,
        claimedByUserId: userId,
        defaultVisibility: "private",
      });
      await tx.insert(gitAccessTokens).values({
        id: tokenId,
        userId,
        name: "Temporary migration token",
        prefix: token.prefix,
        hashedToken: token.hash,
        scopes: ["repo:read", "repo:write"],
        expiresAt,
      });
      await tx.insert(gitTemporaryAccounts).values({
        id,
        kind: "org",
        userId,
        organizationId,
        namespaceId,
        tokenId,
        claimCodeHash,
        createdFromIp: input.ip ?? null,
        expiresAt,
      });
    });
  } catch (error) {
    if (error instanceof TemporaryAccountError) throw error;
    if (isUniqueViolation(error)) {
      throw new TemporaryAccountError(409, "namespace_taken", "That name is taken");
    }
    throw error;
  }

  await ensureSystemRoles(organizationId);
  const ownerRole = await getSystemRole(organizationId, "owner");
  await db
    .insert(organizationMembers)
    .values({
      id: newId(),
      userId,
      organizationId,
      role: "owner",
      roleId: ownerRole.id,
    })
    .onConflictDoNothing();

  return {
    id,
    kind: "org",
    namespace: slug,
    username: null,
    organizationId,
    displayName,
    token: token.secret,
    gitUsername: slug,
    claimCode: formatTemporaryClaimCode(rawCode),
    expiresAt,
    ciEnabled: true,
    limits: {
      publicRepositories: "unlimited",
      privateRepositories: FORGE_LIMITS.free.privateRepositories ?? 10,
      privateStorageBytes: FORGE_LIMITS.free.privateStorageBytes,
      ciFreeVcpuMinutesPerMonth: FREE_CI_VCPU_MINUTES_PER_MONTH,
    },
  };
};

export const createTemporaryUser = async (input: {
  readonly username?: string | undefined;
  readonly displayName?: string | undefined;
  readonly ip?: string | null | undefined;
  readonly now?: Date | undefined;
}): Promise<CreatedTemporaryAccount> => {
  const now = input.now ?? new Date();
  await assertCreationRateLimit(input.ip ?? null, now);

  const slug =
    input.username !== undefined && input.username.trim() !== ""
      ? await validateRequestedSlug(input.username.trim(), "user")
      : await generateAvailableSlug(input.displayName, "temp-user");
  const displayName = cleanDisplayName(input.displayName, slug);

  const id = newId();
  const organizationId = newId();
  const userId = `${TEMP_USER_PREFIX}${id}`;
  const namespaceId = newId();
  const tokenId = newId();
  const expiresAt = new Date(now.getTime() + TEMPORARY_ACCOUNT_TTL_MS);
  const rawCode = mintTemporaryClaimCode();
  const claimCodeHash = await hashClaimCode(rawCode);
  const token = await mintAccessToken();

  try {
    await db.transaction(async (tx) => {
      if (await gitUsernameReserved(slug, tx)) {
        throw new TemporaryAccountError(409, "username_taken", "That username is taken");
      }
      await tx.insert(organizations).values({
        id: organizationId,
        displayName: `${displayName} (personal CI)`,
        chatMonthlyCapMicros: 0,
      });
      await tx.insert(users).values({
        id: userId,
        email: `temp-${id}@temporary.ombud.io`,
        displayName,
      });
      await tx.insert(gitUsers).values({
        userId,
        onboardedAt: now,
      });
      await tx.insert(gitNamespaces).values({
        id: namespaceId,
        slug,
        slugLower: slug.toLowerCase(),
        kind: "user",
        userId,
        displayName,
        claimedByUserId: userId,
        workspaceOrganizationId: organizationId,
        defaultVisibility: "private",
      });
      await tx.insert(gitAccessTokens).values({
        id: tokenId,
        userId,
        name: "Temporary migration token",
        prefix: token.prefix,
        hashedToken: token.hash,
        scopes: ["repo:read", "repo:write"],
        expiresAt,
      });
      await tx.insert(gitTemporaryAccounts).values({
        id,
        kind: "user",
        userId,
        organizationId,
        namespaceId,
        tokenId,
        claimCodeHash,
        createdFromIp: input.ip ?? null,
        expiresAt,
      });
    });
  } catch (error) {
    if (error instanceof TemporaryAccountError) throw error;
    if (isUniqueViolation(error)) {
      throw new TemporaryAccountError(409, "username_taken", "That username is taken");
    }
    throw error;
  }

  await ensureSystemRoles(organizationId);
  const ownerRole = await getSystemRole(organizationId, "owner");
  await db
    .insert(organizationMembers)
    .values({
      id: newId(),
      userId,
      organizationId,
      role: "owner",
      roleId: ownerRole.id,
    })
    .onConflictDoNothing();

  return {
    id,
    kind: "user",
    namespace: slug,
    username: slug,
    organizationId,
    displayName,
    token: token.secret,
    gitUsername: slug,
    claimCode: formatTemporaryClaimCode(rawCode),
    expiresAt,
    ciEnabled: true,
    limits: {
      publicRepositories: "unlimited",
      privateRepositories: FORGE_LIMITS.personal.privateRepositories ?? 5,
      privateStorageBytes: FORGE_LIMITS.personal.privateStorageBytes,
      ciFreeVcpuMinutesPerMonth: FREE_CI_VCPU_MINUTES_PER_MONTH,
    },
  };
};

export const getTemporaryStatusByUserId = async (userId: string) => {
  const [row] = await db
    .select({
      id: gitTemporaryAccounts.id,
      kind: gitTemporaryAccounts.kind,
      namespace: gitNamespaces.slug,
      claimedAt: gitTemporaryAccounts.claimedAt,
      expiresAt: gitTemporaryAccounts.expiresAt,
    })
    .from(gitTemporaryAccounts)
    .innerJoin(gitNamespaces, eq(gitNamespaces.id, gitTemporaryAccounts.namespaceId))
    .where(eq(gitTemporaryAccounts.userId, userId))
    .limit(1);
  return row ?? null;
};

export interface TemporaryClaimPreview {
  readonly id: string;
  readonly kind: "org" | "user";
  readonly namespace: string;
  readonly displayName: string | null;
  readonly expiresAt: Date;
  readonly repositoryCount: number;
  readonly repositories: ReadonlyArray<{
    readonly name: string;
    readonly visibility: "public" | "private";
  }>;
  readonly claimerHasUsername: boolean;
  readonly claimerUsername: string | null;
}

export const lookupTemporaryClaim = async (
  rawCode: string,
  claimerUserId: string,
  now: Date = new Date(),
): Promise<TemporaryClaimPreview | null> => {
  const normalized = normalizeTemporaryClaimCode(rawCode);
  if (!normalized) return null;
  const codeHash = await hashClaimCode(normalized);

  const [row] = await db
    .select({
      id: gitTemporaryAccounts.id,
      kind: gitTemporaryAccounts.kind,
      namespaceId: gitTemporaryAccounts.namespaceId,
      expiresAt: gitTemporaryAccounts.expiresAt,
      claimedAt: gitTemporaryAccounts.claimedAt,
      slug: gitNamespaces.slug,
      displayName: gitNamespaces.displayName,
    })
    .from(gitTemporaryAccounts)
    .innerJoin(gitNamespaces, eq(gitNamespaces.id, gitTemporaryAccounts.namespaceId))
    .where(eq(gitTemporaryAccounts.claimCodeHash, codeHash))
    .limit(1);

  if (!row || row.claimedAt !== null || row.expiresAt.getTime() <= now.getTime()) return null;

  const [repoCountRow, previewRepos, claimerNs] = await Promise.all([
    db
      .select({ n: count() })
      .from(gitRepositories)
      .where(eq(gitRepositories.namespaceId, row.namespaceId)),
    db
      .select({ name: gitRepositories.name, visibility: gitRepositories.visibility })
      .from(gitRepositories)
      .where(eq(gitRepositories.namespaceId, row.namespaceId))
      .orderBy(desc(gitRepositories.updatedAt))
      .limit(10),
    getNamespaceForUser(claimerUserId),
  ]);

  return {
    id: row.id,
    kind: row.kind,
    namespace: row.slug,
    displayName: row.displayName,
    expiresAt: row.expiresAt,
    repositoryCount: Number(repoCountRow[0]?.n ?? 0),
    repositories: previewRepos,
    claimerHasUsername: claimerNs !== null,
    claimerUsername: claimerNs?.slug ?? null,
  };
};

export interface ClaimTemporaryOutcome {
  readonly kind: "org" | "user";
  readonly namespace: string;
  readonly organizationId: string | null;
  readonly merged: boolean;
  readonly mergedIntoExistingUser: boolean;
  readonly repositoriesMoved: number;
  readonly renamedRepositories: ReadonlyArray<{ readonly from: string; readonly to: string }>;
}

const pickNonCollidingRepoName = (base: string, existingLower: Set<string>): string => {
  if (!existingLower.has(base.toLowerCase())) {
    existingLower.add(base.toLowerCase());
    return base;
  }
  const stem = base.slice(0, 85);
  for (let i = 1; i < 1000; i++) {
    const candidate = i === 1 ? `${stem}-migrated` : `${stem}-migrated-${i}`;
    if (!existingLower.has(candidate.toLowerCase())) {
      existingLower.add(candidate.toLowerCase());
      return candidate;
    }
  }
  const fallback = `${stem}-${randomSlugSuffix(6)}`;
  existingLower.add(fallback.toLowerCase());
  return fallback;
};

export const claimTemporaryAccount = async (input: {
  readonly code: string;
  readonly claimerUserId: string;
  readonly newSlug?: string | undefined;
  readonly targetKind?: "new" | "user" | "org" | undefined;
  readonly targetOrganizationId?: string | undefined;
  readonly now?: Date | undefined;
}): Promise<ClaimTemporaryOutcome> => {
  const now = input.now ?? new Date();
  const normalized = normalizeTemporaryClaimCode(input.code);
  if (!normalized) {
    throw new TemporaryAccountError(404, "code_invalid", "That claim code is invalid or expired");
  }
  const codeHash = await hashClaimCode(normalized);

  const [preliminary] = await db
    .select({
      id: gitTemporaryAccounts.id,
      kind: gitTemporaryAccounts.kind,
      userId: gitTemporaryAccounts.userId,
      organizationId: gitTemporaryAccounts.organizationId,
      namespaceId: gitTemporaryAccounts.namespaceId,
      tokenId: gitTemporaryAccounts.tokenId,
      expiresAt: gitTemporaryAccounts.expiresAt,
      claimedAt: gitTemporaryAccounts.claimedAt,
    })
    .from(gitTemporaryAccounts)
    .where(eq(gitTemporaryAccounts.claimCodeHash, codeHash))
    .limit(1);

  if (
    !preliminary ||
    preliminary.claimedAt !== null ||
    preliminary.expiresAt.getTime() <= now.getTime()
  ) {
    throw new TemporaryAccountError(404, "code_invalid", "That claim code is invalid or expired");
  }

  const existingClaimerNs = await getNamespaceForUser(input.claimerUserId);
  const effectiveTarget: "new" | "user" | "org" =
    input.targetKind ??
    (preliminary.kind === "org" ? "new" : existingClaimerNs !== null ? "user" : "new");

  if (effectiveTarget === "user" && existingClaimerNs === null) {
    throw new TemporaryAccountError(
      400,
      "username_invalid",
      "Choose a personal username first before merging into your personal account",
    );
  }
  if (effectiveTarget === "new" && preliminary.kind === "user" && existingClaimerNs !== null) {
    throw new TemporaryAccountError(
      409,
      "username_taken",
      "You already have a personal username; merge into your account or an organisation instead",
    );
  }

  let targetOrgNs: Awaited<ReturnType<typeof getNamespaceForOrganization>> = null;
  if (effectiveTarget === "org") {
    if (!input.targetOrganizationId) {
      throw new TemporaryAccountError(400, "name_invalid", "Choose an organisation to merge into");
    }
    targetOrgNs = await getNamespaceForOrganization(input.targetOrganizationId);
    if (!targetOrgNs) {
      throw new TemporaryAccountError(
        400,
        "name_invalid",
        "That organisation does not have an ombud.io name yet",
      );
    }
  }

  // Enforce private repository limits before merging into an existing user or free org.
  if (effectiveTarget === "user" || effectiveTarget === "org") {
    const [movingPrivateRow] = await db
      .select({ n: count() })
      .from(gitRepositories)
      .where(
        and(
          eq(gitRepositories.namespaceId, preliminary.namespaceId),
          eq(gitRepositories.visibility, "private"),
        ),
      );
    const movingPrivate = Number(movingPrivateRow?.n ?? 0);
    if (movingPrivate > 0) {
      if (effectiveTarget === "user" && existingClaimerNs) {
        const limit = FORGE_LIMITS.personal.privateRepositories;
        if (limit !== null) {
          const [existingPrivateRow] = await db
            .select({ n: count() })
            .from(gitRepositories)
            .where(
              and(
                eq(gitRepositories.namespaceId, existingClaimerNs.id),
                eq(gitRepositories.visibility, "private"),
              ),
            );
          if (Number(existingPrivateRow?.n ?? 0) + movingPrivate > limit) {
            throw new TemporaryAccountError(
              402,
              "plan_required",
              `Your personal account holds up to ${limit} private repositories. Keep this as a separate organisation or merge into an organisation with room instead.`,
            );
          }
        }
      } else if (effectiveTarget === "org" && targetOrgNs && input.targetOrganizationId) {
        const { paid } = await planAccess(input.targetOrganizationId);
        const limit = paid
          ? FORGE_LIMITS.paid.privateRepositories
          : FORGE_LIMITS.free.privateRepositories;
        if (limit !== null) {
          const [existingPrivateRow] = await db
            .select({ n: count() })
            .from(gitRepositories)
            .where(
              and(
                eq(gitRepositories.namespaceId, targetOrgNs.id),
                eq(gitRepositories.visibility, "private"),
              ),
            );
          if (Number(existingPrivateRow?.n ?? 0) + movingPrivate > limit) {
            throw new TemporaryAccountError(
              402,
              "plan_required",
              `That organisation's free plan holds up to ${limit} private repositories. Upgrade it to Pro or keep this as a separate organisation.`,
            );
          }
        }
      }
    }
  }

  // Validate optional newSlug before entering the claim transaction (only when keeping as new).
  const trimmedNewSlug = input.newSlug?.trim();
  const wantsRename =
    effectiveTarget === "new" && trimmedNewSlug !== undefined && trimmedNewSlug !== "";
  if (wantsRename) {
    const problem = namespaceSlugProblem(trimmedNewSlug);
    if (problem !== null) {
      throw new TemporaryAccountError(
        400,
        problem === "reserved"
          ? "username_reserved"
          : preliminary.kind === "org"
            ? "name_invalid"
            : "username_invalid",
        nameProblemMessage(problem, NAME_MAX_LENGTH),
      );
    }
    if (trimmedNewSlug.length < MIN_FREE_SLUG_LENGTH) {
      throw preliminary.kind === "org"
        ? new TemporaryAccountError(402, "plan_required", ORG_SHORT_NAME_PLAN_REQUIRED)
        : new TemporaryAccountError(
            402,
            "username_payment_required",
            SHORT_USERNAME_PAYMENT_REQUIRED,
          );
    }
    if (await gitUsernameHeld(trimmedNewSlug, input.claimerUserId)) {
      throw new TemporaryAccountError(
        409,
        preliminary.kind === "org" ? "namespace_taken" : "username_taken",
        preliminary.kind === "org" ? "That name is taken" : "That username is taken",
      );
    }
  }

  // Ensure owner role exists before the transaction.
  await ensureSystemRoles(preliminary.organizationId);
  const ownerRole = await getSystemRole(preliminary.organizationId, "owner");

  try {
    return await db.transaction(async (tx): Promise<ClaimTemporaryOutcome> => {
      // Atomic claim guard: only one concurrent caller can win.
      const [claimed] = await tx
        .update(gitTemporaryAccounts)
        .set({ claimedByUserId: input.claimerUserId, claimedAt: now })
        .where(
          and(
            eq(gitTemporaryAccounts.id, preliminary.id),
            isNull(gitTemporaryAccounts.claimedAt),
            gt(gitTemporaryAccounts.expiresAt, now),
          ),
        )
        .returning();

      if (!claimed) {
        throw new TemporaryAccountError(
          404,
          "code_invalid",
          "That claim code has already been used or expired",
        );
      }

      const [tempNs] = await tx
        .select()
        .from(gitNamespaces)
        .where(eq(gitNamespaces.id, claimed.namespaceId))
        .limit(1);
      if (!tempNs) {
        throw new TemporaryAccountError(
          404,
          "code_invalid",
          "The temporary namespace no longer exists",
        );
      }

      // Revoke the temporary migration token immediately on claim.
      if (claimed.tokenId !== null) {
        await tx
          .update(gitAccessTokens)
          .set({ revokedAt: now })
          .where(and(eq(gitAccessTokens.id, claimed.tokenId), isNull(gitAccessTokens.revokedAt)));
      }

      // Path 1: Keep temporary organisation as a new free-tier organisation.
      if (effectiveTarget === "new" && claimed.kind === "org") {
        let finalSlug = tempNs.slug;
        if (wantsRename && trimmedNewSlug && trimmedNewSlug !== tempNs.slug) {
          if (await gitUsernameReserved(trimmedNewSlug, tx)) {
            throw new TemporaryAccountError(409, "namespace_taken", "That name is taken");
          }
          await tx
            .update(gitNamespaces)
            .set({
              slug: trimmedNewSlug,
              slugLower: trimmedNewSlug.toLowerCase(),
              claimedByUserId: input.claimerUserId,
              renamedAt: now,
              updatedAt: now,
            })
            .where(eq(gitNamespaces.id, tempNs.id));
          finalSlug = trimmedNewSlug;
        } else {
          await tx
            .update(gitNamespaces)
            .set({ claimedByUserId: input.claimerUserId, updatedAt: now })
            .where(eq(gitNamespaces.id, tempNs.id));
        }

        await tx
          .insert(organizationMembers)
          .values({
            id: newId(),
            userId: input.claimerUserId,
            organizationId: claimed.organizationId,
            role: "owner",
            roleId: ownerRole.id,
          })
          .onConflictDoNothing();

        // Remove synthetic temp agent so the human is the sole member (1 free seat).
        await tx
          .delete(organizationMembers)
          .where(
            and(
              eq(organizationMembers.userId, claimed.userId),
              eq(organizationMembers.organizationId, claimed.organizationId),
            ),
          );

        await tx
          .update(organizations)
          .set({
            claimedAt: now,
            chatMonthlyCapMicros: null,
            updatedAt: now,
          })
          .where(eq(organizations.id, claimed.organizationId));

        return {
          kind: "org",
          namespace: finalSlug,
          organizationId: claimed.organizationId,
          merged: false,
          mergedIntoExistingUser: false,
          repositoriesMoved: 0,
          renamedRepositories: [],
        };
      }

      // Path 2: Adopt temporary user directly as claimer's personal namespace.
      if (effectiveTarget === "new" && claimed.kind === "user") {
        let finalSlug = tempNs.slug;
        const slugUpdate =
          wantsRename && trimmedNewSlug && trimmedNewSlug !== tempNs.slug
            ? {
                slug: trimmedNewSlug,
                slugLower: trimmedNewSlug.toLowerCase(),
                renamedAt: now,
              }
            : {};
        if (wantsRename && trimmedNewSlug && trimmedNewSlug !== tempNs.slug) {
          if (await gitUsernameReserved(trimmedNewSlug, tx)) {
            throw new TemporaryAccountError(409, "username_taken", "That username is taken");
          }
          finalSlug = trimmedNewSlug;
        }

        await tx
          .update(gitNamespaces)
          .set({
            ...slugUpdate,
            userId: input.claimerUserId,
            claimedByUserId: input.claimerUserId,
            updatedAt: now,
          })
          .where(eq(gitNamespaces.id, tempNs.id));

        await tx
          .update(gitRepositories)
          .set({ createdByUserId: input.claimerUserId, updatedAt: now })
          .where(
            and(
              eq(gitRepositories.namespaceId, tempNs.id),
              eq(gitRepositories.createdByUserId, claimed.userId),
            ),
          );

        await tx
          .insert(gitUsers)
          .values({ userId: input.claimerUserId, onboardedAt: now })
          .onConflictDoUpdate({
            target: gitUsers.userId,
            set: { onboardedAt: now, suggestedSlug: null, updatedAt: now },
          });

        // Transfer the personal CI workspace org to the claimer so CI keeps working.
        await tx
          .insert(organizationMembers)
          .values({
            id: newId(),
            userId: input.claimerUserId,
            organizationId: claimed.organizationId,
            role: "owner",
            roleId: ownerRole.id,
          })
          .onConflictDoNothing();

        await tx
          .delete(organizationMembers)
          .where(
            and(
              eq(organizationMembers.userId, claimed.userId),
              eq(organizationMembers.organizationId, claimed.organizationId),
            ),
          );

        await tx
          .update(organizations)
          .set({
            claimedAt: now,
            chatMonthlyCapMicros: null,
            updatedAt: now,
          })
          .where(eq(organizations.id, claimed.organizationId));

        return {
          kind: "user",
          namespace: finalSlug,
          organizationId: claimed.organizationId,
          merged: false,
          mergedIntoExistingUser: false,
          repositoriesMoved: 0,
          renamedRepositories: [],
        };
      }

      // Path 3 & 4: Merge any temporary org or temporary user into an existing
      // personal user namespace or an existing organisation namespace.
      const destinationNs =
        effectiveTarget === "org"
          ? (
              await tx
                .select()
                .from(gitNamespaces)
                .where(eq(gitNamespaces.organizationId, input.targetOrganizationId!))
                .limit(1)
            )[0]
          : (
              await tx
                .select()
                .from(gitNamespaces)
                .where(eq(gitNamespaces.userId, input.claimerUserId))
                .limit(1)
            )[0];

      if (!destinationNs) {
        throw new TemporaryAccountError(
          400,
          "name_invalid",
          "The destination account or organisation no longer exists",
        );
      }

      // Determine the CI organization for merged repositories.
      let destinationOrgId: string | null =
        effectiveTarget === "org"
          ? input.targetOrganizationId!
          : destinationNs.workspaceOrganizationId;
      let keepTempOrg = false;

      if (effectiveTarget === "user" && destinationOrgId === null) {
        // Attach the temporary account's free CI org as the claimer's personal CI workspace.
        keepTempOrg = true;
        await tx
          .insert(organizationMembers)
          .values({
            id: newId(),
            userId: input.claimerUserId,
            organizationId: claimed.organizationId,
            role: "owner",
            roleId: ownerRole.id,
          })
          .onConflictDoNothing();
        await tx
          .delete(organizationMembers)
          .where(
            and(
              eq(organizationMembers.userId, claimed.userId),
              eq(organizationMembers.organizationId, claimed.organizationId),
            ),
          );
        await tx
          .update(organizations)
          .set({
            claimedAt: now,
            chatMonthlyCapMicros: null,
            updatedAt: now,
          })
          .where(eq(organizations.id, claimed.organizationId));
        await tx
          .update(gitNamespaces)
          .set({ workspaceOrganizationId: claimed.organizationId, updatedAt: now })
          .where(eq(gitNamespaces.id, destinationNs.id));
        destinationOrgId = claimed.organizationId;
      }

      const existingRepos = await tx
        .select({ nameLower: gitRepositories.nameLower })
        .from(gitRepositories)
        .where(eq(gitRepositories.namespaceId, destinationNs.id));
      const existingLower = new Set(existingRepos.map((r) => r.nameLower));

      const movingRepos = await tx
        .select({ id: gitRepositories.id, name: gitRepositories.name })
        .from(gitRepositories)
        .where(eq(gitRepositories.namespaceId, tempNs.id));

      const renamedRepositories: Array<{ from: string; to: string }> = [];
      for (const repo of movingRepos) {
        const nextName = pickNonCollidingRepoName(repo.name, existingLower);
        if (nextName !== repo.name) {
          renamedRepositories.push({ from: repo.name, to: nextName });
        }
        await tx
          .update(gitRepositories)
          .set({
            namespaceId: destinationNs.id,
            name: nextName,
            nameLower: nextName.toLowerCase(),
            createdByUserId: input.claimerUserId,
            updatedAt: now,
          })
          .where(eq(gitRepositories.id, repo.id));
        if (destinationOrgId !== null) {
          const fullName = `${destinationNs.slug}/${nextName}`;
          await tx
            .update(ciGitRepositories)
            .set({
              organizationId: destinationOrgId,
              namespace: destinationNs.slug,
              name: nextName,
              updatedAt: now,
            })
            .where(eq(ciGitRepositories.gitRepositoryId, repo.id));
          await tx
            .update(ciSchedules)
            .set({
              organizationId: destinationOrgId,
              repoFullName: fullName,
              updatedAt: now,
            })
            .where(eq(ciSchedules.gitRepositoryId, repo.id));
          await tx
            .update(ciRuns)
            .set({
              organizationId: destinationOrgId,
              repoFullName: fullName,
              updatedAt: now,
            })
            .where(eq(ciRuns.gitRepositoryId, repo.id));
        }
      }

      // Free the temporary namespace slug (and remove the unused temp org if not attached).
      await tx.delete(gitNamespaces).where(eq(gitNamespaces.id, tempNs.id));
      if (!keepTempOrg) {
        await tx.delete(organizations).where(eq(organizations.id, claimed.organizationId));
      }

      return {
        kind: effectiveTarget === "org" ? "org" : "user",
        namespace: destinationNs.slug,
        organizationId: destinationOrgId,
        merged: true,
        mergedIntoExistingUser: effectiveTarget === "user",
        repositoriesMoved: movingRepos.length,
        renamedRepositories,
      };
    });
  } catch (error) {
    if (error instanceof TemporaryAccountError) throw error;
    if (isUniqueViolation(error)) {
      throw new TemporaryAccountError(
        409,
        preliminary.kind === "org" ? "namespace_taken" : "username_taken",
        preliminary.kind === "org" ? "That name is taken" : "That username is taken",
      );
    }
    throw error;
  }
};

/**
 * Destroy expired, unclaimed temporary accounts and organisations along with
 * their repository storage (R2 packs & Durable Objects). Run by the hourly cron.
 */
export const pruneExpiredTemporaryAccounts = async (
  env: Env,
  options: {
    readonly limit?: number;
    readonly now?: Date;
    readonly readers?: RepoReaderFactory;
  } = {},
): Promise<{ readonly pruned: number }> => {
  const now = options.now ?? new Date();
  const limit = options.limit ?? 20;
  const readers = options.readers ?? repoReaderFor;

  const expired = await db
    .select({
      id: gitTemporaryAccounts.id,
      userId: gitTemporaryAccounts.userId,
      organizationId: gitTemporaryAccounts.organizationId,
      namespaceId: gitTemporaryAccounts.namespaceId,
      slug: gitNamespaces.slug,
    })
    .from(gitTemporaryAccounts)
    .leftJoin(gitNamespaces, eq(gitNamespaces.id, gitTemporaryAccounts.namespaceId))
    .where(and(isNull(gitTemporaryAccounts.claimedAt), lte(gitTemporaryAccounts.expiresAt, now)))
    .limit(limit);

  let pruned = 0;
  for (const item of expired) {
    try {
      // Destroy R2/DO repository storage before cascading Postgres rows.
      const repos = await db
        .select({ id: gitRepositories.id, name: gitRepositories.name })
        .from(gitRepositories)
        .where(eq(gitRepositories.namespaceId, item.namespaceId));
      for (const repo of repos) {
        try {
          await readers(env, {
            id: repo.id,
            owner: item.slug ?? "temporary",
            name: repo.name,
          }).destroy();
        } catch (err) {
          console.error(
            `[git] failed destroying expired temp repo ${repo.id}: ${describeError(err)}`,
          );
        }
      }
      // Re-check unclaimed inside delete so a racing claim wins cleanly.
      const deleted = await db.transaction(async (tx) => {
        const [stillUnclaimed] = await tx
          .select({ id: gitTemporaryAccounts.id })
          .from(gitTemporaryAccounts)
          .where(
            and(
              eq(gitTemporaryAccounts.id, item.id),
              isNull(gitTemporaryAccounts.claimedAt),
              lte(gitTemporaryAccounts.expiresAt, now),
            ),
          )
          .limit(1);
        if (!stillUnclaimed) return false;
        await tx.delete(organizations).where(eq(organizations.id, item.organizationId));
        await tx.delete(users).where(eq(users.id, item.userId));
        return true;
      });
      if (deleted) pruned++;
    } catch (err) {
      console.error(
        `[git] failed pruning expired temporary account ${item.id}: ${describeError(err)}`,
      );
    }
  }
  return { pruned };
};
