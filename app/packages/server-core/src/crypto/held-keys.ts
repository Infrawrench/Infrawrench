/**
 * The keys Infrawrench holds for an organisation, described for the
 * inventory. Classified on read from what is already stored in the clear (a
 * type word, a fingerprint): **nothing is decrypted and nothing new is
 * stored.**
 *
 * - Organisation SSH keys (`ssh_keys`): the stored `key_type`.
 * - Trusted SSH host keys (`ssh_host_keys`): only a fingerprint is stored,
 *   so the algorithm is `unknown` until a probe of the host lists what it
 *   offers.
 * - SSH tunnel keys (`ssh_tunnel_configs`): the private key is stored
 *   encrypted and is not read, so the algorithm is `unknown`.
 *
 * Not here, and why: a bastion holds no key of its own (it authenticates
 * with a token, of which only a hash is stored), and an account's credentials
 * are one encrypted blob whose shape only its plugin knows, so telling a
 * service-account key from an API token would mean decrypting it.
 */
import { eq } from "drizzle-orm";
import type { CryptoHeldKey } from "@infrawrench/client-core";
import { db } from "../db/client";
import { sshHostKeys, sshKeys, sshTunnelConfigs } from "../db/schema";

export const CRYPTO_HELD_KEY_STORES = {
  sshKeys: "ssh-keys",
  trustedHosts: "trusted-ssh-hosts",
  tunnels: "ssh-tunnels",
} as const;

export interface CryptoSshHost {
  host: string;
  port: number;
}

export interface CryptoHeldKeys {
  keys: CryptoHeldKey[];
  /** The SSH hosts the organisation already connects to: trusted hosts and tunnel hosts. */
  sshHosts: CryptoSshHost[];
}

/** Pure half: rows to held keys and SSH hosts. */
export function describeCryptoHeldKeys(rows: {
  sshKeys: readonly {
    id: string;
    name: string;
    keyType: string | null;
    fingerprint: string | null;
  }[];
  hostKeys: readonly { id: string; host: string; port: number; fingerprint: string }[];
  tunnels: readonly { id: string; sshHost: string; sshPort: number }[];
}): CryptoHeldKeys {
  const keys: CryptoHeldKey[] = [];
  const sshHosts: CryptoSshHost[] = [];
  for (const row of rows.sshKeys) {
    keys.push({
      store: CRYPTO_HELD_KEY_STORES.sshKeys,
      id: row.id,
      label: row.name,
      usage: "ssh-user-key",
      keyType: row.keyType,
      fingerprint: row.fingerprint,
      note: "The key's type was not recorded when it was added.",
    });
  }
  for (const row of rows.hostKeys) {
    keys.push({
      store: CRYPTO_HELD_KEY_STORES.trustedHosts,
      id: row.id,
      label: `${row.host}:${row.port}`,
      usage: "ssh-host-key",
      fingerprint: row.fingerprint,
      note: "Only the host key's fingerprint is stored. A probe of the host lists the algorithms it offers.",
    });
    sshHosts.push({ host: row.host, port: row.port });
  }
  for (const row of rows.tunnels) {
    keys.push({
      store: CRYPTO_HELD_KEY_STORES.tunnels,
      id: row.id,
      label: `${row.sshHost}:${row.sshPort}`,
      usage: "ssh-user-key",
      note: "The tunnel's key is stored encrypted and is not read for the inventory.",
    });
    sshHosts.push({ host: row.sshHost, port: row.sshPort });
  }
  return { keys, sshHosts };
}

/** The organisation's held keys and the SSH hosts it connects to. Postgres only. */
export async function listCryptoHeldKeys(organizationId: string): Promise<CryptoHeldKeys> {
  const [keyRows, hostRows, tunnelRows] = await Promise.all([
    db
      .select({
        id: sshKeys.id,
        name: sshKeys.name,
        keyType: sshKeys.keyType,
        fingerprint: sshKeys.fingerprint,
      })
      .from(sshKeys)
      .where(eq(sshKeys.organizationId, organizationId)),
    db
      .select({
        id: sshHostKeys.id,
        host: sshHostKeys.host,
        port: sshHostKeys.port,
        fingerprint: sshHostKeys.fingerprint,
      })
      .from(sshHostKeys)
      .where(eq(sshHostKeys.organizationId, organizationId)),
    db
      .select({
        id: sshTunnelConfigs.id,
        sshHost: sshTunnelConfigs.sshHost,
        sshPort: sshTunnelConfigs.sshPort,
      })
      .from(sshTunnelConfigs)
      .where(eq(sshTunnelConfigs.organizationId, organizationId)),
  ]);
  return describeCryptoHeldKeys({ sshKeys: keyRows, hostKeys: hostRows, tunnels: tunnelRows });
}
