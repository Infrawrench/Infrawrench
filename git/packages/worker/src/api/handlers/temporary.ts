/**
 * `/api/temporary`: handlers for creating and claiming temporary organisations
 * and temporary user accounts (`ombud.io/auth.md`).
 */
import { HttpApiBuilder } from "effect/http-api";
import {
  GitApi,
  PaymentRequired,
  TooManyRequests,
  badRequest,
  claimUrl,
  conflict,
  forbidden,
  notFound,
} from "@infrawrench/git-contract";
import { hasPermission } from "@infrawrench/server-core/permissions/catalog";
import {
  TEMPORARY_ACCOUNT_TTL_DAYS,
  TemporaryAccountError,
  claimTemporaryAccount,
  createTemporaryOrg,
  createTemporaryUser,
  getTemporaryStatusByUserId,
  lookupTemporaryClaim,
} from "../../db/temporary";
import { siteOrigin } from "../../env";
import { type Cx, op } from "../context";
import { iso } from "../views/repositories";

const CLAIM_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const CLAIM_ATTEMPT_LIMIT = 15;
const wrongClaimAttempts = new Map<string, number[]>();

const checkClaimThrottle = (userId: string, now = Date.now()): void => {
  const recent = (wrongClaimAttempts.get(userId) ?? []).filter(
    (t) => now - t < CLAIM_ATTEMPT_WINDOW_MS,
  );
  if (recent.length >= CLAIM_ATTEMPT_LIMIT) {
    throw new TooManyRequests({
      error: "Too many invalid claim codes tried. Please wait a few minutes and try again.",
    });
  }
  wrongClaimAttempts.set(userId, recent);
};

const recordWrongClaimAttempt = (userId: string, now = Date.now()): void => {
  const recent = (wrongClaimAttempts.get(userId) ?? []).filter(
    (t) => now - t < CLAIM_ATTEMPT_WINDOW_MS,
  );
  recent.push(now);
  wrongClaimAttempts.set(userId, recent);
  if (wrongClaimAttempts.size > 1000) wrongClaimAttempts.clear();
};

const clientIpOf = (request: Request): string | null => {
  const cf = request.headers.get("cf-connecting-ip")?.trim();
  if (cf && cf.length <= 64) return cf;
  const xff = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (xff && xff.length <= 64) return xff;
  return null;
};

const requireBrowserSession = (cx: Cx): string => {
  if (cx.principal.kind !== "user" || cx.principal.via !== "session") {
    throw forbidden("Claiming a temporary account requires a signed-in browser session");
  }
  return cx.principal.userId;
};

const rethrowTemporaryError = (error: unknown): never => {
  if (error instanceof TemporaryAccountError) {
    switch (error.status) {
      case 400:
        throw badRequest(error.message, error.code === "rate_limited" ? undefined : error.code);
      case 402:
        throw new PaymentRequired({ error: error.message, code: error.code });
      case 404:
        throw notFound(error.message);
      case 409:
        throw conflict(error.message, error.code === "rate_limited" ? undefined : error.code);
      case 429:
        throw new TooManyRequests({ error: error.message });
    }
  }
  throw error;
};

export const TemporaryHandlers = HttpApiBuilder.group(GitApi, "temporary", (handlers) =>
  handlers
    .handle(
      "createOrg",
      op(async (cx, { payload }) => {
        try {
          const created = await createTemporaryOrg({
            name: payload.name,
            slug: payload.slug,
            ip: clientIpOf(cx.request),
          });
          const origin = siteOrigin(cx.env);
          const url = claimUrl(created.claimCode, origin);
          return {
            id: created.id,
            kind: created.kind,
            namespace: created.namespace,
            username: created.username,
            organizationId: created.organizationId,
            displayName: created.displayName,
            token: created.token,
            gitUsername: created.gitUsername,
            claimCode: created.claimCode,
            claimUrl: url,
            expiresAt: iso(created.expiresAt),
            ciEnabled: created.ciEnabled,
            limits: created.limits,
            notice: `This temporary organisation will be deleted after ${TEMPORARY_ACCOUNT_TTL_DAYS} days unless claimed. Give the user ${url} and code ${created.claimCode}.`,
          };
        } catch (error) {
          return rethrowTemporaryError(error);
        }
      }),
    )
    .handle(
      "createUser",
      op(async (cx, { payload }) => {
        try {
          const created = await createTemporaryUser({
            username: payload.username,
            displayName: payload.displayName,
            ip: clientIpOf(cx.request),
          });
          const origin = siteOrigin(cx.env);
          const url = claimUrl(created.claimCode, origin);
          return {
            id: created.id,
            kind: created.kind,
            namespace: created.namespace,
            username: created.username,
            organizationId: created.organizationId,
            displayName: created.displayName,
            token: created.token,
            gitUsername: created.gitUsername,
            claimCode: created.claimCode,
            claimUrl: url,
            expiresAt: iso(created.expiresAt),
            ciEnabled: created.ciEnabled,
            limits: created.limits,
            notice: `This temporary account will be deleted after ${TEMPORARY_ACCOUNT_TTL_DAYS} days unless claimed. Give the user ${url} and code ${created.claimCode}.`,
          };
        } catch (error) {
          return rethrowTemporaryError(error);
        }
      }),
    )
    .handle(
      "status",
      op(async (cx) => {
        const userId = cx.userId!;
        const status = await getTemporaryStatusByUserId(userId);
        if (!status) throw notFound("No temporary account for this credential");
        return {
          id: status.id,
          kind: status.kind,
          namespace: status.namespace,
          claimed: status.claimedAt !== null,
          claimedAt: status.claimedAt ? iso(status.claimedAt) : null,
          expiresAt: iso(status.expiresAt),
        };
      }),
    )
    .handle(
      "lookupClaim",
      op(async (cx, { payload }) => {
        const userId = requireBrowserSession(cx);
        checkClaimThrottle(userId);
        const [preview, viewer] = await Promise.all([
          lookupTemporaryClaim(payload.code, userId),
          cx.viewer(),
        ]);
        if (!preview) {
          recordWrongClaimAttempt(userId);
          throw notFound("That claim code is invalid or expired");
        }
        const claimerOrganizations = viewer.organizations
          .filter(
            (org) =>
              org.namespace !== null &&
              (hasPermission(org.permissions, "git:write") ||
                hasPermission(org.permissions, "git:admin")),
          )
          .map((org) => ({
            id: org.id,
            name: org.name,
            namespace: org.namespace!,
          }));
        return {
          id: preview.id,
          kind: preview.kind,
          namespace: preview.namespace,
          displayName: preview.displayName,
          expiresAt: iso(preview.expiresAt),
          repositoryCount: preview.repositoryCount,
          repositories: [...preview.repositories],
          claimerHasUsername: preview.claimerHasUsername,
          claimerUsername: preview.claimerUsername,
          claimerOrganizations,
        };
      }),
    )
    .handle(
      "claim",
      op(async (cx, { payload }) => {
        const userId = requireBrowserSession(cx);
        checkClaimThrottle(userId);
        if (payload.targetKind === "org") {
          if (!payload.targetOrganizationId) {
            throw badRequest("Choose an organisation to merge into");
          }
          const viewer = await cx.viewer();
          const membership = viewer.organizations.find(
            (org) => org.id === payload.targetOrganizationId,
          );
          if (!membership) {
            throw forbidden("You are not a member of that organisation");
          }
          if (membership.namespace === null) {
            throw badRequest("That organisation does not have an ombud.io name yet");
          }
          if (
            !hasPermission(membership.permissions, "git:write") &&
            !hasPermission(membership.permissions, "git:admin")
          ) {
            throw forbidden(
              "You need git:write or git:admin in that organisation to merge into it",
            );
          }
        }
        try {
          const result = await claimTemporaryAccount({
            code: payload.code,
            claimerUserId: userId,
            newSlug: payload.newSlug,
            targetKind: payload.targetKind,
            targetOrganizationId: payload.targetOrganizationId,
          });
          return {
            kind: result.kind,
            namespace: result.namespace,
            organizationId: result.organizationId,
            merged: result.merged,
            mergedIntoExistingUser: result.mergedIntoExistingUser,
            repositoriesMoved: result.repositoriesMoved,
            renamedRepositories: [...result.renamedRepositories],
          };
        } catch (error) {
          if (error instanceof TemporaryAccountError && error.code === "code_invalid") {
            recordWrongClaimAttempt(userId);
          }
          return rethrowTemporaryError(error);
        }
      }),
    ),
);
