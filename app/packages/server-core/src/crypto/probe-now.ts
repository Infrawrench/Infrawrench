/**
 * "Probe now": one endpoint, probed in the request.
 *
 * Kept apart from `endpoints.ts` because this is the module that opens a
 * socket: the route that calls it is a gateway route
 * (`web/src/edge/gateway-routes.ts`, `NODE_ROUTES`), and nothing the edge
 * serves imports it. The connection itself, its timeouts and the egress
 * guard are `probe/`'s.
 */
import type { CryptoEndpoint } from "@infrawrench/client-core";
import {
  claimCryptoEndpointNow,
  getCryptoEndpoint,
  recordCryptoEndpointProbe,
  type CryptoEndpointRow,
} from "./endpoints";
import { GatewayOnlyError } from "../runtime/gateway-only";
import { probeCryptoEndpoint } from "./probe/index";

/** Probe a claimed endpoint and store what it saw. A probe that fails is a stored outcome, not a throw. */
export async function probeAndRecordCryptoEndpoint(
  endpoint: CryptoEndpointRow,
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<void> {
  const outcome = await probeCryptoEndpoint(
    { host: endpoint.host, port: endpoint.port, protocol: endpoint.protocol },
    options,
  ).catch((error: unknown) => {
    // On the edge the probe refuses to run; the router hands the request on.
    if (error instanceof GatewayOnlyError) throw error;
    // The probe reports its own failures as `errorClass`; a throw is a bug
    // in it. Record that the probe did not finish, and say nothing else.
    console.error(
      `[crypto] probe of endpoint ${endpoint.id} threw: ${error instanceof Error ? error.name : "unknown error"}`,
    );
    return {
      checkedAt: new Date(),
      hybridSupported: null,
      pqOnlySupported: null,
      errorClass: "probe-failed",
    };
  });
  await recordCryptoEndpointProbe(endpoint, outcome);
}

/**
 * Probe one of the organisation's endpoints now and return it with what the
 * probe saw. Refused (409) while probing is off, for a disabled endpoint,
 * and within the cooldown of its last probe.
 */
export async function probeCryptoEndpointNow(
  organizationId: string,
  endpointId: string,
): Promise<CryptoEndpoint> {
  const claimed = await claimCryptoEndpointNow(organizationId, endpointId);
  await probeAndRecordCryptoEndpoint(claimed);
  return getCryptoEndpoint(organizationId, endpointId);
}
