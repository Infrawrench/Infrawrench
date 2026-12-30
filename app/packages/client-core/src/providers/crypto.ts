/**
 * The `crypto` flag on a field or output: this value says which public-key
 * cryptography a resource uses, so the host can place it in the quantum
 * readiness inventory without knowing the provider. The host reads synced
 * values only and never calls the provider for them.
 *
 * - `certificate-key`: the key algorithm of a certificate (ACM `KeyAlgorithm`,
 *   a PEM certificate).
 * - `stored-key`: a key held by a key service (KMS `KeySpec`, Key Vault `kty`).
 * - `tls-policy`: a named TLS policy that fixes the key exchange groups on
 *   offer (an ELB `SslPolicy`).
 * - `ssh-key`: a user or deploy SSH public key, or its type.
 * - `ssh-host-key`: an SSH server's host key, or its type.
 * - `kex-setting`: a setting that turns hybrid key exchange on or off.
 * - `endpoint`: a public hostname the host may probe for what it negotiates.
 */
export type CryptoFieldRole =
  | "certificate-key"
  | "stored-key"
  | "tls-policy"
  | "ssh-key"
  | "ssh-host-key"
  | "kex-setting"
  | "endpoint";

export interface CryptoFieldFlag {
  role: CryptoFieldRole;
  /**
   * The plugin's own vocabulary mapped to normalised algorithm names, for a
   * value that is not itself an algorithm: an ELB policy name to the groups
   * it offers, a setting's `"on"` to `"X25519MLKEM768"`. Each entry is one
   * algorithm or the list a policy offers. Without `values` the stored value
   * is read as an algorithm name, an OpenSSH public key or a PEM the core
   * can parse.
   */
  values?: Readonly<Record<string, string | readonly string[]>>;
  /** For `endpoint`: the port to probe. TLS on 443 when absent. */
  port?: number;
  /** For `endpoint`: which handshake the port speaks. `tls` when absent. */
  protocol?: "tls" | "ssh";
}
