import { decrypt, encrypt } from "@infrawrench/server-core/encryption";
import type { SecretSealer } from "./secrets";

/**
 * Secret files are sealed with the app's own `encrypt` under
 * `ENCRYPTION_MASTER_KEY` (which `nodejs_compat` puts in `process.env` from
 * the binding, in this object as in the Worker). The bytes travel as base64
 * through its string API; the stored form is `<iv>.<ciphertext>`. Only the
 * AAD-bound `v2:` form is ever opened, so nothing sealed without the AAD can
 * be passed off as a secret of this repository.
 */
export const SEALER: SecretSealer = {
  seal: async (plaintext: Uint8Array, aad: string): Promise<string> => {
    const sealed = await encrypt(Buffer.from(plaintext).toString("base64"), aad);
    return `${sealed.iv}.${sealed.ciphertext}`;
  },
  open: async (stored: string, aad: string): Promise<Uint8Array> => {
    const dot = stored.indexOf(".");
    const ciphertext = stored.slice(dot + 1);
    if (dot < 0 || !ciphertext.startsWith("v2:")) throw new Error("not a sealed secret");
    return new Uint8Array(
      Buffer.from(await decrypt(ciphertext, stored.slice(0, dot), aad), "base64"),
    );
  },
};
