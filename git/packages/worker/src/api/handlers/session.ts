/**
 * `/api/session` and the namespace endpoints: who is signed in, the username
 * a first sign-in picks, profiles, and an organisation claiming its
 * namespace.
 */
import { and, eq, ilike, ne, or, sql } from "drizzle-orm";
import { HttpApiBuilder } from "effect/http-api";
import {
  AUTH_PATHS,
  type ErrorCode,
  GIT_PERMISSIONS,
  GitApi,
  NAME_MAX_LENGTH,
  type Namespace,
  PaymentRequired,
  SHORT_USERNAME_PAYMENT_REQUIRED,
  TooManyRequests,
  USERNAME_CHECKOUT_PATH,
  WORKSPACE_CHECKOUT_PATH,
  badRequest,
  conflict,
  forbidden,
  nameProblemMessage,
  namespaceSlugProblem,
  notFound,
  suggestSlug,
  usernamePriceCents,
  workspaceNameProblem,
} from "@infrawrench/git-contract";
import {
  GIT_WORKSPACE_RETURN_PATH_MAX_LENGTH,
  signGitUsernameCheckoutToken,
  signGitWorkspaceCheckoutToken,
} from "@infrawrench/client-core";
import {
  gitNamespaces,
  gitUsers,
  openSourcePrograms,
  users,
} from "@infrawrench/server-core/db/schema";
import { planAccess } from "@infrawrench/server-core/entitlements";
import {
  gitOrganizationClaimRefusal,
  gitPrivateRepositoryRefusal,
} from "@infrawrench/server-core/git/quota";
import {
  holdGitUsername,
  latestGitUsernamePurchase,
  liveGitUsernameHold,
  releaseGitUsernameHold,
} from "@infrawrench/server-core/git/short-usernames";
import {
  clearStaleGitWorkspace,
  gitWorkspaceOf,
  setGitWorkspace,
} from "@infrawrench/server-core/git/workspace";
import { hasPermission } from "@infrawrench/server-core/permissions/catalog";
import { signOut } from "../../auth/sign-in";
import { deleteStoredAvatar, readAvatarUpload, storeAvatar } from "../../images/avatar";
import { recordAudit } from "../../db/audit";
import { db } from "../../db/client";
import {
  type NamespaceRow,
  claimOrganizationNamespace,
  claimUserNamespace,
  getNamespaceBySlug,
  getNamespaceForOrganization,
  getNamespaceForUser,
  isSlugTaken,
  renameNamespace,
  avatarOfNamespace,
  updateNamespaceProfile,
} from "../../db/namespaces";
import { getOrganization, isMember } from "../../db/organizations";
import { countVisibleRepositories } from "../../db/repository-lists";
import { getGitUser, getUser } from "../../db/users";
import { appOrigin, isPlatformAdmin, sshEnabled } from "../../env";
import { type Cx, op } from "../context";
import { iso } from "../views/repositories";

const gitPermissionsOf = (permissions: readonly string[]) =>
  GIT_PERMISSIONS.filter((permission) => hasPermission(permissions, permission));

/** Refuse a slug the rules do not allow, with the code the form branches on. */
const checkSlug = (slug: string, invalid: ErrorCode, reserved: ErrorCode): void => {
  const problem = namespaceSlugProblem(slug);
  if (problem === null) return;
  throw badRequest(
    nameProblemMessage(problem, NAME_MAX_LENGTH),
    problem === "reserved" ? reserved : invalid,
  );
};

/** A free, valid username to offer, from the person's name or email: never one that is paid for. */
const suggestUsername = async (sources: ReadonlyArray<string | null>): Promise<string | null> => {
  for (const source of sources) {
    const base = source ? suggestSlug(source) : "";
    if (base === "" || namespaceSlugProblem(base) !== null) continue;
    for (const candidate of [base, `${base}-1`, `${base}-2`, `${base}-3`]) {
      if (
        namespaceSlugProblem(candidate) === null &&
        usernamePriceCents(candidate) === null &&
        !(await isSlugTaken(candidate))
      ) {
        return candidate;
      }
    }
  }
  return null;
};

/**
 * A username is the person's account, not a repository: claimed and changed
 * from a signed-in browser only, never with a token, whatever its scopes. A
 * freed username can be claimed by someone else, so a token that could rename
 * one could hand the person's URLs to a stranger.
 */
export const requireSession = (cx: Pick<Cx, "principal">): void => {
  if (cx.principal.kind !== "user" || cx.principal.via !== "session") {
    throw forbidden("A username is changed from a signed-in browser, not with a token");
  }
};

/** How often a namespace may be renamed: old URLs stop resolving each time. */
const RENAME_INTERVAL_MS = 24 * 60 * 60 * 1000;

const checkRenameInterval = (namespace: NamespaceRow): void => {
  if (namespace.renamedAt && Date.now() - namespace.renamedAt.getTime() < RENAME_INTERVAL_MS) {
    throw new TooManyRequests({ error: "A name can be changed once a day" });
  }
};

const NOT_A_MEMBER = "You are not a member of that organisation";

/** A short username is paid for first (`startUsernameCheckout`). */
const paymentRequired = () =>
  new PaymentRequired({
    error: SHORT_USERNAME_PAYMENT_REQUIRED,
    code: "username_payment_required",
  });

/**
 * A path on this site, or null: where the person goes on to once they have
 * their username. The page checks it again before it follows it.
 */
const sitePathOrNull = (value: string | undefined): string | null =>
  value !== undefined &&
  value.length <= 500 &&
  value.startsWith("/") &&
  !value.startsWith("//") &&
  !value.includes("\\") &&
  // eslint-disable-next-line no-control-regex
  !/[\u0000-\u001f\u007f-\u009f]/.test(value)
    ? value
    : null;

/**
 * The page a workspace's payment comes back to (`startWorkspaceCheckout`):
 * Settings > Organisations, or the username page with the username the person
 * had chosen and where they were going. Kept short enough for the token; what
 * does not fit is left out, the page first.
 */
const workspaceReturnPath = (payload: {
  readonly from: "onboarding" | "settings";
  readonly username?: string | undefined;
  readonly returnTo?: string | undefined;
}): string => {
  if (payload.from === "settings") return "/settings/organisations";
  const base = "/onboarding/username";
  const query = new URLSearchParams();
  if (payload.username !== undefined && namespaceSlugProblem(payload.username) === null) {
    query.set("username", payload.username);
  }
  const returnTo = sitePathOrNull(payload.returnTo);
  const full = new URLSearchParams(query);
  if (returnTo !== null) full.set("returnTo", returnTo);
  for (const candidate of [full, query]) {
    const text = candidate.toString();
    const path = text === "" ? base : `${base}?${text}`;
    if (path.length <= GIT_WORKSPACE_RETURN_PATH_MAX_LENGTH) return path;
  }
  return base;
};

/**
 * The organisation a person's own repositories run in, as the session says
 * it: the stored connection, while they are still a member. A connection
 * they have left is cleared here, in the background, so the organisation's
 * CI tab stops listing their repositories without waiting for the poller.
 */
const workspaceOf = async (
  cx: Cx,
  userId: string,
  namespace: NamespaceRow,
): Promise<{ readonly id: string; readonly name: string } | null> => {
  if (namespace.workspaceOrganizationId === null) return null;
  const live = await gitWorkspaceOf(userId);
  if (live === null) {
    cx.background(clearStaleGitWorkspace(userId));
    return null;
  }
  const organization = await getOrganization(live);
  return organization ? { id: organization.id, name: organization.name } : null;
};

/**
 * Connect the person's own namespace to an organisation of theirs, or to
 * none, and note it in the audit log of each organisation it touches: the
 * one that starts paying for their runs and the one that stops.
 */
const connectWorkspace = async (
  cx: Cx,
  userId: string,
  organizationId: string | null,
): Promise<{ readonly id: string; readonly name: string } | null> => {
  const namespace = await getNamespaceForUser(userId);
  if (!namespace) throw forbidden("Choose a username first", "username_required");
  const before = await gitWorkspaceOf(userId);
  const set = await setGitWorkspace(userId, organizationId);
  if (!set.ok) {
    throw set.reason === "no_namespace"
      ? forbidden("Choose a username first", "username_required")
      : forbidden(NOT_A_MEMBER, "not_a_member");
  }
  const audit = (organization: string, action: string) =>
    cx.background(
      recordAudit({
        organizationId: organization,
        userId,
        action,
        entityType: "git_namespace",
        entityId: namespace.id,
        metadata: { slug: namespace.slug },
      }),
    );
  if (before !== set.organizationId) {
    if (before !== null) audit(before, "git.workspace.disconnect");
    if (set.organizationId !== null) audit(set.organizationId, "git.workspace.connect");
  }
  if (set.organizationId === null) return null;
  const organization = await getOrganization(set.organizationId);
  return organization ? { id: organization.id, name: organization.name } : null;
};

/**
 * Whether an organisation holds a live open source plan (the app's
 * `open_source_programs`, `server-core/src/open-source/`): active, or in its
 * grace period. Read here rather than through the app's module, which
 * reaches GitHub; the forge only shows the mark.
 */
const onOpenSourcePlan = async (organizationId: string): Promise<boolean> => {
  const [row] = await db
    .select({ id: openSourcePrograms.id })
    .from(openSourcePrograms)
    .where(
      and(
        eq(openSourcePrograms.organizationId, organizationId),
        ne(openSourcePrograms.status, "ended"),
      ),
    )
    .limit(1);
  return row !== undefined;
};

export const namespaceView = async (cx: Cx, namespace: NamespaceRow): Promise<Namespace> => {
  const viewer = await cx.viewer();
  const membership =
    namespace.organizationId === null
      ? undefined
      : viewer.organizations.find((organization) => organization.id === namespace.organizationId);
  const isUserOwner = namespace.userId !== null && namespace.userId === cx.userId;
  const permissions = membership ? gitPermissionsOf(membership.permissions) : [];
  // A token never reaches settings; a session does.
  const session = cx.principal.kind === "user" && cx.principal.via === "session";
  const isOwner = session && (isUserOwner || permissions.includes("git:admin"));
  const sees = isUserOwner || membership !== undefined;
  return {
    id: namespace.id,
    slug: namespace.slug,
    kind: namespace.kind,
    displayName: namespace.displayName,
    description: namespace.description,
    avatarUrl: await avatarOfNamespace(namespace),
    websiteUrl: namespace.websiteUrl,
    location: namespace.location,
    userId: namespace.userId,
    organizationId: membership ? namespace.organizationId : null,
    appUrl:
      membership && namespace.organizationId
        ? `${appOrigin(cx.env)}/org/${namespace.organizationId}`
        : null,
    repositoryCount: await countVisibleRepositories(namespace.id, viewer),
    openSource:
      namespace.organizationId !== null && (await onOpenSourcePlan(namespace.organizationId)),
    createdAt: iso(namespace.createdAt),
    viewer: {
      isOwner,
      canCreateRepository:
        cx.username !== null &&
        sees &&
        (isUserOwner || permissions.includes("git:write") || permissions.includes("git:admin")),
      canAdminister: isOwner,
      permissions,
    },
  };
};

export const SessionHandlers = HttpApiBuilder.group(GitApi, "session", (handlers) =>
  handlers
    .handle(
      "me",
      op(async (cx) => {
        const base = {
          signInUrl: AUTH_PATHS.signIn,
          appUrl: appOrigin(cx.env),
          sshEnabled: sshEnabled(cx.env),
          reservedNamesAllowed: false,
          canReserveUsernames: false,
        };
        const userId = cx.principal.kind === "user" ? cx.principal.userId : null;
        const user = userId ? await getUser(userId) : null;
        if (!user) {
          return { user: null, onboarding: null, personal: null, organizations: [], ...base };
        }
        const [gitUser, namespace, viewer] = await Promise.all([
          getGitUser(user.id),
          getNamespaceForUser(user.id),
          cx.viewer(),
        ]);
        // A token never claims a name (`claimForOrganization`).
        const inBrowser = cx.principal.kind === "user" && cx.principal.via === "session";
        const organizations = await Promise.all(
          viewer.organizations.map(async (organization) => {
            const permissions = gitPermissionsOf(organization.permissions);
            // Whether one more private repository fits the plan right now, and why not.
            const refusal = await gitPrivateRepositoryRefusal({
              organizationId: organization.id,
              userId: null,
            });
            // Only an organisation without a namespace is asked: one that has
            // a namespace keeps it whatever its plan becomes.
            const namespacePlanRefusal =
              organization.namespace === null
                ? await gitOrganizationClaimRefusal(organization.id)
                : null;
            return {
              id: organization.id,
              name: organization.name,
              namespace: organization.namespace,
              permissions,
              namespacePlanRefusal,
              canClaimNamespace:
                inBrowser &&
                organization.namespace === null &&
                permissions.includes("git:admin") &&
                namespacePlanRefusal === null,
              privateRepositories: refusal === null,
              privateRepositoryRefusal: refusal,
              defaultVisibility: organization.defaultVisibility ?? "private",
              paid: (await planAccess(organization.id)).paid,
            };
          }),
        );
        const personalRefusal =
          namespace === null
            ? null
            : await gitPrivateRepositoryRefusal({ organizationId: null, userId: user.id });
        return {
          user: {
            id: user.id,
            email: user.email,
            username: namespace?.slug ?? null,
            displayName: namespace?.displayName ?? user.displayName,
            avatarUrl: namespace?.avatarUrl ?? gitUser?.avatarUrl ?? null,
          },
          onboarding: {
            needsUsername: namespace === null,
            suggestedUsername:
              namespace === null
                ? await suggestUsername([
                    gitUser?.suggestedSlug ?? null,
                    user.email,
                    user.displayName,
                  ])
                : null,
          },
          personal:
            namespace === null
              ? null
              : {
                  privateRepositories: personalRefusal === null,
                  privateRepositoryRefusal: personalRefusal,
                  defaultVisibility: namespace.defaultVisibility,
                  workspace: await workspaceOf(cx, user.id, namespace),
                },
          organizations,
          ...base,
          reservedNamesAllowed: isPlatformAdmin(cx.env, user.email),
          // Never with a token (`RequiresPlatformAdmin`).
          canReserveUsernames: inBrowser && isPlatformAdmin(cx.env, user.email),
        };
      }),
    )
    .handle(
      "signOut",
      op(async (cx) => {
        const { cookie, redirectTo } = await signOut(cx.request, cx.env);
        cx.setCookie(cookie);
        return { ok: true as const, redirectTo };
      }),
    )
    .handle(
      "usernameAvailability",
      op(async (cx, { query }) => {
        const username = query.username;
        const problem = namespaceSlugProblem(username);
        // A platform admin is told whether a reserved name is free, for an organisation's claim.
        const adminAsks =
          problem === "reserved" &&
          cx.principal.kind === "user" &&
          isPlatformAdmin(cx.env, (await getUser(cx.principal.userId))?.email);
        if (problem !== null && !adminAsks) {
          return {
            username,
            available: false,
            reason: problem === "reserved" ? ("reserved" as const) : ("invalid" as const),
            message: nameProblemMessage(problem, NAME_MAX_LENGTH),
            priceCents: null,
          };
        }
        // A name someone else is paying for is taken; the caller's own hold is not.
        if (await isSlugTaken(username, cx.userId)) {
          return {
            username,
            available: false,
            reason: "taken" as const,
            message: "That username is taken",
            priceCents: null,
          };
        }
        const current = cx.userId ? await getNamespaceForUser(cx.userId) : null;
        return {
          username,
          available: true,
          reason: null,
          message: null,
          priceCents: usernamePriceCents(username, current?.slug),
        };
      }),
    )
    .handle(
      "claimUsername",
      op(async (cx, { payload }) => {
        requireSession(cx);
        const userId = cx.userId!;
        checkSlug(payload.username, "username_invalid", "username_reserved");
        if (usernamePriceCents(payload.username) !== null) throw paymentRequired();
        // Asked before anything is claimed: a refusal leaves the person where they were.
        const workspace = payload.workspaceOrganizationId ?? null;
        if (workspace !== null && !(await isMember(userId, workspace))) {
          throw forbidden(NOT_A_MEMBER, "not_a_member");
        }
        const user = await getUser(userId);
        const claimed = await claimUserNamespace(userId, payload.username, {
          displayName: user?.displayName ?? null,
        });
        if (!claimed.ok) {
          throw claimed.reason === "already_claimed"
            ? conflict("You already have a username", "namespace_already_claimed")
            : conflict("That username is taken", "username_taken");
        }
        // A short name they were about to pay for is no longer kept for them.
        cx.background(releaseGitUsernameHold(userId));
        if (workspace !== null) await connectWorkspace(cx, userId, workspace);
        return { namespace: refOf(claimed.namespace) };
      }),
    )
    .handle(
      "renameUsername",
      op(async (cx, { payload }) => {
        requireSession(cx);
        checkSlug(payload.username, "username_invalid", "username_reserved");
        const current = await getNamespaceForUser(cx.userId!);
        if (!current) throw forbidden("Choose a username first", "username_required");
        if (current.slug === payload.username) return { namespace: refOf(current) };
        // A change of case only is not a new name and does not count.
        if (current.slugLower !== payload.username.toLowerCase()) checkRenameInterval(current);
        // Nor is it paid for: the price is null for the name they hold.
        if (usernamePriceCents(payload.username, current.slug) !== null) throw paymentRequired();
        const renamed = await renameNamespace(current.id, payload.username);
        if (!renamed) throw conflict("That username is taken", "username_taken");
        return { namespace: refOf(renamed) };
      }),
    )
    .handle(
      "startUsernameCheckout",
      op(async (cx, { payload }) => {
        requireSession(cx);
        const userId = cx.userId!;
        checkSlug(payload.username, "username_invalid", "username_reserved");
        const current = await getNamespaceForUser(userId);
        if (usernamePriceCents(payload.username, current?.slug) === null) {
          throw badRequest("That username is free: it is claimed without paying");
        }
        if (current) checkRenameInterval(current);
        // Only a first username chooses where it runs; a change keeps what is set.
        const workspace = current ? null : (payload.workspaceOrganizationId ?? null);
        if (workspace !== null && !(await isMember(userId, workspace))) {
          throw forbidden(NOT_A_MEMBER, "not_a_member");
        }
        const returnTo = sitePathOrNull(payload.returnTo);
        const held = await holdGitUsername({
          userId,
          slug: payload.username,
          workspaceOrganizationId: workspace,
          returnPath: current
            ? "/settings"
            : `/onboarding/username${returnTo === null ? "" : `?returnTo=${encodeURIComponent(returnTo)}`}`,
        });
        if (!held.ok) throw conflict("That username is taken", "username_taken");
        // The forge has no Stripe key: the app opens the payment page, for the
        // hold this token names (client-core `git-username-checkout-token.ts`).
        const token = await signGitUsernameCheckoutToken(cx.env.GIT_JOB_TOKEN_KEY, {
          holdId: held.hold.id,
          userId,
        });
        return {
          username: held.hold.slug,
          checkoutUrl: `${appOrigin(cx.env)}${USERNAME_CHECKOUT_PATH}?token=${encodeURIComponent(token)}`,
          expiresAt: iso(held.hold.expiresAt),
        };
      }),
    )
    .handle(
      "usernameCheckout",
      op(async (cx) => {
        const userId = cx.userId!;
        const [hold, purchase] = await Promise.all([
          liveGitUsernameHold(userId),
          latestGitUsernamePurchase(userId),
        ]);
        return {
          hold: hold ? { username: hold.slug, expiresAt: iso(hold.expiresAt) } : null,
          purchase: purchase
            ? {
                username: purchase.slug,
                status: purchase.status,
                amountCents: purchase.amountPaidCents,
                at: iso(purchase.createdAt),
              }
            : null,
        };
      }),
    )
    .handle(
      "startWorkspaceCheckout",
      op(async (cx, { payload }) => {
        // Who pays, and who will own what is paid for, is said in a browser.
        if (cx.principal.kind !== "user" || cx.principal.via !== "session") {
          throw forbidden("A workspace is set up from a signed-in browser, not with a token");
        }
        const userId = cx.principal.userId;
        const name = payload.name.trim();
        const problem = workspaceNameProblem(name);
        if (problem !== null) throw badRequest(problem, "workspace_name_invalid");
        // Offered to someone with nowhere to run. The app asks again before it opens a payment.
        if ((await cx.viewer()).organizations.length > 0) {
          throw conflict("You already belong to an organisation", "already_in_organisation");
        }
        // The forge has no Stripe key and creates no organisation: the app
        // opens the payment page and, once it is paid, creates the one this
        // token names (client-core `git-workspace-checkout-token.ts`). Nothing
        // is written here, so someone who never pays leaves nothing behind.
        const token = await signGitWorkspaceCheckoutToken(cx.env.GIT_JOB_TOKEN_KEY, {
          organizationId: crypto.randomUUID(),
          userId,
          name,
          returnPath: workspaceReturnPath(payload),
        });
        return {
          checkoutUrl: `${appOrigin(cx.env)}${WORKSPACE_CHECKOUT_PATH}?token=${encodeURIComponent(token)}`,
        };
      }),
    )
    .handle(
      "setWorkspace",
      op(async (cx, { payload }) => {
        // Who pays for a person's runs is theirs to say, in a browser: a token
        // that could change it could move their bill to another organisation.
        if (cx.principal.kind !== "user" || cx.principal.via !== "session") {
          throw forbidden("This is changed from a signed-in browser, not with a token");
        }
        return {
          workspace: await connectWorkspace(cx, cx.principal.userId, payload.organizationId),
        };
      }),
    ),
);

const refOf = (namespace: NamespaceRow) => ({
  slug: namespace.slug,
  kind: namespace.kind,
  displayName: namespace.displayName,
  avatarUrl: namespace.avatarUrl,
});

/** The namespace a profile edit names, for someone who may make it: its own person or a `git:admin`, in a browser. */
const editableNamespace = async (cx: Cx, slug: string): Promise<NamespaceRow> => {
  const namespace = await getNamespaceBySlug(slug);
  if (!namespace) throw notFound("No such user or organisation");
  if (!(await namespaceView(cx, namespace)).viewer.canAdminister) {
    throw forbidden("Only its owner can edit this profile");
  }
  return namespace;
};

/** {@link editableNamespace}, for a picture: only an organisation uploads one. */
const organisationForPicture = async (cx: Cx, slug: string): Promise<NamespaceRow> => {
  const namespace = await editableNamespace(cx, slug);
  if (namespace.kind !== "org") {
    throw badRequest("A person's picture is the one on their Infrawrench account");
  }
  return namespace;
};

export const NamespacesHandlers = HttpApiBuilder.group(GitApi, "namespaces", (handlers) =>
  handlers
    .handle(
      "get",
      op(async (cx, { params }) => {
        const namespace = await getNamespaceBySlug(params.namespace);
        if (!namespace) throw notFound("No such user or organisation");
        return namespaceView(cx, namespace);
      }),
    )
    .handle(
      "update",
      op(async (cx, { params, payload }) => {
        const namespace = await editableNamespace(cx, params.namespace);
        if (
          payload.websiteUrl !== undefined &&
          payload.websiteUrl !== null &&
          !/^https?:\/\/[^\s]+$/i.test(payload.websiteUrl)
        ) {
          throw badRequest("The website must be an http or https URL");
        }
        const updated = await updateNamespaceProfile(namespace.id, payload);
        return namespaceView(cx, updated ?? namespace);
      }),
    )
    .handle(
      "setAvatar",
      op(async (cx, { params, payload }) => {
        const namespace = await organisationForPicture(cx, params.namespace);
        const upload = readAvatarUpload(payload.image);
        if (!upload.ok) throw badRequest(upload.problem);
        const path = await storeAvatar(cx.env.OBJECTS, namespace.id, upload);
        const updated = await updateNamespaceProfile(namespace.id, { avatarUrl: path });
        // The same file again is the same name: nothing to clear.
        if (namespace.avatarUrl !== path) {
          cx.background(deleteStoredAvatar(cx.env.OBJECTS, namespace.id, namespace.avatarUrl));
        }
        return namespaceView(cx, updated ?? namespace);
      }),
    )
    .handle(
      "removeAvatar",
      op(async (cx, { params }) => {
        const namespace = await organisationForPicture(cx, params.namespace);
        if (namespace.avatarUrl === null) return namespaceView(cx, namespace);
        const updated = await updateNamespaceProfile(namespace.id, { avatarUrl: null });
        cx.background(deleteStoredAvatar(cx.env.OBJECTS, namespace.id, namespace.avatarUrl));
        return namespaceView(cx, updated ?? namespace);
      }),
    )
    .handle(
      "claimForOrganization",
      op(async (cx, { params, payload }) => {
        // `git:admin` there is the middleware's (`RequiredOrgPermission`), which
        // also lets an API key through; a name is claimed by a person.
        if (cx.principal.kind !== "user" || cx.principal.via !== "session") {
          throw forbidden("A name is claimed from a signed-in browser, not with a token");
        }
        const userId = cx.principal.userId;
        const organization = await getOrganization(params.orgId);
        if (!organization) throw notFound("No such organisation");
        // A platform admin may give an organisation a reserved name, as in the
        // app's Settings > Git (`mayUseReservedNames`); the shape rules still hold.
        const admin = isPlatformAdmin(cx.env, (await getUser(userId))?.email);
        if (!(admin && namespaceSlugProblem(payload.slug) === "reserved")) {
          checkSlug(payload.slug, "name_invalid", "username_reserved");
        }
        // Free organisations can claim any non-OG name (7+ chars); short names
        // of 6 chars or fewer require a paid plan (unless a platform admin claims
        // a reserved name). One that already has a namespace is answered 409 below.
        if (!admin && (await getNamespaceForOrganization(organization.id)) === null) {
          const planRefusal = await gitOrganizationClaimRefusal(organization.id, payload.slug);
          if (planRefusal !== null) {
            throw new PaymentRequired({ error: planRefusal, code: "plan_required" });
          }
        }
        const claimed = await claimOrganizationNamespace(organization.id, payload.slug, userId, {
          displayName: organization.name,
        });
        if (!claimed.ok) {
          throw claimed.reason === "already_claimed"
            ? conflict(
                "This organisation already has a name. Rename it in Settings > Organisations",
                "namespace_already_claimed",
              )
            : conflict("That name is taken", "namespace_taken");
        }
        // The row the app writes when the claim is made in its Settings > Git.
        cx.background(
          recordAudit({
            organizationId: organization.id,
            userId,
            action: "git.namespace.claim",
            entityType: "git_namespace",
            entityId: organization.id,
            metadata: { slug: claimed.namespace.slug, from: null },
          }),
        );
        return namespaceView(cx, claimed.namespace);
      }),
    )
    .handle(
      "renameForOrganization",
      op(async (cx, { params, payload }) => {
        if (cx.principal.kind !== "user" || cx.principal.via !== "session") {
          throw forbidden("A name is changed from a signed-in browser, not with a token");
        }
        const userId = cx.principal.userId;
        const current = await getNamespaceForOrganization(params.orgId);
        if (!current) throw notFound("This organisation has no namespace yet");
        const admin = isPlatformAdmin(cx.env, (await getUser(userId))?.email);
        if (!(admin && namespaceSlugProblem(payload.slug) === "reserved")) {
          checkSlug(payload.slug, "name_invalid", "username_reserved");
        }
        if (current.slug === payload.slug) return namespaceView(cx, current);
        if (current.slugLower !== payload.slug.toLowerCase()) checkRenameInterval(current);
        if (!admin) {
          const planRefusal = await gitOrganizationClaimRefusal(
            params.orgId,
            payload.slug,
            current.slug,
          );
          if (planRefusal !== null) {
            throw new PaymentRequired({ error: planRefusal, code: "plan_required" });
          }
        }
        const renamed = await renameNamespace(current.id, payload.slug);
        if (!renamed) throw conflict("That name is taken", "namespace_taken");
        cx.background(
          recordAudit({
            organizationId: params.orgId,
            userId,
            action: "git.namespace.rename",
            entityType: "git_namespace",
            entityId: params.orgId,
            metadata: { slug: renamed.slug, from: current.slug },
          }),
        );
        return namespaceView(cx, renamed);
      }),
    )
    .handle(
      "searchUsers",
      op(async (_cx, { query }) => {
        const q = query.q.trim();
        if (q === "") return { users: [] };
        const pattern = `${q.replace(/[\\%_]/g, "\\$&")}%`;
        const rows = await db
          .select({
            id: users.id,
            username: gitNamespaces.slug,
            displayName: sql<
              string | null
            >`coalesce(${gitNamespaces.displayName}, ${users.displayName})`,
            avatarUrl: sql<
              string | null
            >`coalesce(${gitNamespaces.avatarUrl}, ${gitUsers.avatarUrl})`,
          })
          .from(gitNamespaces)
          .innerJoin(users, eq(users.id, gitNamespaces.userId))
          .leftJoin(gitUsers, eq(gitUsers.userId, users.id))
          .where(
            and(
              eq(gitNamespaces.kind, "user"),
              or(
                sql`${gitNamespaces.slugLower} like ${pattern.toLowerCase()}`,
                ilike(gitNamespaces.displayName, pattern),
              ),
            ),
          )
          .orderBy(gitNamespaces.slugLower)
          .limit(10);
        return { users: rows };
      }),
    ),
);
