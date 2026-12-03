/**
 * The scanner's Terraform attribute map on the server: which attribute of
 * which Terraform resource type carries an algorithm, derived from the
 * bundled plugins' `crypto` field flags (`cryptoTerraformAttributes`,
 * client-core). The host names no attribute itself.
 *
 * On the web edge Worker the plugins are metadata only (no
 * `terraformExport`), so the map is empty there and Terraform files are
 * scanned by the scanner's other rules alone. The watcher and the gateway
 * have the plugin code.
 */
import {
  cryptoTerraformAttributes,
  type TerraformCryptoAttributes,
} from "@infrawrench/client-core";

import { loadPlugins } from "../plugin-loader.js";

let cached: Promise<TerraformCryptoAttributes> | null = null;

export function loadTerraformCryptoAttributes(): Promise<TerraformCryptoAttributes> {
  cached ??= loadPlugins()
    .then((plugins) =>
      cryptoTerraformAttributes(
        plugins.map((p) => ({
          id: p.plugin.manifest.id,
          resourceTypes: p.plugin.resourceTypes,
          terraformExport: p.plugin.terraformExport,
        })),
      ),
    )
    .catch((err) => {
      cached = null;
      console.warn("[code-crypto] could not derive the Terraform attribute map:", err);
      return new Map() as TerraformCryptoAttributes;
    });
  return cached;
}
