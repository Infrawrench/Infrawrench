import { useQuery } from "@tanstack/react-query";
import {
  fetchCryptoAssets,
  fetchCryptoEndpoints,
  fetchCryptoSummary,
} from "@infrawrench/client-core";
import { useOrgApi } from "@/lib/auth/AuthProvider";

/** How many of the most urgent vulnerable assets the screen lists. */
export const TOP_VULNERABLE_ASSETS = 25;

/**
 * The org's quantum readiness summary (`GET /crypto`): counts by status and
 * priority, the endpoints' states and the published deadlines with their
 * sources. Computed server-side from synced state; an ordinary read.
 */
export function useCryptoSummary() {
  const { api, orgId } = useOrgApi();
  return useQuery({
    queryKey: ["crypto", orgId, "summary"],
    queryFn: () => fetchCryptoSummary(api, orgId),
  });
}

/**
 * The most urgent vulnerable assets (`GET /crypto/assets?status=vulnerable`).
 * The server orders them, so the cap keeps the top of its list.
 *
 * A separate query from the summary on purpose: each section of the screen
 * owns its own failure.
 */
export function useVulnerableCryptoAssets() {
  const { api, orgId } = useOrgApi();
  return useQuery({
    queryKey: ["crypto", orgId, "assets", "vulnerable"],
    queryFn: () =>
      fetchCryptoAssets(api, orgId, { status: "vulnerable", limit: TOP_VULNERABLE_ASSETS }),
  });
}

/** The probed endpoints with what each one's latest probe saw (`GET /crypto/endpoints`). */
export function useCryptoEndpoints() {
  const { api, orgId } = useOrgApi();
  return useQuery({
    queryKey: ["crypto", orgId, "endpoints"],
    queryFn: () => fetchCryptoEndpoints(api, orgId),
  });
}
