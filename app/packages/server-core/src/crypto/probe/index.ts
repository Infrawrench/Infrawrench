import {
  runCryptoEndpointProbe,
  type CryptoEndpointProbeResult,
  type CryptoEndpointProbeTarget,
  type CryptoProbeOptions,
} from "@infrawrench/client-core";
import { EgressBlockedError, isBlockedIp, resolveDialAddress } from "../../egress-guard";
import { GatewayOnlyError, isEdgeRuntime } from "../../runtime/gateway-only";
import type { NodeProbeSockets } from "./driver";

/**
 * Active endpoint probes from the gateway: what a TLS or SSH endpoint of the
 * organisation's actually negotiates.
 *
 * The probe itself is client-core's (`crypto/probe/`); `./driver.ts` is its
 * sockets on Node. This file adds the one thing the server must: every
 * connection goes through the egress guard. The host is resolved once by
 * `resolveDialAddress`, which refuses a name with any answer outside the
 * policy; every connection of the probe dials that address, never the name
 * again; and the address each socket reached is checked once more before
 * anything is written.
 *
 * Gateway only: it opens raw TCP to arbitrary hosts. `node:net` and
 * `node:tls` are loaded on the first probe, so importing this module costs an
 * edge bundle nothing, and on the edge the call throws `GatewayOnlyError` for
 * the router to hand to the gateway.
 */

export type {
  CryptoEndpointProbeResult,
  CryptoEndpointProbeTarget,
  CryptoProbeErrorClass,
} from "@infrawrench/client-core";

export type CryptoEndpointProbe = (
  target: CryptoEndpointProbeTarget,
  options?: CryptoProbeOptions,
) => Promise<CryptoEndpointProbeResult>;

/** The guard's answer for a host, as the probe's transport wants it. */
const guardedResolve: NodeProbeSockets["resolveAddress"] = async (host, port) => {
  try {
    // No scope: a probe is never the local end of somebody's SSH tunnel, so
    // loopback has no exception here.
    return { ok: true, address: await resolveDialAddress(host, port, { label: "Endpoint" }) };
  } catch (error) {
    // The guard's message names the address; only the class is kept.
    return {
      ok: false,
      errorClass: error instanceof EgressBlockedError ? "blocked-address" : "dns",
    };
  }
};

/**
 * Build a probe. Production passes nothing and gets the egress guard; tests
 * replace `resolveAddress` and `checkAddress` to reach servers on loopback.
 */
export function createCryptoEndpointProbe(
  overrides: Partial<NodeProbeSockets> = {},
): CryptoEndpointProbe {
  let transport: Promise<import("@infrawrench/client-core").CryptoProbeTransport> | undefined;
  const load = async () => {
    const [net, tls, { createNodeProbeTransport }] = await Promise.all([
      import("node:net"),
      import("node:tls"),
      import("./driver"),
    ]);
    return createNodeProbeTransport({
      connectTcp: (options) => net.connect(options),
      connectTls: (options) => tls.connect(options),
      createSecureContext: (options) => tls.createSecureContext(options),
      resolveAddress: guardedResolve,
      checkAddress: (address) => !isBlockedIp(address),
      ...overrides,
    });
  };
  return async (target, options) => {
    if (isEdgeRuntime()) throw new GatewayOnlyError("Probing an endpoint");
    return runCryptoEndpointProbe(target, await (transport ??= load()), options);
  };
}

/**
 * Probe one endpoint through the egress guard. Always resolves off the edge:
 * a failure is a result with an `errorClass`, never a message.
 */
export const probeCryptoEndpoint: (
  target: { host: string; port: number; protocol: "tls" | "ssh" },
  options?: { timeoutMs?: number; signal?: AbortSignal },
) => Promise<CryptoEndpointProbeResult> = createCryptoEndpointProbe();
