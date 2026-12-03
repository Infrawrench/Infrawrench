/**
 * Reads of the quantum readiness API (`/api/org/:orgId/crypto`) over the
 * shared Bearer client, for the surfaces that use it (mobile). The wire
 * shapes are `./api.ts`; the endpoint definitions are
 * `@infrawrench/api-contract`'s `domains/crypto.ts`.
 *
 * All three are cheap and side-effect free: the server computes the
 * inventory over rows it already synced and probes it already stored, and
 * calls no provider.
 */
import type { CloudFetch } from "../fetch";
import type {
  CryptoAssetFilters,
  CryptoAssetListResponse,
  CryptoEndpointListResponse,
  CryptoSummaryResponse,
} from "./api";

/** `GET /crypto` (permission `resources:read`): the counts and the published deadlines. */
export async function fetchCryptoSummary(
  api: CloudFetch,
  orgId: string,
): Promise<CryptoSummaryResponse> {
  const res = await api.org<CryptoSummaryResponse>(orgId, "/crypto");
  if (!res) throw new Error("The quantum readiness summary came back empty");
  return res;
}

/** The query string of `GET /crypto/assets`, leaving out what is not set. */
export function cryptoAssetQuery(filters: CryptoAssetFilters = {}): string {
  const query = new URLSearchParams();
  if (filters.source) query.set("source", filters.source);
  if (filters.status) query.set("status", filters.status);
  if (filters.priority) query.set("priority", String(filters.priority));
  if (filters.accountId) query.set("accountId", filters.accountId);
  if (filters.dismissed) query.set("dismissed", "true");
  if (filters.limit) query.set("limit", String(filters.limit));
  const text = query.toString();
  return text ? `?${text}` : "";
}

/** `GET /crypto/assets` (permission `resources:read`): matching assets, most urgent first. */
export async function fetchCryptoAssets(
  api: CloudFetch,
  orgId: string,
  filters: CryptoAssetFilters = {},
): Promise<CryptoAssetListResponse> {
  const res = await api.org<CryptoAssetListResponse>(
    orgId,
    `/crypto/assets${cryptoAssetQuery(filters)}`,
  );
  if (!res) throw new Error("The cryptography asset list came back empty");
  return res;
}

/** `GET /crypto/endpoints` (permission `resources:read`): each endpoint with its latest probe. */
export async function fetchCryptoEndpoints(
  api: CloudFetch,
  orgId: string,
): Promise<CryptoEndpointListResponse> {
  const res = await api.org<CryptoEndpointListResponse>(orgId, "/crypto/endpoints");
  if (!res) throw new Error("The endpoint list came back empty");
  return res;
}
