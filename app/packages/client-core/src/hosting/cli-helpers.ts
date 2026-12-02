/**
 * Lookups the terminal surfaces share (the CLI, and anything else that takes
 * a project, an environment or a release by what a person types): which
 * project a word or a repository names, which environment a name or branch
 * names, what `rollback` goes back to when no release is named, and which
 * variables a service gets in an environment.
 *
 * Generic over the fields each one reads, so a caller can hand in rows it
 * decoded leniently (a newer server's enum value as anything but a string).
 */
import type { HostingVariable } from "./types";

/** What {@link matchHostingProject} answers: the one project, or every candidate. */
export interface HostingProjectMatch<T> {
  match: T | null;
  /** Every project the query could mean, when it is not exactly one. */
  candidates: T[];
}

/**
 * A project by id, slug or name (case-insensitive), else by a unique prefix
 * of its slug or name. Several matches at the same rank are ambiguous.
 */
export function matchHostingProject<
  T extends { readonly id: string; readonly slug: string; readonly name: string },
>(projects: readonly T[], query: string): HostingProjectMatch<T> {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return { match: null, candidates: [] };
  const byId = projects.find((p) => p.id === query.trim());
  if (byId) return { match: byId, candidates: [byId] };
  const exact = projects.filter(
    (p) => p.slug.toLowerCase() === wanted || p.name.toLowerCase() === wanted,
  );
  if (exact.length > 0) return { match: exact.length === 1 ? exact[0]! : null, candidates: exact };
  const prefix = projects.filter(
    (p) => p.slug.toLowerCase().startsWith(wanted) || p.name.toLowerCase().startsWith(wanted),
  );
  return { match: prefix.length === 1 ? prefix[0]! : null, candidates: prefix };
}

/**
 * `owner/name` of a git remote URL (HTTPS, `ssh://` or `git@host:owner/name`),
 * lower-cased, without `.git`; null for anything else.
 */
export function hostingRepositoryOfRemote(remote: string): string | null {
  let path: string;
  const scp = /^[^@/\s]+@[^:/\s]+:(?!\/)(.+)$/.exec(remote.trim());
  if (scp) path = scp[1]!;
  else {
    let url: URL;
    try {
      url = new URL(remote.trim());
    } catch {
      return null;
    }
    if (!["https:", "http:", "ssh:", "git:"].includes(url.protocol)) return null;
    path = url.pathname;
  }
  const parts = path
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .split("/")
    .filter(Boolean);
  if (parts.length !== 2) return null;
  return `${parts[0]}/${parts[1]}`.toLowerCase();
}

/** The projects that deploy from `repository` (`owner/name`, as {@link hostingRepositoryOfRemote} gives it). */
export function hostingProjectsForRepository<T extends { readonly repository: string | null }>(
  projects: readonly T[],
  repository: string,
): T[] {
  const wanted = repository.toLowerCase();
  return projects.filter((p) => p.repository !== null && p.repository.toLowerCase() === wanted);
}

/** An environment by id, name or branch (name and branch case-insensitive); null when none. */
export function matchHostingEnvironment<
  T extends { readonly id: string; readonly name: string; readonly branch: string | null },
>(environments: readonly T[], query: string): T | null {
  const trimmed = query.trim();
  const byId = environments.find((e) => e.id === trimmed);
  if (byId) return byId;
  const wanted = trimmed.toLowerCase();
  return (
    environments.find((e) => e.name.toLowerCase() === wanted) ??
    environments.find((e) => e.branch !== null && e.branch.toLowerCase() === wanted) ??
    null
  );
}

/**
 * The release a rollback goes to when none is named: the newest retained
 * release older than the live one whose window has not closed. `status` is
 * compared with the words `live` and `retained`; anything else (a value a
 * newer server added) is neither.
 */
export function hostingRollbackTarget<
  T extends {
    readonly number: number;
    readonly status: unknown;
    readonly retainedUntil: string | null;
  },
>(releases: readonly T[], now: number): T | null {
  const live = releases.find((r) => r.status === "live");
  const candidates = releases.filter((r) => {
    if (r.status !== "retained") return false;
    if (live && r.number >= live.number) return false;
    if (!r.retainedUntil) return false;
    const until = Date.parse(r.retainedUntil);
    return Number.isFinite(until) && until > now;
  });
  return candidates.sort((a, b) => b.number - a.number)[0] ?? null;
}

/**
 * The variables a service gets in an environment, one per name: the most
 * specific wins (environment and service, then service, then environment,
 * then project), the rule the deploy engine applies. `serviceId` null reads
 * what every service gets (project-wide and environment-wide rows only).
 * Sorted by name.
 */
export function hostingEffectiveVariables<
  T extends Pick<HostingVariable, "name" | "environmentId" | "serviceId">,
>(variables: readonly T[], environmentId: string, serviceId: string | null): T[] {
  const rank = (v: T) => (v.serviceId !== null ? 2 : 0) + (v.environmentId !== null ? 1 : 0);
  const byName = new Map<string, T>();
  for (const variable of variables) {
    if (variable.environmentId !== null && variable.environmentId !== environmentId) continue;
    if (variable.serviceId !== null && variable.serviceId !== serviceId) continue;
    const prior = byName.get(variable.name);
    if (!prior || rank(variable) > rank(prior)) byName.set(variable.name, variable);
  }
  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
