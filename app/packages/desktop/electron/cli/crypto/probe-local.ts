// The sockets of `infrawrench crypto probe`: client-core's endpoint probe
// over `node:net` and `node:tls`, connecting from the machine the command
// runs on. That is the point of the command: it reaches the internal hosts
// the cloud prober refuses (private addresses, loopback, a VPN).
//
// `./probe-driver.ts` is a byte-for-byte copy of server-core's
// `crypto/probe/driver.ts`, because the desktop cannot depend on server-core
// (`electron/__tests__/cli-crypto.test.ts` holds the two in step). The
// gateway hands that driver its egress guard; this hands it a plain resolver
// and allows every address, since the person at the terminal named the host.
//
// Which hybrid groups the TLS library knows is found out by asking it
// (`createSecureContext`, in the driver): OpenSSL 3.5 knows them all,
// Electron's BoringSSL knows `X25519MLKEM768` only, and Node before 22.20
// knows none. For a group it lacks, the probe sends client-core's hand-written
// ClientHello instead, so every runtime reaches the same answer.
import { lookup } from "node:dns/promises";
import net from "node:net";
import tls from "node:tls";
import type { CryptoProbeTransport } from "@infrawrench/client-core" with {
  "resolution-mode": "import",
};
import { createNodeProbeTransport } from "./probe-driver";

export function createLocalProbeTransport(): CryptoProbeTransport {
  return createNodeProbeTransport({
    connectTcp: (options) => net.connect(options),
    connectTls: (options) => tls.connect(options),
    createSecureContext: (options) => tls.createSecureContext(options),
    resolveAddress: async (host) => {
      if (net.isIP(host) !== 0) return { ok: true, address: host };
      try {
        // The system resolver, hosts file included: what `ssh` and a browser
        // on this machine would dial.
        const { address } = await lookup(host);
        return { ok: true, address };
      } catch {
        return { ok: false, errorClass: "dns" };
      }
    },
    checkAddress: () => true,
  });
}
