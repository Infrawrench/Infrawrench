import type { Socket } from "node:net";
import type { ConnectionOptions, TLSSocket } from "node:tls";
import type {
  CryptoProbeErrorClass,
  CryptoProbeExchange,
  CryptoProbeFailure,
  CryptoProbeTlsHandshake,
  CryptoProbeTransport,
} from "@infrawrench/client-core";

/**
 * The sockets of an endpoint probe on Node: a `CryptoProbeTransport` over
 * `node:net` and `node:tls`.
 *
 * Everything it touches is handed in, and it imports nothing but types, so
 * the same file serves two callers. The gateway (`./index.ts`) hands in the
 * egress guard; the `infrawrench crypto probe` command hands in a plain
 * resolver and connects from the user's machine. It must stay free of
 * server-core imports for that reason.
 *
 * What it guarantees whoever calls it:
 *  - every connection dials the one address `resolveAddress` returned, and
 *    the address the socket actually reached is passed to `checkAddress`
 *    before a byte is written or a TLS handshake starts;
 *  - a TLS connection is destroyed the moment its handshake completes, and
 *    nothing is ever written over it;
 *  - nothing of an error but its class leaves this file.
 */
export interface NodeProbeSockets {
  /** `net.connect`. */
  connectTcp(options: { host: string; port: number }): Socket;
  /** `tls.connect`. Always called with an already connected `socket`. */
  connectTls(options: ConnectionOptions): TLSSocket;
  /** `tls.createSecureContext`: throws for a group the TLS library does not know. */
  createSecureContext(options: { ecdhCurve: string }): unknown;
  /**
   * Resolve a host to the address to dial, refusing what the caller does not
   * connect to. A literal address comes back as it is.
   */
  resolveAddress(
    host: string,
    port: number,
  ): Promise<{ ok: true; address: string } | CryptoProbeFailure>;
  /** Whether the address a socket connected to is one the caller connects to. */
  checkAddress(address: string): boolean;
}

/** TLS library errors that mean the peer is not speaking TLS at all. */
const NOT_TLS =
  /WRONG_VERSION_NUMBER|PACKET_LENGTH_TOO_LONG|UNKNOWN_PROTOCOL|HTTP_REQUEST|HTTPS_PROXY_REQUEST|RECORD_LAYER_FAILURE|BAD_RECORD_TYPE|UNEXPECTED_EOF|RECORD_TOO_SMALL|INVALID_ALERT|WRONG_SSL_VERSION/;

/** The class of a socket or TLS error, from its code alone. The message is never read. */
export function classifyProbeError(error: unknown): CryptoProbeErrorClass {
  const code =
    typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
      ? error.code
      : "";
  if (code === "ECONNREFUSED") return "refused";
  if (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT" || code === "ABORT_ERR") return "timeout";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "EAI_FAIL") return "dns";
  // An unknown group makes tls.connect throw this before anything is sent.
  if (code === "ERR_CRYPTO_OPERATION_FAILED") return "unsupported";
  if (code.startsWith("ERR_SSL_")) {
    // ERR_SSL_SSL/TLS_ALERT_HANDSHAKE_FAILURE (OpenSSL 3.5), ERR_SSL_SSLV3_ALERT_… and
    // ERR_SSL_TLSV1_ALERT_… (3.0): an alert the peer sent.
    if (code.includes("_ALERT_")) return "tls-alert";
    if (NOT_TLS.test(code)) return "not-tls";
  }
  return "other";
}

function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

function fail(errorClass: CryptoProbeErrorClass): CryptoProbeFailure {
  return { ok: false, errorClass };
}

/** A failure for a signal that has fired. The probe says which of its two reasons it was. */
const CUT_SHORT = fail("timeout");

/**
 * Open a TCP connection to `address` and vet where it landed. Resolves with
 * the socket, which already has an `error` listener and is the caller's to
 * destroy.
 */
function open(
  sockets: NodeProbeSockets,
  address: string,
  port: number,
  signal: AbortSignal,
): Promise<{ ok: true; socket: Socket } | CryptoProbeFailure> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(CUT_SHORT);
    let socket: Socket;
    try {
      socket = sockets.connectTcp({ host: address, port });
    } catch (error) {
      return resolve(fail(classifyProbeError(error)));
    }
    let settled = false;
    const settle = (outcome: { ok: true; socket: Socket } | CryptoProbeFailure): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      if (!outcome.ok) socket.destroy();
      resolve(outcome);
    };
    const onAbort = (): void => settle(CUT_SHORT);
    signal.addEventListener("abort", onAbort, { once: true });
    // Stays for the socket's life: an error after settling must not be unhandled.
    socket.on("error", (error) => settle(fail(classifyProbeError(error))));
    socket.once("close", () => settle(fail("other")));
    socket.once("connect", () => {
      const reached = socket.remoteAddress;
      if (reached === undefined || !sockets.checkAddress(reached)) {
        return settle(fail("blocked-address"));
      }
      settle({ ok: true, socket });
    });
  });
}

export function createNodeProbeTransport(sockets: NodeProbeSockets): CryptoProbeTransport {
  const groupSupport = new Map<string, boolean>();

  const supportsTlsGroups = (groups: readonly string[]): boolean => {
    const list = groups.join(":");
    let known = groupSupport.get(list);
    if (known === undefined) {
      try {
        sockets.createSecureContext({ ecdhCurve: list });
        known = true;
      } catch {
        known = false;
      }
      groupSupport.set(list, known);
    }
    return known;
  };

  const resolve: CryptoProbeTransport["resolve"] = (host, port, signal) =>
    new Promise((done) => {
      if (signal.aborted) return done(CUT_SHORT);
      const onAbort = (): void => done(CUT_SHORT);
      signal.addEventListener("abort", onAbort, { once: true });
      sockets
        .resolveAddress(host, port)
        .then(done, () => done(fail("dns")))
        .finally(() => signal.removeEventListener("abort", onAbort));
    });

  const tlsHandshake: CryptoProbeTransport["tlsHandshake"] = async (request) => {
    const opened = await open(sockets, request.address, request.port, request.signal);
    if (!opened.ok) return opened;
    const tcp = opened.socket;
    return new Promise<CryptoProbeTlsHandshake | CryptoProbeFailure>((done) => {
      let secure: TLSSocket | undefined;
      let settled = false;
      const settle = (outcome: CryptoProbeTlsHandshake | CryptoProbeFailure): void => {
        if (settled) return;
        settled = true;
        request.signal.removeEventListener("abort", onAbort);
        secure?.destroy();
        tcp.destroy();
        done(outcome);
      };
      const onAbort = (): void => settle(CUT_SHORT);
      request.signal.addEventListener("abort", onAbort, { once: true });
      if (request.signal.aborted) return settle(CUT_SHORT);
      tcp.once("close", () => settle(fail("other")));
      tcp.on("error", (error) => settle(fail(classifyProbeError(error))));

      const options: ConnectionOptions = {
        socket: tcp,
        // The probe reads what the endpoint negotiates and sends nothing, so
        // an expired or private certificate is still an answer.
        rejectUnauthorized: false,
      };
      // RFC 6066: no SNI for an address.
      if (!isIpLiteral(request.serverName)) options.servername = request.serverName;
      if (request.groups) {
        options.ecdhCurve = request.groups.join(":");
        options.minVersion = "TLSv1.3";
      }
      try {
        secure = sockets.connectTls(options);
      } catch (error) {
        return settle(fail(classifyProbeError(error)));
      }
      const connected = secure;
      connected.on("error", (error) => settle(fail(classifyProbeError(error))));
      connected.once("secureConnect", () => {
        const outcome: CryptoProbeTlsHandshake = { ok: true, version: connected.getProtocol() };
        // `{}` for RSA key exchange and, before Node 24.19, for a hybrid group.
        const key = connected.getEphemeralKeyInfo() as { name?: unknown } | null;
        if (key && typeof key.name === "string" && key.name !== "") outcome.group = key.name;
        const raw: unknown = connected.getPeerCertificate()?.raw;
        // Copied, so the socket's buffer can go; bounded, so a huge chain entry cannot stay.
        if (raw instanceof Uint8Array && raw.length > 0 && raw.length <= 65_536) {
          outcome.certificateDer = Uint8Array.from(raw);
        }
        settle(outcome);
      });
    });
  };

  const exchange: CryptoProbeTransport["exchange"] = async (request) => {
    const opened = await open(sockets, request.address, request.port, request.signal);
    if (!opened.ok) return { bytes: new Uint8Array(0), errorClass: opened.errorClass };
    const socket = opened.socket;
    return new Promise<CryptoProbeExchange>((done) => {
      const chunks: Uint8Array[] = [];
      let received = 0;
      let settled = false;
      const joined = (): Uint8Array => {
        const bytes = new Uint8Array(received);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
        return bytes;
      };
      const settle = (errorClass?: CryptoProbeErrorClass): void => {
        if (settled) return;
        settled = true;
        request.signal.removeEventListener("abort", onAbort);
        socket.destroy();
        const bytes = joined();
        done(errorClass === undefined ? { bytes } : { bytes, errorClass });
      };
      const onAbort = (): void => settle("timeout");
      request.signal.addEventListener("abort", onAbort, { once: true });
      if (request.signal.aborted) return settle("timeout");
      socket.on("error", (error) => settle(classifyProbeError(error)));
      socket.once("end", () => settle());
      socket.once("close", () => settle());
      socket.on("data", (chunk: Uint8Array) => {
        if (settled) return;
        const room = request.maxBytes - received;
        const kept = chunk.length > room ? chunk.subarray(0, room) : chunk;
        chunks.push(kept);
        received += kept.length;
        if (received >= request.maxBytes || request.complete(joined())) settle();
      });
      socket.write(request.send);
    });
  };

  return {
    resolve,
    supportsTlsGroups,
    tlsHandshake,
    exchange,
    randomBytes: (length) => globalThis.crypto.getRandomValues(new Uint8Array(length)),
  };
}
