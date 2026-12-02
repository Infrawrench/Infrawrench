import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getHostingProject,
  getHostingRelease,
  listHostingProjects,
  listHostingReleases,
  promoteHostingRelease,
  rollbackHostingRelease,
  type Account,
} from "@infrawrench/client-core";
import { useOrgApi } from "@/lib/auth/AuthProvider";
import { useLiveRefetch } from "@/lib/live";

/**
 * Hosting on the phone: read-only projects, releases and logs, plus the two
 * actions that matter away from a desk, rolling back and promoting. Every call
 * is client-core's Bearer wrapper over `/api/org/:orgId/hosting`, the same
 * routes web and desktop reach through the contract, so there is no mobile
 * copy of the wire shapes.
 *
 * Deploy progress is the `hosting` live topic: each screen refetches when it
 * moves (Neon Realtime where the server has it) and polls on `POLL_MS`
 * otherwise, as the web panels do.
 */
export const POLL_MS = 10_000;

export function useHostingProjects() {
  const { api, orgId } = useOrgApi();
  const query = useQuery({
    queryKey: ["hosting-projects", orgId],
    queryFn: () => listHostingProjects(api, orgId),
  });
  useLiveRefetch("hosting", {}, () => query.refetch(), { fallbackMs: POLL_MS });
  return query;
}

export function useHostingProject(projectId: string) {
  const { api, orgId } = useOrgApi();
  const query = useQuery({
    queryKey: ["hosting-project", orgId, projectId],
    queryFn: () => getHostingProject(api, orgId, projectId),
  });
  useLiveRefetch("hosting", {}, () => query.refetch(), { fallbackMs: POLL_MS });
  return query;
}

export function useHostingReleases(projectId: string, environmentId: string | null) {
  const { api, orgId } = useOrgApi();
  const query = useQuery({
    queryKey: ["hosting-releases", orgId, projectId, environmentId],
    queryFn: () => listHostingReleases(api, orgId, projectId, environmentId!, 50),
    enabled: environmentId !== null,
  });
  useLiveRefetch("hosting", {}, () => query.refetch(), {
    fallbackMs: POLL_MS,
    enabled: environmentId !== null,
  });
  return query;
}

export function useHostingRelease(projectId: string, releaseId: string) {
  const { api, orgId } = useOrgApi();
  const query = useQuery({
    queryKey: ["hosting-release", orgId, projectId, releaseId],
    queryFn: () => getHostingRelease(api, orgId, projectId, releaseId),
  });
  useLiveRefetch("hosting", {}, () => query.refetch(), { fallbackMs: POLL_MS });
  return query;
}

/**
 * Connected accounts by id, for naming a placement. Shares the Resources
 * tab's query key, so it is usually already cached. A failure only means a
 * placement reads "Connected account".
 */
export function useAccountNames(): Record<string, string> {
  const { api, orgId } = useOrgApi();
  const accounts = useQuery({
    queryKey: ["accounts", orgId],
    queryFn: () => api.org<Account[]>(orgId, "/accounts"),
    staleTime: 5 * 60_000,
  });
  const names: Record<string, string> = {};
  for (const account of accounts.data ?? []) names[account.id] = account.displayName;
  return names;
}

function useInvalidateHosting(projectId: string) {
  const { orgId } = useOrgApi();
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ["hosting-project", orgId, projectId] });
    void qc.invalidateQueries({ queryKey: ["hosting-releases", orgId, projectId] });
    void qc.invalidateQueries({ queryKey: ["hosting-release", orgId, projectId] });
    void qc.invalidateQueries({ queryKey: ["hosting-projects", orgId] });
  };
}

/** Flip the environment back to a retained release (`hosting:deploy`). */
export function useRollbackRelease(projectId: string) {
  const { api, orgId } = useOrgApi();
  const invalidate = useInvalidateHosting(projectId);
  return useMutation({
    mutationFn: (releaseId: string) => rollbackHostingRelease(api, orgId, projectId, releaseId),
    onSuccess: invalidate,
  });
}

/** Deploy a preview's release to production (`hosting:deploy`). */
export function usePromoteRelease(projectId: string) {
  const { api, orgId } = useOrgApi();
  const invalidate = useInvalidateHosting(projectId);
  return useMutation({
    mutationFn: (releaseId: string) => promoteHostingRelease(api, orgId, projectId, releaseId),
    onSuccess: invalidate,
  });
}
