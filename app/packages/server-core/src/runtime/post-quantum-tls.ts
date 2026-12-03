/**
 * Post-quantum key exchange for every TLS connection a Node server process
 * makes: imported for its side effect, right after `kill-emudhra`, by each
 * Node entry (`web/server.ts`, `web/lambda/runtime.ts`, the poller and the
 * github-watcher).
 *
 * TLS traffic recorded today can be decrypted once a large quantum computer
 * breaks X25519, so a connection should agree its key with the hybrid
 * `X25519MLKEM768` group (ML-KEM-768, FIPS 203, beside X25519) whenever the
 * other end supports it. Node with its own OpenSSL 3.5 (the official builds
 * from 22.20 and 24) already does that by default. The Lambda image's Node
 * does not: it links Amazon Linux's system OpenSSL, which has ML-KEM but whose
 * default policy leaves the post-quantum groups out. Naming the groups here
 * makes every runtime behave the same.
 *
 * The `*` prefix sends a key share for both the hybrid group and X25519 in the
 * first flight, so a server without ML-KEM still answers in one round trip.
 * Where OpenSSL predates ML-KEM (or that group syntax) the list is refused,
 * and Node's default is left alone: such a runtime cannot do better.
 */
import tls from "node:tls";

/** The groups, in order of preference; both starred ones get a key share up front. */
export const POST_QUANTUM_TLS_GROUPS = "*X25519MLKEM768:*X25519:P-256:P-384";

/** Whether this process's OpenSSL accepts `groups` (has every group in it). */
export function tlsSupportsGroups(groups: string): boolean {
  try {
    tls.createSecureContext({ ecdhCurve: groups });
    return true;
  } catch {
    return false;
  }
}

/**
 * Makes `POST_QUANTUM_TLS_GROUPS` the default for every TLS context created
 * after this, unless something already chose groups of its own. Returns
 * whether the hybrid group is now the default.
 */
export function preferPostQuantumTls(): boolean {
  if (tls.DEFAULT_ECDH_CURVE === POST_QUANTUM_TLS_GROUPS) return true;
  if (tls.DEFAULT_ECDH_CURVE !== "auto") return false;
  if (!tlsSupportsGroups(POST_QUANTUM_TLS_GROUPS)) return false;
  tls.DEFAULT_ECDH_CURVE = POST_QUANTUM_TLS_GROUPS;
  return true;
}

preferPostQuantumTls();
