/**
 * The cryptography scanner as the forge runs it: client-core's
 * (`crypto/scan`) with the Terraform attribute map.
 *
 * The map says which attribute of which Terraform resource type carries an
 * algorithm. It is plugin knowledge, derived from the plugins' `crypto`
 * field flags, and this Worker may not carry the plugins
 * (`__tests__/import-graph.test.ts`), so it is read as generated data:
 * server-core's `crypto/terraform-attributes.gen.json`, written by
 * `pnpm --filter @infrawrench/server-core generate:edge-plugins` and held
 * current by a test there. Nothing here names a provider.
 *
 * The map changes what a `.tf` file's scan finds, so it is part of the
 * version every stored result is kept under: a regenerated map reads as a
 * new scanner, and the blob cache (`crypto-cache.ts`) and the inventory
 * (`crypto-store.ts`) scan again rather than serve results the old map made.
 */
import { type CryptoScanOptions, SCANNER_VERSION } from "@infrawrench/client-core";
import {
  TERRAFORM_CRYPTO_ATTRIBUTES,
  TERRAFORM_CRYPTO_ATTRIBUTES_DIGEST,
} from "@infrawrench/server-core/crypto/terraform-attributes";

/** What the scanner is given beside a file: the same for a branch page's check and the inventory. */
export const FORGE_SCAN_OPTIONS: CryptoScanOptions = {
  terraformCryptoAttributes: TERRAFORM_CRYPTO_ATTRIBUTES,
};

/** The scanner's version and the attribute map's digest: what a stored result is kept under. */
export const FORGE_SCANNER_VERSION = `${SCANNER_VERSION}+tf.${TERRAFORM_CRYPTO_ATTRIBUTES_DIGEST}`;
