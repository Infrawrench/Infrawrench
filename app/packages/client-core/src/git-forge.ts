/**
 * What the app shows of git.infrawrench.com: an organisation's namespace
 * there, its repositories and what they use. The forge is its own site; the
 * app links to it and reads these few things from the tables they share
 * (`/api/org/:orgId/git`, the `git` domain of the API contract).
 *
 * The plan limits are here, not in server-core, because Settings > Git and
 * the forge's own refusals word them from the same numbers.
 */
import type { CloudFetch } from "./fetch";

export const GIT_FORGE_VISIBILITIES = ["public", "private"] as const;
export type GitForgeVisibility = (typeof GIT_FORGE_VISIBILITIES)[number];

/**
 * Whose rules apply to a namespace: an organisation on the free plan, one on
 * a paid plan, or a person's own namespace (which has no plan to read).
 */
export type GitForgePlan = "free" | "paid" | "personal";

const GIB = 1024 ** 3;

export interface GitForgeLimits {
  /** How many private repositories the namespace may hold. Null is no limit. */
  privateRepositories: number | null;
  /** Bytes of private repositories at which pushes to them are refused. */
  privateStorageBytes: number;
  /**
   * Bytes of private repositories that cost nothing. Storage between this and
   * `privateStorageBytes` is metered; where the two are equal nothing is.
   */
  includedStorageBytes: number;
}

/**
 * Public repositories are free and count toward none of these. The same
 * numbers are in the docs' plan table (`team-and-billing/billing-and-plans.md`):
 * a change here changes that page.
 */
export const GIT_FORGE_LIMITS: Readonly<Record<GitForgePlan, GitForgeLimits>> = {
  free: {
    privateRepositories: 10,
    privateStorageBytes: 2 * GIB,
    includedStorageBytes: 2 * GIB,
  },
  paid: {
    privateRepositories: null,
    privateStorageBytes: 100 * GIB,
    includedStorageBytes: 10 * GIB,
  },
  personal: { privateRepositories: 5, privateStorageBytes: GIB, includedStorageBytes: GIB },
};

/**
 * Monthly free Infrawrench CI allowance included for free-plan organisations
 * (and temporary migration accounts/organisations). Expressed in vCPU-seconds
 * because runs are metered in vCPU-seconds (at 0.25 vCPU per standard job,
 * 100 vCPU-minutes is ~400 standard job-minutes per month).
 */
export const GIT_FREE_CI_VCPU_MINUTES_PER_MONTH = 100;
export const GIT_FREE_CI_VCPU_SECONDS_PER_MONTH = GIT_FREE_CI_VCPU_MINUTES_PER_MONTH * 60;
export const GIT_FREE_CI_ALLOWANCE_LABEL = `${GIT_FREE_CI_VCPU_MINUTES_PER_MONTH} vCPU-minutes / month`;
export const GIT_FREE_CI_EXHAUSTED = `You have used this month's free Infrawrench CI allowance (${GIT_FREE_CI_ALLOWANCE_LABEL}). Upgrade to Pro under Settings > Billing for unlimited usage-billed CI`;

export interface GitForgeNamespace {
  /** As its owner spelled it. */
  slug: string;
  /** The namespace's page on the forge. */
  url: string;
  /** What a new repository starts as, unless its creator says otherwise. */
  defaultVisibility: GitForgeVisibility;
  createdAt: string;
  renamedAt: string | null;
}

export interface GitForgeUsage {
  repositories: number;
  publicRepositories: number;
  privateRepositories: number;
  /** Bytes of every repository's packs. */
  storageBytes: number;
  /** The part of `storageBytes` that private repositories hold: what the limits count. */
  privateStorageBytes: number;
}

export interface GitForgeOverview {
  /** The forge's origin (`https://ombud.io`). */
  forgeUrl: string;
  /** Null until someone with `git:admin` claims one. */
  namespace: GitForgeNamespace | null;
  plan: Exclude<GitForgePlan, "personal">;
  limits: GitForgeLimits;
  usage: GitForgeUsage;
  /**
   * The caller may claim a name on the reserved list (`infrawrench`, `admin`,
   * ...): a platform admin, for Infrawrench's own organisation. Absent from
   * an older server, which means no.
   */
  reservedNamesAllowed?: boolean;
}

export interface GitForgeRepositoryCi {
  /** A CI run status (`passed`, `failed`, `running`, ...); a newer server may send one this client does not know. */
  status: string;
  runId: string;
  sha: string;
}

export interface GitForgeRepository {
  id: string;
  name: string;
  /** `namespace/name`. */
  fullName: string;
  /** The repository's page on the forge. */
  url: string;
  description: string | null;
  visibility: GitForgeVisibility;
  archived: boolean;
  isFork: boolean;
  defaultBranch: string;
  /** Null until something is pushed. */
  pushedAt: string | null;
  /** The repository's open branch pages: its branches under review, and the ones forks propose to it. */
  openBranches: number;
  openIssues: number;
  sizeBytes: number;
  /** The latest CI run of the default branch, or null when CI has not run there. */
  ci: GitForgeRepositoryCi | null;
}

export interface GitForgeRepositoryList {
  repositories: GitForgeRepository[];
}

/** Where a refusal that a paid plan lifts sends its reader. */
export const GIT_FORGE_UPGRADE =
  "upgrade under Settings > Billing in the Infrawrench app, where an open source project can also verify for a free plan";

/**
 * Why an organisation on the free plan cannot take a short ("OG") namespace
 * of {@link GIT_SHORT_USERNAME_MAX_LENGTH} characters or fewer. Longer names
 * (7+ characters) are free for every organisation, and paid organisations can
 * claim any length. A short name claimed while the organisation was paying
 * stays: only claiming or renaming to a new short name asks.
 */
export const GIT_ORG_SHORT_NAME_PLAN_REQUIRED = `Short organisation names of 6 characters or fewer need a paid plan. Pick a name of 7 characters or more, or ${GIT_FORGE_UPGRADE}`;

/**
 * Alias kept for callers and tests importing the historical constant name.
 * Free organisations can now claim any valid non-OG name (7+ characters);
 * only short names of 6 characters or fewer require a paid plan.
 */
export const GIT_FORGE_NAMESPACE_PLAN_REQUIRED = GIT_ORG_SHORT_NAME_PLAN_REQUIRED;

/**
 * Why an organisation on `plan` cannot claim or rename to `slug`, or null
 * when it may. Without `slug`, checks whether the plan allows claiming *any*
 * namespace (always null now that free organisations get non-OG names).
 */
export function gitNamespaceClaimRefusal(
  plan: Exclude<GitForgePlan, "personal">,
  slug?: string,
  currentSlug?: string | null,
): string | null {
  if (plan === "paid") return null;
  if (slug === undefined) return null;
  if (currentSlug && currentSlug.toLowerCase() === slug.toLowerCase()) return null;
  return slug.length <= GIT_SHORT_USERNAME_MAX_LENGTH ? GIT_ORG_SHORT_NAME_PLAN_REQUIRED : null;
}

/** Whether `slug` is a short/OG name that a free organisation needs a paid plan to claim. */
export function gitOrgShortNameRequiresPlan(
  plan: Exclude<GitForgePlan, "personal">,
  slug: string,
  currentSlug?: string | null,
): boolean {
  return gitNamespaceClaimRefusal(plan, slug, currentSlug) !== null;
}

/**
 * Why a namespace may not take one more private repository, or null when it
 * may. A sentence for a person: the forge sends it as the 402's `error` and
 * shows it beside the choice it rules out.
 */
export function gitPrivateRepositoryLimitMessage(
  plan: GitForgePlan,
  privateRepositories: number,
  limits: GitForgeLimits = GIT_FORGE_LIMITS[plan],
): string | null {
  const limit = limits.privateRepositories;
  if (limit === null || privateRepositories < limit) return null;
  const count = `${limit} private ${limit === 1 ? "repository" : "repositories"}`;
  return plan === "personal"
    ? `A personal namespace includes ${count}. Make this one public, or keep it in an organisation`
    : `The free plan includes ${count}. Make this one public, or ${GIT_FORGE_UPGRADE}`;
}

/**
 * A person's username this short or shorter is paid for once. Longer ones are
 * free, and so is every organisation's name, whatever its length. Someone who
 * held a short username before the rule keeps it: only claiming one, or
 * changing to one, asks.
 */
export const GIT_SHORT_USERNAME_MAX_LENGTH = 6;
/** What a short username costs, once, in US cents. The Stripe price is the amount charged. */
export const GIT_SHORT_USERNAME_PRICE_CENTS = 5000;
/** {@link GIT_SHORT_USERNAME_PRICE_CENTS} as the forge and the docs word it. */
export const GIT_SHORT_USERNAME_PRICE_LABEL = "$50";
/**
 * The `lookup_key` of the one-time Stripe price, the same in live and test
 * mode, so the app finds it without being told its id.
 */
export const GIT_SHORT_USERNAME_LOOKUP_KEY = "git_short_username";
/** How long a short username is kept for the person who is paying for it. */
export const GIT_USERNAME_HOLD_MINUTES = 30;
/**
 * The app's route that opens the payment page, where the forge sends the
 * browser with a checkout token (`git-username-checkout-token.ts`) as
 * `?token=`. `/return` under it is where Stripe sends the browser back.
 */
export const GIT_USERNAME_CHECKOUT_PATH = "/api/git-username-checkout";
/**
 * What the app adds to the forge page it sends the browser back to:
 * `?checkout=return` after a payment, `?checkout=cancelled` when the person
 * left the payment page. The page reads what happened from the forge.
 */
export const GIT_USERNAME_CHECKOUT_PARAM = "checkout";

/**
 * Why a short username cannot be claimed or changed to without paying: the
 * forge's 402 `error`, and the hint beside the name as it is typed.
 */
export const GIT_SHORT_USERNAME_PAYMENT_REQUIRED = `Usernames of ${GIT_SHORT_USERNAME_MAX_LENGTH} characters or fewer cost ${GIT_SHORT_USERNAME_PRICE_LABEL}, paid once`;

/**
 * How long the note on a reserved username may be: who a platform admin is
 * keeping the name for (server-core `git/username-reservations.ts`).
 */
export const GIT_USERNAME_RESERVATION_NOTE_MAX_LENGTH = 200;

/**
 * What a person pays to take `username`, in cents, or null when it is free.
 * `current` is the username they hold: keeping it, or changing only its
 * case, is never paid for again.
 */
export function gitUsernamePriceCents(username: string, current?: string | null): number | null {
  if (username.length > GIT_SHORT_USERNAME_MAX_LENGTH) return null;
  if (current && current.toLowerCase() === username.toLowerCase()) return null;
  return GIT_SHORT_USERNAME_PRICE_CENTS;
}

/**
 * A workspace set up from the forge: an Infrawrench organisation on the Pro
 * plan, for a person who belongs to none, so their repositories have
 * somewhere to run CI and review agents. The forge asks for its name and
 * sends the browser to this route of the app with a checkout token
 * (`git-workspace-checkout-token.ts`) as `?token=`; the app opens the same
 * Pro Checkout its billing page opens and creates the organisation when the
 * payment settles. `/return` under it is where Stripe sends the browser back.
 */
export const GIT_WORKSPACE_CHECKOUT_PATH = "/api/git-workspace-checkout";
/**
 * What the app adds to the forge page it sends the browser back to:
 * `?workspace=return` once the workspace is paid for, `cancelled` when the
 * person left the payment page, `expired` and `unavailable` when there was no
 * payment page to show, `failed` when a payment went through and the
 * organisation could not be created. The page reads the organisation from
 * its session, never from the URL.
 */
export const GIT_WORKSPACE_CHECKOUT_PARAM = "workspace";
/** One Pro seat as the forge words the offer. The Stripe price is the amount charged. */
export const GIT_WORKSPACE_PRICE_LABEL = "$50 a month";
/** How long an organisation's name may be when it is given on the forge. */
export const GIT_WORKSPACE_NAME_MAX_LENGTH = 100;

/**
 * Why `name` cannot be an organisation's name, or null when it can. The
 * forge shows it under the field, and the checkout token refuses a name that
 * has one.
 */
export function gitWorkspaceNameProblem(name: string): string | null {
  if (name.trim() === "") return "Give the organisation a name";
  if (name !== name.trim()) return "The name cannot start or end with a space";
  if (name.length > GIT_WORKSPACE_NAME_MAX_LENGTH) {
    return `The name can be ${GIT_WORKSPACE_NAME_MAX_LENGTH} characters at most`;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) {
    return "The name cannot contain control characters";
  }
  return null;
}

/** `GET /git`: the namespace (or null), the plan's limits and the usage. */
export async function fetchGitForgeOverview(
  api: CloudFetch,
  orgId: string,
): Promise<GitForgeOverview> {
  const res = await api.org<GitForgeOverview>(orgId, "/git");
  if (!res) throw new Error("The server sent no Git overview");
  return res;
}

/** `GET /git/repositories`: most recently pushed first. */
export async function fetchGitForgeRepositories(
  api: CloudFetch,
  orgId: string,
): Promise<GitForgeRepository[]> {
  const res = await api.org<GitForgeRepositoryList>(orgId, "/git/repositories");
  return res?.repositories ?? [];
}

/** The forge page of a namespace, or of one of its repositories. */
export function gitForgeUrl(forgeUrl: string, namespace: string, repository?: string): string {
  const base = `${forgeUrl.replace(/\/+$/, "")}/${encodeURIComponent(namespace)}`;
  return repository === undefined ? base : `${base}/${encodeURIComponent(repository)}`;
}

/**
 * The query, on a namespace's page, that opens the forge's organisation-level
 * Cryptography tab: the repositories the reader can see, each with its
 * inventory. The app links here and shows nothing of it (the forge decides who
 * reads what). The forge's namespace page reads the same `tab` value.
 */
export const GIT_FORGE_CRYPTOGRAPHY_QUERY = "tab=cryptography";

/** A namespace's Cryptography tab on the forge. */
export function gitForgeCryptographyUrl(forgeUrl: string, namespace: string): string {
  return `${gitForgeUrl(forgeUrl, namespace)}?${GIT_FORGE_CRYPTOGRAPHY_QUERY}`;
}

/** `1.5 GiB`, `320 MiB`: binary units, since the limits are stated in GiB. */
export function formatGitForgeBytes(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const digits = unit === 0 || value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${Number(value.toFixed(digits))} ${units[unit]}`;
}
