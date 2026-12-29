// Generate public display data and a separate static list of host-only imports.
// This build step never imports or initializes a provider client.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  CRYPTO_ALGORITHMS,
  CRYPTO_CURVES,
} from "../../app/packages/client-core/src/crypto/classify.ts";
import {
  productsOfferedBy,
  capabilityProduct,
} from "../../app/packages/client-core/src/products.ts";

// The default catalog contains every registered provider and resource type.
const DISABLED_PLUGINS = [];
const ENABLED_RESOURCE_TYPES = {};
const registry = new URL(
  "../../app/packages/server-core/src/plugin-registry-edge.gen.json",
  import.meta.url,
);
const dest = new URL("../packages/plugins/src/data/", import.meta.url);
const { plugins } = JSON.parse(readFileSync(registry, "utf8"));
const collate = new Intl.Collator("en");
plugins.sort((a, b) => collate.compare(a.manifest.displayName, b.manifest.displayName));
const literal = JSON.stringify;
const entries = [];
const ids = new Set();
const details = Object.create(null);
const dependencyRules = Object.create(null);
const inventory = [];
const inventoryFields = Object.create(null);

// Generate the SQLite projection alongside each scan rule. A new SDK field
// never becomes readable just because its name appears in a rule.
function savingsFields(pluginId, type) {
  // A disabled resource type has no SQLite projection.
  const enabled = ENABLED_RESOURCE_TYPES[pluginId];
  if (DISABLED_PLUGINS.includes(pluginId) || (enabled && !enabled.includes(type.id))) return {};
  const publicKeys = new Set(
    (type.fields ?? [])
      .filter((f) => !f.sensitive && ["string", "number", "boolean", "enum"].includes(f.kind))
      .map((f) => f.key),
  );
  function fields(keys) {
    return [...new Set(keys.filter(Boolean))].map((key) => {
      if (!publicKeys.has(key) || !/^[a-zA-Z0-9_-]+$/.test(key))
        throw Error("Non-public savings field on " + type.id + ": " + key);
      return key;
    });
  }
  const rule = type.orphanRule;
  const calendar = type.extendedSupport;
  return {
    orphanRule: rule,
    orphanFields: rule && fields(rule.conditions.map((c) => c.fieldKey)),
    supportFields:
      calendar &&
      fields([
        calendar.versionFieldKey,
        calendar.engineFieldKey,
        calendar.quantityFieldKey,
        ...(calendar.chargedWhen ?? []).map((c) => c.fieldKey),
        // Region is informational and some types do not store it.
        publicKeys.has(calendar.regionFieldKey) ? calendar.regionFieldKey : undefined,
      ]),
  };
}

const inventoryLabels = CRYPTO_ALGORITHMS.map(
  ({
    name,
    aliases,
    status,
    family,
    cbomFamily,
    primitive,
    oid,
    parameterSet,
    curve,
    keySize,
    note,
    classicalSecurityBits,
    nistQuantumSecurityLevel,
  }) => {
    const curveEntry = CRYPTO_CURVES.find((entry) => entry.name === curve);
    return {
      name,
      aliases,
      status,
      family,
      cbomFamily,
      primitive,
      oid,
      parameterSet,
      curve,
      keySize,
      note,
      cbomCurve: curveEntry?.cbomCurve,
      classicalSecurityBits: classicalSecurityBits ?? curveEntry?.classicalSecurityBits,
      nistQuantumSecurityLevel,
    };
  },
);
for (const { manifest: m, resourceTypes } of plugins) {
  const { id, displayName, credentialFields, preflight } = m;
  if (!id || ids.has(id)) throw Error("Duplicate or missing plugin id");
  ids.add(id);
  entries.push({
    id,
    displayName,
    egressHost: m.egressHosts?.[0] ?? "",
    resourceTypeCount: resourceTypes.length,
  });
  const names = new Set();
  const rows = credentialFields.map((f) => {
    if (!f.key || names.has(f.key)) throw Error("Duplicate or missing field on " + id);
    names.add(f.key);
    const {
      key,
      label,
      placeholder,
      description,
      sensitive,
      optional,
      advanced,
      multiline,
      regions,
      helpLink,
      accountReference,
      providerOptions,
    } = f;
    return {
      key,
      label,
      placeholder,
      description,
      sensitive,
      optional,
      advanced,
      multiline,
      regions,
      helpLink,
      reference: accountReference?.pluginId,
      providerOptions,
      defaultValue: f.defaultValue ?? regions?.[0]?.id,
    };
  });
  let check;
  if (preflight) {
    check = {
      products: productsOfferedBy(preflight),
      capabilities: preflight.capabilities.map((c) => ({ ...c, product: capabilityProduct(c) })),
      template: preflight.templateFormat?.label,
    };
  }
  for (const type of resourceTypes) {
    if (type.dependsOn?.length) dependencyRules[id + ":" + type.id] = type.dependsOn;
    const fields = ["fields", "outputs"].flatMap((from) =>
      (type[from] ?? [])
        .filter((f) => !f.sensitive && f.crypto && f.crypto.role !== "endpoint")
        .map(({ key, label, crypto }) => ({
          from,
          key,
          label,
          role: crypto.role,
          values: crypto.values,
        })),
    );
    if (fields.length)
      inventoryFields[id + ":" + type.id] = {
        pluginName: displayName,
        resourceTypeName: type.displayName,
        fields,
      };
  }
  const definitions = resourceTypes.map((type) => ({
    id: type.id,
    displayName: type.displayName,
    expiryFields: type.expiryFields,
    extendedSupport: type.extendedSupport,
    dnsRole: type.dnsRole,
    dnsServiceHosts: type.dnsServiceHosts?.map(({ label }) => ({ label })),
    postureChecks: type.postureChecks,
    ...savingsFields(id, type),
  }));
  if (definitions.length) inventory.push({ id, displayName, resourceTypes: definitions });
  const types = resourceTypes.map((t) => ({
    id: t.id,
    displayName: t.displayName,
    pluralDisplayName: t.pluralDisplayName ?? t.displayName,
    parentTypeId: t.parentTypeId,
    iconKey: t.iconKey,
    supportsCreate: t.supportsCreate || undefined,
    accountRoot: t.accountRoot || undefined,
    showcase: t.fields?.some((f) => f.showcase)
      ? t.fields.filter((f) => f.showcase && !f.sensitive).map(({ key, label }) => ({ key, label }))
      : undefined,
  }));
  details[id] = {
    oauth: !!m.oauth,
    fields: rows,
    logo: m.logoSvg.trim().replace(/>\s+</g, "><"),
    check,
    types,
  };
}

// Each file is a build input of the Pog package. There is no generated
// Pog control flow for catalog lookups.
for (const [name, data] of Object.entries({
  entries,
  details,
  inventory,
  dependencyRules,
  inventoryFields,
  inventoryLabels,
})) {
  const file = new URL(`${name}.json`, dest);
  const serialized = JSON.stringify(data, null, 2) + "\n";
  if (process.argv.includes("--check")) {
    if (readFileSync(file, "utf8") !== serialized) throw Error(`Regenerate ${name}.json`);
  } else writeFileSync(file, serialized);
}
const checks = Object.values(details).filter((entry) => entry.check).length;
console.log(`Verified ${ids.size} plugins, ${checks} permission checklists.`);

// Each binding comes from a verified native Pog plugin directory.
// User and workspace data never form an import specifier at runtime.
const pluginsRoot = new URL("../packages/providers/src/plugins/", import.meta.url);
const nativeIds = readdirSync(pluginsRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const bindings = nativeIds.map((id) => {
  if (!/^[a-z0-9-]+$/.test(id)) throw Error("Invalid plugin id: " + id);
  const indexUrl = new URL(`${id}/index.pog`, pluginsRoot);
  if (!existsSync(indexUrl)) {
    throw Error(`Missing native Pog entrypoint for plugin: ${id}`);
  }
  const src = readFileSync(indexUrl, "utf8");
  if (!/export\s+func\s+plugin\s*\(\s*\)\s+Plugin\b/.test(src)) {
    throw Error(`Plugin ${id} must export \`export func plugin() Plugin\``);
  }
  return { id, local: `native_${id.replaceAll("-", "_")}` };
});
if (nativeIds.length !== ids.size || nativeIds.some((id) => !ids.has(id))) {
  throw Error("Every catalog entry needs exactly one native Pog provider");
}
const source = [
  "// Generated by pog/scripts/generate-plugins.mjs.",
  'import { includes } from "std/collections"',
  'import { Plugin } from "@infrawrench/pog-plugin-base/types"',
  ...bindings.map(({ local, id }) => `import { plugin as ${local} } from "./plugins/${id}/index"`),
  "",
  "export func providerSettings() Json {",
  `    return Json { disabled: ${literal(DISABLED_PLUGINS)}, allowed: ${literal(ENABLED_RESOURCE_TYPES)} }`,
  "}",
  "",
  "export func sdkModules(ids: string[], all: bool) Plugin[] {",
  "    var result: Plugin[] = []",
  ...bindings.map(
    ({ local, id }) => `    if all || includes(ids,"${id}") { result.push(${local}()) }`,
  ),
  "    return result",
  "}",
  "",
].join("\n");
const modules = execFileSync("pog", ["rizz", "-"], { input: source, encoding: "utf8" });
const imports = new URL("../packages/providers/src/sdkModules.pog", import.meta.url);
if (process.argv.includes("--check")) {
  if (readFileSync(imports, "utf8") !== modules) throw Error("Regenerate the Pog SDK bindings.");
} else writeFileSync(imports, modules);
console.log(`Verified ${bindings.length} native Pog provider imports.`);
