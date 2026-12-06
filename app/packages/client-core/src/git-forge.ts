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
  free: { privateRepositories: 3, privateStorageBytes: GIB, includedStorageBytes: GIB },
  paid: {
    privateRepositories: null,
    privateStorageBytes: 100 * GIB,
    includedStorageBytes: 10 * GIB,
  },
  personal: { privateRepositories: 5, privateStorageBytes: GIB, includedStorageBytes: GIB },
};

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
  /** The forge's origin (`https://git.infrawrench.com`). */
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

/**
 * A connection that can host an agent machine (`/api/org/:orgId/git/agent-machines`).
 * Which providers can is the plugins' to say, so everything a form shows of
 * one (its name for what it hosts, its models, its link) arrives here.
 */
export interface GitAgentMachineHost {
  accountId: string;
  /** The connection's own name. */
  name: string;
  pluginId: string;
  /** The provider's name for what it hosts. */
  label: string;
  /** Models the provider offers. The first is its default. */
  models: Array<{ id: string; label: string }>;
  /** Whether the provider can hold a machine to a spend limit. */
  spendLimit: boolean;
  helpLink: { label: string; url: string } | null;
}

/** What an organisation's agent machines run on and within. The limits are `GIT_AGENT_MACHINE_LIMITS`. */
export interface GitAgentMachineSettingsInput {
  enabled: boolean;
  /** The connection machines run on: one of the settings' `hosts`. */
  accountId: string | null;
  /** The provider's model name. Null is the provider's default. */
  model: string | null;
  /** The most machines running at once. */
  maxMachines: number;
  /** The most one machine may spend, in US cents. Null is no limit. */
  maxCostCents: number | null;
}

export interface GitAgentMachineSettings extends GitAgentMachineSettingsInput {
  /** The organisation's connections that can host an agent machine. */
  hosts: GitAgentMachineHost[];
  /** Machines that exist right now. */
  running: number;
  /** How long a machine with nothing to do is kept before it is destroyed. */
  idleMinutes: number;
}

/** Where a refusal that a paid plan lifts sends its reader. */
export const GIT_FORGE_UPGRADE =
  "upgrade under Settings > Billing in the Infrawrench app, where an open source project can also verify for a free plan";

/**
 * Why an organisation that is not on a paid plan cannot claim its namespace.
 * A person's own namespace needs no plan; an organisation's does. The forge
 * sends this as its 402's `error`, the app as its 400's, and both show it
 * where the claim form would be. A namespace claimed before the rule, or
 * while the organisation was paying, stays: only the first claim asks.
 */
export const GIT_FORGE_NAMESPACE_PLAN_REQUIRED = `Organisations on git.infrawrench.com need a paid plan. To claim a name, ${GIT_FORGE_UPGRADE}`;

/** {@link GIT_FORGE_NAMESPACE_PLAN_REQUIRED} for an organisation on this plan, or null when it may claim. */
export function gitNamespaceClaimRefusal(plan: Exclude<GitForgePlan, "personal">): string | null {
  return plan === "paid" ? null : GIT_FORGE_NAMESPACE_PLAN_REQUIRED;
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
export const GIT_WORKSPACE_PRICE_LABEL = "$20 a month";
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
