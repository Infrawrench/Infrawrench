import {
  interpretSshProbe,
  interpretTlsProbe,
  type CryptoEndpointProbeResult,
  type CryptoEndpointProbeTarget,
  type CryptoProbeErrorClass,
  type CryptoProbeFindings,
  type TlsProbeObservation,
} from "./result";
import { SSH_HELLO_MAX_BYTES, SSH_PROBE_IDENTIFICATION, parseSshServerHello } from "./ssh-wire";
import {
  TLS_NAMED_GROUPS,
  TLS_PROBE_HYBRID_GROUPS,
  TLS_PROBE_PQ_GROUPS,
  type TlsNamedGroup,
} from "./tls-groups";
import { buildTlsClientHello, parseTlsServerReply, type TlsServerReply } from "./tls-wire";

/**
 * One endpoint probe, start to finish, with the sockets left to the caller.
 *
 * This file decides what to ask and what the answers mean; a
 * {@link CryptoProbeTransport} opens the connections. The gateway's transport
 * sends every connection through the egress guard, and the CLI's connects
 * from the user's machine, so both run the same probe. Nothing here imports a
 * socket API: timers and `AbortSignal` are all it needs from the runtime.
 */

export const CRYPTO_PROBE_DEFAULT_TIMEOUT_MS = 8_000;

export interface CryptoProbeFailure {
  ok: false;
  errorClass: CryptoProbeErrorClass;
}

export interface CryptoProbeTlsHandshake {
  ok: true;
  /** `TLSv1.3` and so on, or `null` when the stack does not say. */
  version: string | null;
  /** The negotiated group, when the stack reports one. */
  group?: string | undefined;
  /** The leaf certificate, DER. */
  certificateDer?: Uint8Array | undefined;
}

export interface CryptoProbeExchange {
  /** Everything read before the exchange ended, possibly nothing. */
  bytes: Uint8Array;
  /** Set when the connection failed or ran out of time, whatever was read before. */
  errorClass?: CryptoProbeErrorClass | undefined;
}

/** The connections a probe needs. Every method reports failure as a class and never throws. */
export interface CryptoProbeTransport {
  /**
   * Resolve `host` once and return the address every connection of this
   * probe then dials. A transport that restricts destinations refuses here
   * (`blocked-address`) and checks again on each connected socket.
   */
  resolve(
    host: string,
    port: number,
    signal: AbortSignal,
  ): Promise<{ ok: true; address: string } | CryptoProbeFailure>;
  /** Whether the runtime's TLS stack can offer every one of these groups. */
  supportsTlsGroups(groups: readonly string[]): boolean;
  /**
   * A full TLS handshake, closed the moment it completes. With `groups`, the
   * stack offers exactly those and TLS 1.3 only; without, its defaults. The
   * certificate is not verified: the probe reads what the endpoint
   * negotiates, sends nothing over the connection and trusts nothing it reads.
   */
  tlsHandshake(request: {
    address: string;
    port: number;
    /** For SNI. An IP literal sends none. */
    serverName: string;
    groups?: readonly string[] | undefined;
    signal: AbortSignal;
  }): Promise<CryptoProbeTlsHandshake | CryptoProbeFailure>;
  /**
   * Connect, write `send`, read until `complete` says the reply is whole, the
   * peer closes, or `maxBytes` have arrived, then close.
   */
  exchange(request: {
    address: string;
    port: number;
    send: Uint8Array;
    maxBytes: number;
    complete: (received: Uint8Array) => boolean;
    signal: AbortSignal;
  }): Promise<CryptoProbeExchange>;
  randomBytes(length: number): Uint8Array;
}

export interface CryptoProbeOptions {
  /** For the whole probe, every connection included. Default 8 seconds. */
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
}

const X25519 = TLS_NAMED_GROUPS.x25519;
/** A ServerHello with the largest hybrid share is under 2 kB; the rest of the flight is not needed. */
const TLS_REPLY_MAX_BYTES = 20_000;

const NO_ANSWER: CryptoProbeFindings = { hybridSupported: null, pqOnlySupported: null };

interface Connection {
  address: string;
  port: number;
  host: string;
  signal: AbortSignal;
  transport: CryptoProbeTransport;
}

async function rawHello(
  c: Connection,
  groups: readonly TlsNamedGroup[],
  share: "x25519" | null,
): Promise<TlsServerReply> {
  // Out of time: no new connection is opened.
  if (c.signal.aborted) return { kind: "incomplete" };
  const hello = buildTlsClientHello({
    serverName: c.host,
    groups: groups.map((name) => TLS_NAMED_GROUPS[name]),
    keyShare: share ? { group: X25519, key: c.transport.randomBytes(32) } : null,
    random: c.transport.randomBytes(32),
    sessionId: c.transport.randomBytes(32),
  });
  const { bytes } = await c.transport.exchange({
    address: c.address,
    port: c.port,
    send: hello,
    maxBytes: TLS_REPLY_MAX_BYTES,
    complete: (received) => parseTlsServerReply(received).kind !== "incomplete",
    signal: c.signal,
  });
  return parseTlsServerReply(bytes);
}

async function probeTls(c: Connection): Promise<CryptoProbeFindings> {
  const first = await c.transport.tlsHandshake({
    address: c.address,
    port: c.port,
    serverName: c.host,
    signal: c.signal,
  });
  if (!first.ok) return { ...NO_ANSWER, errorClass: first.errorClass };

  const observation: {
    -readonly [K in keyof TlsProbeObservation]: TlsProbeObservation[K];
  } & { hybridGroups: Record<string, boolean | null> } = {
    version: first.version,
    reportedGroup: first.group,
    certificateDer: first.certificateDer,
    hybridGroups: {},
  };
  // Nothing below exists before TLS 1.3, so an older endpoint is not asked again.
  if (first.version !== "TLSv1.3") return interpretTlsProbe(observation);

  /**
   * Does a server that is sent no key share pick a group with a
   * HelloRetryRequest, as RFC 8446 says it must? Asked with X25519, which a
   * TLS 1.3 server all but certainly has. Only a server that does can be
   * believed when it refuses another group asked for the same way.
   */
  let selectsByRetry: Promise<boolean> | undefined;
  const serverSelectsByRetry = (): Promise<boolean> =>
    (selectsByRetry ??= rawHello(c, ["x25519"], null).then(
      (reply) => reply.kind === "hello-retry-request" && reply.group === X25519,
    ));

  /** Ask for exactly these groups with a hand-written hello and no key share. */
  const askRaw = async (groups: readonly TlsNamedGroup[]): Promise<boolean | null> => {
    const reply = await rawHello(c, groups, null);
    if (
      reply.kind === "hello-retry-request" &&
      groups.some((name) => TLS_NAMED_GROUPS[name] === reply.group)
    ) {
      return true;
    }
    if (reply.kind === "alert") return (await serverSelectsByRetry()) ? false : null;
    return null;
  };

  /**
   * Offer exactly these groups and take the outcome as the answer, never a
   * group name read back from the stack (Node 22 reports none for a hybrid).
   * Through the runtime's TLS stack when it has the groups; by hand when it
   * does not, or when the stack failed for a reason of its own.
   */
  const ask = async (groups: readonly TlsNamedGroup[]): Promise<boolean | null> => {
    if (c.signal.aborted) return null;
    if (c.transport.supportsTlsGroups(groups)) {
      const handshake = await c.transport.tlsHandshake({
        address: c.address,
        port: c.port,
        serverName: c.host,
        groups,
        signal: c.signal,
      });
      if (handshake.ok) return true;
      // The same server finished a TLS 1.3 handshake a moment ago, so an
      // alert now is its answer to this offer.
      if (handshake.errorClass === "tls-alert") return false;
      if (handshake.errorClass !== "unsupported" && handshake.errorClass !== "other") return null;
    }
    return askRaw(groups);
  };

  const [recommended, ...siblings] = TLS_PROBE_HYBRID_GROUPS;
  const [hybrid, pqOnly] = await Promise.all([ask([recommended]), ask(TLS_PROBE_PQ_GROUPS)]);
  observation.hybridGroups[recommended] = hybrid;
  observation.pqOnly = pqOnly;
  if (hybrid !== true) {
    const answers = await Promise.all(siblings.map((group) => ask([group])));
    siblings.forEach((group, i) => (observation.hybridGroups[group] = answers[i]!));
  }

  const answers = Object.values(observation.hybridGroups);
  if (!answers.includes(true) && answers.includes(null) && !c.signal.aborted) {
    // No clear answer either way. List the hybrid groups first with only an
    // X25519 share: a retry request for one of them is a yes, and a server
    // that answers with X25519 has told us nothing about the others.
    const reply = await rawHello(c, [...TLS_PROBE_HYBRID_GROUPS, "x25519"], "x25519");
    if (reply.kind === "hello-retry-request") {
      const chosen = TLS_PROBE_HYBRID_GROUPS.find((name) => TLS_NAMED_GROUPS[name] === reply.group);
      if (chosen) observation.hybridGroups[chosen] = true;
    } else if (reply.kind === "server-hello" && reply.group === X25519) {
      observation.hybridUnconfirmed = true;
    }
  }
  return interpretTlsProbe(observation);
}

async function probeSsh(c: Connection): Promise<CryptoProbeFindings> {
  const ascii = new Uint8Array(SSH_PROBE_IDENTIFICATION.length);
  for (let i = 0; i < ascii.length; i++) ascii[i] = SSH_PROBE_IDENTIFICATION.charCodeAt(i);
  const { bytes, errorClass } = await c.transport.exchange({
    address: c.address,
    port: c.port,
    send: ascii,
    maxBytes: SSH_HELLO_MAX_BYTES,
    complete: (received) => parseSshServerHello(received).kind !== "incomplete",
    signal: c.signal,
  });
  const hello = parseSshServerHello(bytes);
  if (hello.kind === "hello") return interpretSshProbe(hello);
  if (hello.kind === "incomplete" && hello.banner !== undefined) {
    // An SSH server that identified itself and sent no KEXINIT in time.
    return {
      ...interpretSshProbe({ banner: hello.banner, kexInit: null }),
      errorClass: errorClass ?? "other",
    };
  }
  // Nothing at all is whatever the connection failed with; anything else is not SSH.
  return { ...NO_ANSWER, errorClass: bytes.length === 0 ? (errorClass ?? "not-ssh") : "not-ssh" };
}

/**
 * Probe one endpoint. Always resolves: a failure is a result with an
 * `errorClass`. The whole probe shares one deadline.
 */
export async function runCryptoEndpointProbe(
  target: CryptoEndpointProbeTarget,
  transport: CryptoProbeTransport,
  options: CryptoProbeOptions = {},
): Promise<CryptoEndpointProbeResult> {
  const checkedAt = new Date();
  const finish = (findings: CryptoProbeFindings): CryptoEndpointProbeResult => ({
    protocol: target.protocol,
    checkedAt,
    ...findings,
  });

  const host = target.host.trim().replace(/^\[(.*)\]$/, "$1");
  if (
    host === "" ||
    host.length > 253 ||
    /[\s/@?#]/.test(host) ||
    !Number.isInteger(target.port) ||
    target.port < 1 ||
    target.port > 65_535 ||
    (target.protocol !== "tls" && target.protocol !== "ssh")
  ) {
    return finish({ ...NO_ANSWER, errorClass: "unsupported" });
  }

  const requested = options.timeoutMs ?? CRYPTO_PROBE_DEFAULT_TIMEOUT_MS;
  const timeoutMs = Number.isFinite(requested)
    ? Math.min(Math.max(requested, 100), 60_000)
    : CRYPTO_PROBE_DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = (): void => controller.abort();
  if (options.signal?.aborted) controller.abort();
  else options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    if (controller.signal.aborted) return finish({ ...NO_ANSWER, errorClass: "other" });
    const resolved = await transport.resolve(host, target.port, controller.signal);
    if (!resolved.ok) return finish({ ...NO_ANSWER, errorClass: resolved.errorClass });
    const connection: Connection = {
      address: resolved.address,
      port: target.port,
      host,
      signal: controller.signal,
      transport,
    };
    const findings = await (target.protocol === "tls"
      ? probeTls(connection)
      : probeSsh(connection));
    // Cut short: say so, and keep what was read before.
    if (controller.signal.aborted && findings.errorClass === undefined) {
      const unanswered = findings.hybridSupported === null || findings.pqOnlySupported === null;
      if (unanswered) findings.errorClass = timedOut ? "timeout" : "other";
    }
    if (controller.signal.aborted && !timedOut && findings.errorClass === "timeout") {
      // The caller gave up; the endpoint was not slow.
      findings.errorClass = "other";
    }
    return finish(findings);
  } catch {
    // A transport is not meant to throw. If one does, its message stays here.
    return finish({ ...NO_ANSWER, errorClass: "other" });
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}
