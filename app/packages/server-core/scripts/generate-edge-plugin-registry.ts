/**
 * Regenerate what a Worker reads in place of the plugins themselves. Run
 * after changing any plugin's manifest, resource types or Terraform export:
 *
 * - `src/plugin-registry-edge.gen.json`, the metadata-only plugin registry
 *   the web edge Worker loads (see `src/plugin-loader.ts`);
 *   `edge-plugin-registry.test.ts` fails until it is current.
 * - `src/crypto/terraform-attributes.gen.json`, the static scanner's
 *   Terraform attribute map derived from the plugins' `crypto` field flags
 *   (see `src/crypto/terraform-attributes.ts`), which the forge's Worker
 *   reads; `crypto-terraform-attributes.test.ts` fails until it is current.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cryptoTerraformAttributes } from "@infrawrench/client-core";
import { serializeTerraformCryptoAttributes } from "../src/crypto/terraform-attributes";
import { BUNDLED_PLUGINS } from "../src/plugin-registry";
import { serializePluginsForEdge } from "../src/plugin-registry-edge-format";

const target = fileURLToPath(new URL("../src/plugin-registry-edge.gen.json", import.meta.url));
writeFileSync(target, JSON.stringify(serializePluginsForEdge(BUNDLED_PLUGINS)) + "\n");
console.log(`wrote ${BUNDLED_PLUGINS.length} plugins to ${target}`);

const attributes = serializeTerraformCryptoAttributes(
  cryptoTerraformAttributes(
    BUNDLED_PLUGINS.map((plugin) => ({
      id: plugin.manifest.id,
      resourceTypes: plugin.resourceTypes,
      terraformExport: plugin.terraformExport,
    })),
  ),
);
const attributesTarget = fileURLToPath(
  new URL("../src/crypto/terraform-attributes.gen.json", import.meta.url),
);
writeFileSync(attributesTarget, JSON.stringify(attributes, null, 2) + "\n");
console.log(
  `wrote ${Object.keys(attributes.attributes).length} Terraform resource types to ${attributesTarget}`,
);
