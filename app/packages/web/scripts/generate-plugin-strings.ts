/**
 * Regenerates `app/packages/ui/src/i18n/plugin-strings.gen.ts` from the plugin
 * registry, so `gt translate` can extract plugin-provided UI strings (display
 * names, resource type labels, field/output labels, descriptions) into both
 * apps' translation catalogs.
 *
 * Plugin metadata is data shared with the server, CLI and API, so the plugin
 * packages themselves are never marked up for translation. Instead this
 * manifest feeds the CLI, and the UI translates the *values* at render time
 * through gt-react's runtime content hashing: the hash of a rendered data
 * string matches the hash extracted here as long as the text is identical,
 * which this generator guarantees by reading the same registry the server
 * ships. Run it (and commit the result) whenever plugin metadata changes:
 *
 *   pnpm --filter @infrawrench/web generate:plugin-strings
 *
 * `pnpm --filter @infrawrench/web translate` runs it automatically first.
 */
import { writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { BUNDLED_PLUGINS } from "@infrawrench/server-core/plugin-registry";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUTPUT = resolve(__dirname, "../../ui/src/i18n/plugin-strings.gen.ts");

const strings = new Set<string>();
const add = (value: string | undefined) => {
  if (!value || !value.trim()) return;
  // Braces read as ICU variables and angle brackets as ICU tags to gt, so a
  // data string containing either could never round-trip cleanly ("{account}"
  // fails interpolation at render, "<registry>" fails ICU validation at
  // extraction). Both only occur in technical id-format descriptions that
  // shouldn't be translated anyway: leave them out of the catalog.
  if (/[{}<>]/.test(value)) return;
  strings.add(value);
};

for (const plugin of BUNDLED_PLUGINS) {
  const manifest = plugin.manifest;
  add(manifest.displayName);
  add(manifest.sshTunnel?.label);
  add(manifest.description);
  add(manifest.sshInstall?.description);
  for (const message of manifest.sshInstall?.messages ?? []) add(message);
  // Warehouse sink copy shown on the cost export destination picker.
  add(manifest.jitAccess?.scopeLabel);
  add(manifest.jitAccess?.roleLabel);
  add(manifest.jitAccess?.principalLabel);
  add(manifest.jitAccess?.description);
  add(manifest.secretScanning?.label);
  add(manifest.secretScanning?.description);
  for (const format of manifest.tokenFormats ?? []) add(format.label);
  for (const kind of manifest.ciExecutor?.kinds ?? []) {
    add(kind.label);
    add(kind.regionLabel);
  }
  add(manifest.ciExecutor?.helpLink?.label);
  // Hosting: the target names on a service's placement and the permissions link.
  for (const target of manifest.deployTarget?.targets ?? []) add(target.label);
  add(manifest.deployTarget?.helpLink?.label);
  add(manifest.ciCredential?.description);
  add(manifest.warehouseSink?.label);
  add(manifest.warehouseSink?.description);
  for (const field of manifest.warehouseSink?.targetFields ?? []) {
    add(field.label);
    add(field.description);
    add(field.placeholder);
    add(field.emptyLabel);
  }
  // The business-metric importer form, rendered generically by the shared
  // importer editor through useDataString.
  const metricSource = manifest.businessMetricSource;
  if (metricSource) {
    add(metricSource.label);
    add(metricSource.description);
    for (const field of metricSource.fields) {
      add(field.label);
      add(field.description);
      for (const option of field.options ?? []) add(option.label);
    }
  }
  for (const field of manifest.credentialFields) {
    add(field.label);
    add(field.description);
    add(field.helpLink?.label);
    for (const region of field.regions ?? []) {
      add(region.label);
      add(region.location);
    }
  }
  // Price catalog: service labels and the source name are rendered through
  // useDataString on the Price catalog tab. Region labels are provider
  // proper names, left as they are.
  add(manifest.priceCatalog?.source.name);
  for (const service of manifest.priceCatalog?.services ?? []) add(service.label);
  for (const kind of manifest.aiRequestLogs?.sourceKinds ?? []) {
    add(kind.label);
    add(kind.description);
    add(kind.locationLabel);
  }
  // Idle rules: the label, description and threshold labels are rendered
  // through useDataString on Potential savings and in the Idle rules form.
  for (const rule of manifest.idleFindings?.rules ?? []) {
    add(rule.label);
    add(rule.description);
    for (const threshold of rule.thresholds) {
      add(threshold.label);
      add(threshold.description);
    }
  }
  for (const type of plugin.resourceTypes) {
    add(type.displayName);
    add(type.pluralDisplayName);
    add(type.description);
    for (const field of type.fields) {
      add(field.label);
      add(field.description);
    }
    for (const output of type.outputs) {
      add(output.label);
      add(output.description);
    }
    // What a peer lends a CI job, shown on the CI grant form.
    for (const integration of type.peerIntegrations ?? []) {
      add(integration.ci?.lends);
      add(integration.ci?.reach);
      add(integration.ci?.lifetime);
      add(integration.ci?.availableWhen?.reason);
    }
  }
}

const sorted = [...strings].sort((a, b) => a.localeCompare(b, "en"));

const header = `/**
 * AUTO-GENERATED by \`pnpm --filter @infrawrench/web generate:plugin-strings\`
 * — do not edit by hand; edit the plugin metadata and regenerate.
 *
 * Extraction fodder for the gt CLI: every user-visible string the bundled
 * plugins contribute (display names, resource type labels, field and output
 * labels, descriptions), marked with msg() so \`gt translate\` puts them in the
 * catalogs. The module is never imported at runtime — the UI translates the
 * plugin *data* it receives by content hash, which matches these sources.
 */
import { msg } from "gt-react";

export const PLUGIN_STRINGS: readonly string[] = [
`;

const body = sorted.map((s) => `  msg(${JSON.stringify(s)}),`).join("\n");
writeFileSync(OUTPUT, `${header}${body}\n];\n`);
console.log(`[generate-plugin-strings] wrote ${sorted.length} strings to ${OUTPUT}`);
