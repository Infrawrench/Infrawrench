import { beforeAll, describe, expect, it } from "vitest";
import { findUnsafeSvgConstructs, resourceTypeHasMetrics } from "@infrawrench/plugin-base";
import { lookupCryptoAlgorithm } from "@infrawrench/client-core";
import { createMockResource, makeMockCredentials } from "@infrawrench/plugin-base/test-harness";

let loader: typeof import("../plugin-loader");
let registry: typeof import("../plugin-registry");

// One import for the whole file. Transforming every plugin package is expensive,
// and doing it in `beforeEach` (with `resetModules`) paid that cost per test:
// under a saturated `turbo test` that routinely blew past a 60s hook timeout.
// None of these cases mutate the loader cache, so a single load is enough; the
// caching assertion still exercises two `loadPlugins()` calls on that instance.
beforeAll(async () => {
  loader = await import("../plugin-loader");
  registry = await import("../plugin-registry");
}, 120_000);

describe("loadPlugins", () => {
  it("loads a non-empty set of plugins", async () => {
    const loaded = await loader.loadPlugins();
    expect(loaded.length).toBeGreaterThan(0);
  });

  it("returns plugins with valid manifests and client factories", async () => {
    const loaded = await loader.loadPlugins();
    for (const { plugin } of loaded) {
      expect(plugin.manifest.id).toBeTruthy();
      expect(typeof plugin.createClient).toBe("function");
    }
  });

  it("includes well-known plugins (aws, postgres)", async () => {
    const loaded = await loader.loadPlugins();
    const ids = loaded.map((l) => l.plugin.manifest.id);
    expect(ids).toContain("aws");
    expect(ids).toContain("postgres");
  });

  it("caches the result (same array reference on repeated calls)", async () => {
    const a = await loader.loadPlugins();
    const b = await loader.loadPlugins();
    expect(a).toBe(b);
  });

  it("produces unique plugin ids", async () => {
    const loaded = await loader.loadPlugins();
    const ids = loaded.map((l) => l.plugin.manifest.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

/**
 * Every host surface injects `manifest.logoSvg` with `dangerouslySetInnerHTML`
 * and there is no script CSP behind those call sites, so the manifest is the
 * trust boundary for that markup and `pluginManifestSchema` refines it through
 * `isInertSvg`.
 *
 * Assert that against `BUNDLED_PLUGINS`, **not** against `loadPlugins()`.
 * The loader filters: a manifest that fails validation is logged and skipped,
 * so the offending plugin is exactly the one absent from the output and a sweep
 * over `loaded` can only ever find logos that already passed. Sampling the
 * pre-validation registry is what makes this catch anything.
 */
describe("plugin logos", () => {
  it("are inert SVG on every bundled plugin", () => {
    const offenders: string[] = [];
    for (const plugin of registry.BUNDLED_PLUGINS) {
      for (const problem of findUnsafeSvgConstructs(plugin.manifest.logoSvg)) {
        offenders.push(`${plugin.manifest.id}: ${problem}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

/**
 * The other half of the same problem, and worth having whatever the cause:
 * `loadPlugins()` drops an invalid manifest with nothing but a `console.error`,
 * so a validation failure removes a provider from the product silently. That is
 * a shipped regression: the plugin count is hardcoded in the docs plan table,
 * the onboarding card and the marketing copy, and the docs page count is
 * expected to equal this registry, but the surrounding tests would not notice:
 * `length > 0` still passes at 48 of 49, and the well-known-plugins check only
 * covers aws and postgres.
 */
describe("manifest validation", () => {
  it("drops nothing — every bundled plugin survives loadPlugins()", async () => {
    const loaded = await loader.loadPlugins();
    const loadedIds = new Set(loaded.map((l) => l.plugin.manifest.id));
    const dropped = registry.BUNDLED_PLUGINS.map((p) => p.manifest.id).filter(
      (id) => !loadedIds.has(id),
    );
    expect(dropped, "these plugins failed manifest validation and vanished").toEqual([]);
    expect(loaded).toHaveLength(registry.BUNDLED_PLUGINS.length);
  });
});

/**
 * `accountRoot` changes what an account *opens to* on all three surfaces, and
 * both ways of getting it wrong fail silently rather than loudly: a second
 * root means the hosts pick whichever comes first in the array, and a root
 * with a `parentTypeId` means the account opens to something that is itself
 * nested inside something else. Neither is a type error, so check the
 * registry.
 */
describe("accountRoot declarations", () => {
  it("are at most one per plugin", async () => {
    const loaded = await loader.loadPlugins();
    for (const { plugin } of loaded) {
      const roots = plugin.resourceTypes.filter((rt) => rt.accountRoot);
      expect(
        roots.map((rt) => `${plugin.manifest.id}/${rt.id}`),
        `${plugin.manifest.id} declares ${roots.length} accountRoot types`,
      ).toHaveLength(Math.min(roots.length, 1));
    }
  });

  it("are top-level types", async () => {
    const loaded = await loader.loadPlugins();
    for (const { plugin } of loaded) {
      for (const rt of plugin.resourceTypes) {
        if (!rt.accountRoot) continue;
        expect(rt.parentTypeId, `${plugin.manifest.id}/${rt.id} is a root but has a parent`).toBe(
          undefined,
        );
      }
    }
  });
});

/**
 * `apiDocsUrl` is quoted into the type's MCP create tool description, which
 * the connector directory reads, so it must be an absolute https link and
 * only means something on a type that can be created.
 */
describe("apiDocsUrl declarations", () => {
  it("are https links on creatable types", async () => {
    const loaded = await loader.loadPlugins();
    for (const { plugin } of loaded) {
      for (const rt of plugin.resourceTypes) {
        if (rt.apiDocsUrl === undefined) continue;
        const where = `${plugin.manifest.id}/${rt.id}`;
        expect(new URL(rt.apiDocsUrl).protocol, where).toBe("https:");
        expect(rt.supportsCreate, `${where} has apiDocsUrl but no create`).toBe(true);
      }
    }
  });
});

/**
 * `dependsOn.targetTypeId` / `targetPluginId` are plain strings: nothing in
 * the type system checks that they name a type that exists. A typo doesn't
 * fail to compile, it just silently produces no edge on the dependency graph,
 * which is invisible until someone notices a missing arrow. Validate the whole
 * registry at once instead.
 */
describe("dependsOn declarations", () => {
  it("only reference resource types that exist", async () => {
    const loaded = await loader.loadPlugins();
    const typesByPlugin = new Map(
      loaded.map((l) => [l.plugin.manifest.id, new Set(l.plugin.resourceTypes.map((t) => t.id))]),
    );

    const dangling: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        for (const rule of type.dependsOn ?? []) {
          const where = `${plugin.manifest.id}/${type.id}.${rule.fieldKey}`;
          const targetPluginId = rule.targetPluginId ?? plugin.manifest.id;
          const targetTypes = typesByPlugin.get(targetPluginId);
          if (!targetTypes) {
            dangling.push(`${where} → unknown plugin "${targetPluginId}"`);
            continue;
          }
          if (rule.targetTypeId && !targetTypes.has(rule.targetTypeId)) {
            dangling.push(`${where} → unknown type "${targetPluginId}:${rule.targetTypeId}"`);
          }
        }
      }
    }
    expect(dangling).toEqual([]);
  });

  it("declare a field the type actually knows about, or an undeclared synced one", async () => {
    // A rule may legitimately name a field the lister writes without declaring
    // in `fields[]` (the bag is stored unfiltered), so this can't be a hard
    // equality check, but a rule whose field matches neither the declared
    // fields nor the outputs is almost certainly a typo.
    const loaded = await loader.loadPlugins();
    const suspicious: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        for (const rule of type.dependsOn ?? []) {
          if (rule.from === "outputs") continue;
          const known =
            type.fields.some((f) => f.key === rule.fieldKey) ||
            type.outputs.some((o) => o.key === rule.fieldKey);
          if (!known) suspicious.push(`${plugin.manifest.id}/${type.id}.${rule.fieldKey}`);
        }
      }
    }
    // No exceptions: every rule names a declared field or output.
    expect(suspicious).toEqual([]);
  });

  it("only interpolate fields the type declares in matchTemplate", async () => {
    // Same silent-failure class as above, one level deeper: a typo inside
    // `{…}` makes the host abort the composition on every row, so the rule
    // yields nothing forever; no compile error, no runtime error, just a
    // missing arrow. Nothing else validates these names.
    const loaded = await loader.loadPlugins();
    const bad: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        for (const rule of type.dependsOn ?? []) {
          if (!rule.matchTemplate) continue;
          const placeholders = [...rule.matchTemplate.matchAll(/\{([^{}]+)\}/g)].map((m) =>
            (m[1] ?? "").trim(),
          );
          if (placeholders.length === 0) {
            bad.push(`${plugin.manifest.id}/${type.id}.${rule.fieldKey}: template has no {…}`);
            continue;
          }
          for (const name of placeholders) {
            // A template reads one bag (`outputs` when the rule says so,
            // `fields` otherwise) so validate against the one it will read.
            const known =
              rule.from === "outputs"
                ? type.outputs.some((o) => o.key === name)
                : type.fields.some((f) => f.key === name);
            if (!known) {
              bad.push(`${plugin.manifest.id}/${type.id}.${rule.fieldKey}: {${name}}`);
            }
          }
        }
      }
    }
    expect(bad).toEqual([]);
  });
});

/**
 * Same silent-failure class as `dependsOn`: an `expiryFields` rule over a
 * field the lister never stores simply yields no item on the expiry radar;
 * no compile error, no runtime error, just a deadline nobody is watching.
 */
describe("expiryFields declarations", () => {
  it("declare a field the type actually knows about", async () => {
    const loaded = await loader.loadPlugins();
    const suspicious: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        for (const rule of type.expiryFields ?? []) {
          const known = type.fields.some((f) => f.key === rule.fieldKey);
          if (!known) suspicious.push(`${plugin.manifest.id}/${type.id}.${rule.fieldKey}`);
        }
      }
    }
    expect(suspicious).toEqual([]);
  });

  it("only set an age budget on from:'created' rules", async () => {
    const loaded = await loader.loadPlugins();
    const bad: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        for (const rule of type.expiryFields ?? []) {
          if (rule.from !== "created" && rule.maxAgeDays !== undefined) {
            bad.push(`${plugin.manifest.id}/${type.id}.${rule.fieldKey}`);
          }
        }
      }
    }
    expect(bad).toEqual([]);
  });
});

/**
 * And again for support calendars: a version, engine, quantity or policy key
 * the type never declares means a calendar that matches nothing, or a
 * surcharge that is never priced. `regionFieldKey` is exempt because several
 * listers store `region` without declaring it as a form field.
 */
/**
 * Capacity runway declarations name fields the same way: a usage, a limit
 * field, a plan field or a cycle boundary the type never declares is a row
 * that silently never appears, or a limit that never resolves. Every key a
 * declaration names must be a declared field or a non-sensitive output.
 */
describe("capacity declarations", () => {
  it("name fields and outputs the type actually knows about", async () => {
    const loaded = await loader.loadPlugins();
    const suspicious: string[] = [];
    let declared = 0;
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        const known = new Set([
          ...type.fields.map((f) => f.key),
          ...type.outputs.filter((o) => !o.sensitive).map((o) => o.key),
        ]);
        const where = `${plugin.manifest.id}/${type.id}`;
        const usages = [
          ...type.fields.flatMap((f) => (f.usage ? [{ key: f.key, usage: f.usage }] : [])),
          ...type.outputs.flatMap((o) => (o.usage ? [{ key: o.key, usage: o.usage }] : [])),
          ...(type.capacityMetrics ?? []).map((m) => ({
            key: `metric:${m.seriesLabel}`,
            usage: { ...m, cycle: undefined },
          })),
        ];
        for (const { key, usage } of usages) {
          declared += 1;
          const limit = usage.limit;
          if ("field" in limit && !known.has(limit.field)) {
            suspicious.push(`${where}.${key} limit field ${limit.field}`);
          }
          if ("plan" in limit && !known.has(limit.plan.field)) {
            suspicious.push(`${where}.${key} plan field ${limit.plan.field}`);
          }
          for (const boundary of [usage.cycle?.startField, usage.cycle?.endField]) {
            if (boundary !== undefined && !known.has(boundary)) {
              suspicious.push(`${where}.${key} cycle field ${boundary}`);
            }
          }
        }
        for (const metric of type.capacityMetrics ?? []) {
          if (!type.supportsMetrics)
            suspicious.push(`${where} metric ${metric.seriesLabel} without supportsMetrics`);
        }
      }
    }
    expect(suspicious).toEqual([]);
    expect(declared).toBeGreaterThan(0);
  });
});

describe("extendedSupport declarations", () => {
  it("name fields the type actually knows about", async () => {
    const loaded = await loader.loadPlugins();
    const suspicious: string[] = [];
    let declared = 0;
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        const decl = type.extendedSupport;
        if (!decl) continue;
        declared += 1;
        const keys = [
          decl.versionFieldKey,
          decl.engineFieldKey,
          decl.quantityFieldKey,
          ...(decl.chargedWhen ?? []).map((c) => c.fieldKey),
        ].filter((k): k is string => k !== undefined);
        for (const key of keys) {
          if (!type.fields.some((f) => f.key === key))
            suspicious.push(`${plugin.manifest.id}/${type.id}.${key}`);
        }
      }
    }
    expect(suspicious).toEqual([]);
    expect(declared).toBeGreaterThan(0);
  });

  it("only give engine-scoped releases to types that read an engine", async () => {
    const loaded = await loader.loadPlugins();
    const bad: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        const decl = type.extendedSupport;
        if (!decl || decl.engineFieldKey) continue;
        for (const r of decl.releases)
          if (r.engines) bad.push(`${plugin.manifest.id}/${type.id}:${r.id}`);
      }
    }
    expect(bad).toEqual([]);
  });
});

/**
 * Same silent-failure class again: a `postureChecks` condition over a field
 * the lister never stores simply never matches; no compile error, no runtime
 * error, just a security check that silently watches nothing.
 */
describe("postureChecks declarations", () => {
  it("condition on a field the type actually knows about", async () => {
    const loaded = await loader.loadPlugins();
    const suspicious: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        for (const rule of type.postureChecks ?? []) {
          for (const cond of rule.conditions) {
            const known = type.fields.some((f) => f.key === cond.fieldKey);
            if (!known) {
              suspicious.push(`${plugin.manifest.id}/${type.id}/${rule.id}.${cond.fieldKey}`);
            }
          }
        }
      }
    }
    expect(suspicious).toEqual([]);
  });

  it("use rule ids unique within their plugin", async () => {
    const loaded = await loader.loadPlugins();
    const dupes: string[] = [];
    for (const { plugin } of loaded) {
      const seen = new Set<string>();
      for (const type of plugin.resourceTypes) {
        for (const rule of type.postureChecks ?? []) {
          if (seen.has(rule.id)) dupes.push(`${plugin.manifest.id}/${rule.id}`);
          seen.add(rule.id);
        }
      }
    }
    expect(dupes).toEqual([]);
  });
});

/**
 * Same silent-failure class once more, twice over. A `dnsRole` key over a
 * field the lister never stores yields a record whose name, type or target
 * reads as empty: the row shows up on the Domains surface saying nothing. And
 * a `dnsServiceHosts` pattern whose claimant can never be matched turns every
 * record pointing into that namespace into a false takeover finding, which is
 * the one failure mode this feature cannot afford.
 */
describe("dnsRole declarations", () => {
  it("name fields the type actually knows about", async () => {
    const loaded = await loader.loadPlugins();
    const suspicious: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        const role = type.dnsRole;
        if (!role) continue;
        const keys =
          role.role === "zone"
            ? [role.domainKey, role.recordCountKey, role.statusKey, role.privateKey]
            : [
                role.nameKey,
                role.typeKey,
                role.contentKey,
                role.ttlKey,
                role.priorityKey,
                role.proxiedKey,
                role.zoneKey,
              ];
        for (const key of keys) {
          if (key && !type.fields.some((f) => f.key === key)) {
            suspicious.push(`${plugin.manifest.id}/${type.id}.${key}`);
          }
        }
      }
    }
    expect(suspicious).toEqual([]);
  });

  it("leave every defaulted record key pointing at a real field", async () => {
    // The record role defaults `name`/`type`/`content`/`ttl`; a type that
    // stores its target under another name and forgets to say so reads as a
    // record with no target at all.
    const loaded = await loader.loadPlugins();
    const suspicious: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        if (type.dnsRole?.role !== "record") continue;
        for (const [declared, fallback] of [
          [type.dnsRole.nameKey, "name"],
          [type.dnsRole.typeKey, "type"],
          [type.dnsRole.contentKey, "content"],
        ] as const) {
          const key = declared ?? fallback;
          if (!type.fields.some((f) => f.key === key)) {
            suspicious.push(`${plugin.manifest.id}/${type.id}.${key}`);
          }
        }
      }
    }
    expect(suspicious).toEqual([]);
  });
});

describe("backupRole declarations", () => {
  it("name fields the type actually knows about", async () => {
    // Explicitly-declared keys only: deliberately unlike `dnsRole`, which
    // also checks its *defaults*. There, a record whose target field is stored
    // elsewhere and unsaid is a record with no target: meaningless. Here a
    // missing default is merely degraded: a snapshot with no `sourceKey` in
    // `fields` is reported as unattributable, and one with no `createdKey`
    // still proves a restore point exists, it just can't date it. Requiring
    // the defaults would force DigitalOcean's and Hetzner's timestamp-less
    // snapshot types out of the feature entirely for no gain. A key that IS
    // written down but names nothing is still a typo, and still fails here.
    const loaded = await loader.loadPlugins();
    const suspicious: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        const role = type.backupRole;
        if (!role) continue;
        for (const key of [role.backupTypeKey, role.sourceKey, role.createdKey, role.sizeKey]) {
          if (key && !type.fields.some((f) => f.key === key)) {
            suspicious.push(`${plugin.manifest.id}/${type.id}.${key}`);
          }
        }
      }
    }
    expect(suspicious).toEqual([]);
  });

  it("only interpolate fields the type declares in sourceTemplate", async () => {
    // The `dependsOn` matchTemplate check next door, for the same reason: a
    // template over a field that never lands in `fields` renders to a partial
    // string that matches nothing, and every backup of the type reads as an
    // orphan.
    const loaded = await loader.loadPlugins();
    const suspicious: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        const template = type.backupRole?.sourceTemplate;
        if (!template) continue;
        for (const match of template.matchAll(/\{([^}]+)\}/g)) {
          const key = match[1]?.trim();
          if (key && !type.fields.some((f) => f.key === key)) {
            suspicious.push(`${plugin.manifest.id}/${type.id}.${key}`);
          }
        }
      }
    }
    expect(suspicious).toEqual([]);
  });
});

describe("backupPolicy declarations", () => {
  it("name fields the type actually knows about", async () => {
    // The `expiryFields` precedent: a retentionDaysFieldKey naming an
    // undeclared field is dead config that would silently never match.
    const loaded = await loader.loadPlugins();
    const suspicious: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        const policy = type.backupPolicy;
        if (!policy) continue;
        for (const key of [policy.automatedBackupFieldKey, policy.retentionDaysFieldKey]) {
          if (key && !type.fields.some((f) => f.key === key)) {
            suspicious.push(`${plugin.manifest.id}/${type.id}.${key}`);
          }
        }
      }
    }
    expect(suspicious).toEqual([]);
  });

  it("only name protector types that exist in the same plugin and declare backupRole", async () => {
    const loaded = await loader.loadPlugins();
    const suspicious: string[] = [];
    for (const { plugin } of loaded) {
      const byId = new Map(plugin.resourceTypes.map((t) => [t.id, t]));
      for (const type of plugin.resourceTypes) {
        for (const protectorId of type.backupPolicy?.protectedBy ?? []) {
          const protector = byId.get(protectorId);
          if (!protector) {
            suspicious.push(`${plugin.manifest.id}/${type.id} → missing ${protectorId}`);
          } else if (!protector.backupRole) {
            suspicious.push(`${plugin.manifest.id}/${type.id} → ${protectorId} has no backupRole`);
          }
        }
      }
    }
    expect(suspicious).toEqual([]);
  });

  it("carry something to judge them by", async () => {
    // Mirrors the Zod refine, over the real registry: a policy with no
    // protector and no provider-native field is a permanent "unknown" row.
    const loaded = await loader.loadPlugins();
    const inert: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        const policy = type.backupPolicy;
        if (!policy) continue;
        if (
          policy.protectedBy.length === 0 &&
          !policy.automatedBackupFieldKey &&
          !policy.retentionDaysFieldKey
        ) {
          inert.push(`${plugin.manifest.id}/${type.id}`);
        }
      }
    }
    expect(inert).toEqual([]);
  });
});

describe("dnsServiceHosts declarations", () => {
  it("compile to an anchored pattern with a capture group", async () => {
    const loaded = await loader.loadPlugins();
    const bad: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        for (const rule of type.dnsServiceHosts ?? []) {
          try {
            new RegExp(`^(?:${rule.hostPattern})$`, "i");
            if ((new RegExp(`${rule.hostPattern}|`).exec("")?.length ?? 1) <= 1) {
              bad.push(`${plugin.manifest.id}/${type.id}/${rule.id}: no capture group`);
            }
          } catch {
            bad.push(`${plugin.manifest.id}/${type.id}/${rule.id}: does not compile`);
          }
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("name hostKeys the type actually knows about", async () => {
    const loaded = await loader.loadPlugins();
    const suspicious: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        for (const rule of type.dnsServiceHosts ?? []) {
          for (const key of rule.hostKeys ?? []) {
            if (!type.fields.some((f) => f.key === key)) {
              suspicious.push(`${plugin.manifest.id}/${type.id}/${rule.id}.${key}`);
            }
          }
        }
      }
    }
    expect(suspicious).toEqual([]);
  });

  it("give an opaque namespace a hostKeys source to be claimed by", async () => {
    // Without one, no synced resource can ever claim a provider-minted
    // hostname and every record into the namespace reads as dangling.
    const loaded = await loader.loadPlugins();
    const bad: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        for (const rule of type.dnsServiceHosts ?? []) {
          if (rule.labelIs === "opaque" && !rule.hostKeys?.length) {
            bad.push(`${plugin.manifest.id}/${type.id}/${rule.id}`);
          }
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("use rule ids unique within their plugin", async () => {
    const loaded = await loader.loadPlugins();
    const dupes: string[] = [];
    for (const { plugin } of loaded) {
      const seen = new Set<string>();
      for (const type of plugin.resourceTypes) {
        for (const rule of type.dnsServiceHosts ?? []) {
          if (seen.has(rule.id)) dupes.push(`${plugin.manifest.id}/${rule.id}`);
          seen.add(rule.id);
        }
      }
    }
    expect(dupes).toEqual([]);
  });
});

/**
 * The rightsizing declaration names stored fields and relies on host paths
 * (updateResource, metrics) that nothing type-checks across the boundary:
 * validate the whole registry so a typo'd field key or a declaration on a
 * type whose resize can't actually be applied fails the build, not the user.
 */
describe("rightsizing declarations", () => {
  it("name fields the type actually declares", async () => {
    const loaded = await loader.loadPlugins();
    const suspicious: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        const decl = type.rightsizing;
        if (!decl) continue;
        for (const key of [decl.sizeFieldKey, decl.regionFieldKey, decl.diskFieldKey]) {
          if (key === undefined) continue;
          if (!type.fields.some((f) => f.key === key)) {
            suspicious.push(`${plugin.manifest.id}/${type.id}.${key}`);
          }
        }
      }
    }
    expect(suspicious).toEqual([]);
  });

  it("only appear on types whose resize is actually appliable (update + metrics)", async () => {
    const loaded = await loader.loadPlugins();
    const bad: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        if (!type.rightsizing) continue;
        // The Apply button submits sizeFieldKey through updateResource, and
        // the recommendation itself needs stored metric series.
        if (!type.supportsUpdate) bad.push(`${plugin.manifest.id}/${type.id}: no supportsUpdate`);
        if (!type.supportsMetrics) bad.push(`${plugin.manifest.id}/${type.id}: no supportsMetrics`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("keep the size field editable so the edit form can apply a resize", async () => {
    const loaded = await loader.loadPlugins();
    const bad: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        const decl = type.rightsizing;
        if (!decl) continue;
        const field = type.fields.find((f) => f.key === decl.sizeFieldKey);
        if (field?.editable === false) bad.push(`${plugin.manifest.id}/${type.id}`);
      }
    }
    expect(bad).toEqual([]);
  });
});

/**
 * Every savings finding is supposed to come with commands. A plugin that gains
 * an `orphanRule`, `rightsizing` or `lifecycle` declaration without a
 * `remediationCommands` generator would ship findings with an empty Remediate
 * panel, which nothing else would notice.
 */
describe("remediation commands", () => {
  const declaresFinding = (type: {
    orphanRule?: unknown;
    rightsizing?: unknown;
    lifecycle?: unknown;
  }) => Boolean(type.orphanRule || type.rightsizing || type.lifecycle);

  it("are generated by every plugin that can produce a savings finding", async () => {
    const loaded = await loader.loadPlugins();
    const missing = loaded
      .filter(({ plugin }) => plugin.resourceTypes.some(declaresFinding))
      .filter(({ plugin }) => typeof plugin.remediationCommands !== "function")
      .map(({ plugin }) => plugin.manifest.id);
    expect(missing).toEqual([]);
  });

  it("never throw on a finding whose stored fields are empty", async () => {
    const loaded = await loader.loadPlugins();
    const threw: string[] = [];
    for (const { plugin } of loaded) {
      if (!plugin.remediationCommands) continue;
      for (const type of plugin.resourceTypes.filter(declaresFinding)) {
        const resource = {
          resourceTypeId: type.id,
          displayName: "x",
          externalId: null,
          fields: {},
        };
        for (const finding of [
          { kind: "orphan" as const, resource, reason: "r" },
          { kind: "sleep-schedule" as const, resource },
          {
            kind: "oversized" as const,
            resource,
            sizeFieldKey: "size",
            currentSize: "a",
            targetSize: "b",
            region: null,
          },
        ]) {
          try {
            const out = plugin.remediationCommands(finding);
            if (!Array.isArray(out)) threw.push(`${plugin.manifest.id}/${type.id}: not an array`);
          } catch (err) {
            threw.push(`${plugin.manifest.id}/${type.id} ${finding.kind}: ${String(err)}`);
          }
        }
      }
    }
    expect(threw).toEqual([]);
  });
});

/**
 * The access review's declaration, validated for the same silent-failure class
 * as its siblings, but with one asymmetry worth stating out loud.
 *
 * An *explicitly declared* key that names no field is a typo: the author meant
 * to read something and reads nothing. A *defaulted* key that resolves to no
 * field is fine, and common: it simply means the provider does not tell us
 * when the principal was last used, which the review reports as `unknown` and
 * never as stale. So only explicit keys are checked.
 */
describe("runningImages declarations", () => {
  // The vulnerability join reads these keys off stored `fields`; a typo means
  // a workload silently never counts as running a vulnerable image.
  it("name fields (or outputs) the type actually declares", async () => {
    const loaded = await loader.loadPlugins();
    const suspicious: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        const d = type.runningImages;
        if (!d) continue;
        const known = new Set([
          ...type.fields.map((f) => f.key),
          ...type.outputs.map((o) => o.key),
        ]);
        for (const key of [...d.imageKeys, ...(d.digestKeys ?? []), d.runningKey]) {
          if (key !== undefined && !known.has(key)) {
            suspicious.push(`${plugin.manifest.id}/${type.id}.${key}`);
          }
        }
      }
    }
    expect(suspicious).toEqual([]);
  });

  it("are declared by at least the workload runtimes", async () => {
    const loaded = await loader.loadPlugins();
    const declaring = loaded.flatMap(({ plugin }) =>
      plugin.resourceTypes
        .filter((t) => t.runningImages)
        .map((t) => `${plugin.manifest.id}/${t.id}`),
    );
    expect(declaring).toContain("kubernetes/k8s-pod");
  });
});

/**
 * The quantum readiness inventory reads these flags off stored values and
 * never calls a provider, so a flag on the wrong thing fails silently: a
 * `values` map with an empty entry classifies as nothing, a flag on a secret
 * would put its value in front of the classifier, and a hostname flagged
 * twice is probed and counted twice.
 */
describe("crypto flags", () => {
  interface Flagged {
    where: string;
    typeKey: string;
    key: string;
    kind: "field" | "output";
    secret: boolean;
    flag: import("@infrawrench/plugin-base").CryptoFieldFlag;
  }

  async function flagged(): Promise<Flagged[]> {
    const loaded = await loader.loadPlugins();
    const out: Flagged[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        const typeKey = `${plugin.manifest.id}/${type.id}`;
        for (const field of type.fields) {
          if (!field.crypto) continue;
          out.push({
            where: `${typeKey}.${field.key}`,
            typeKey,
            key: field.key,
            kind: "field",
            secret: field.kind === "secret" || field.kind === "password",
            flag: field.crypto,
          });
        }
        for (const output of type.outputs) {
          if (!output.crypto) continue;
          out.push({
            where: `${typeKey}.${output.key} (output)`,
            typeKey,
            key: output.key,
            kind: "output",
            secret: output.sensitive,
            flag: output.crypto,
          });
        }
      }
    }
    return out;
  }

  it("sit on a named field or output the type declares once", async () => {
    const loaded = await loader.loadPlugins();
    const suspicious: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        const where = `${plugin.manifest.id}/${type.id}`;
        const fields = type.fields.filter((f) => f.crypto).map((f) => f.key);
        const outputs = type.outputs.filter((o) => o.crypto).map((o) => o.key);
        for (const key of [...fields, ...outputs]) {
          if (key.trim() === "") suspicious.push(`${where}: a flag on an unnamed key`);
        }
        // The same key declared twice would make which flag wins a matter of order.
        for (const [kind, keys, all] of [
          ["field", fields, type.fields.map((f) => f.key)],
          ["output", outputs, type.outputs.map((o) => o.key)],
        ] as const) {
          for (const key of keys) {
            if (all.filter((k) => k === key).length !== 1) {
              suspicious.push(`${where}.${key}: ${kind} declared more than once`);
            }
          }
        }
        // A value stored as both a field and an output is one asset: flag one.
        for (const key of fields) {
          if (outputs.includes(key)) {
            suspicious.push(`${where}.${key}: flagged as a field and as an output`);
          }
        }
      }
    }
    expect(suspicious).toEqual([]);
  });

  it("never sit on a secret or password field, or a sensitive output", async () => {
    const leaks = (await flagged()).filter((f) => f.secret).map((f) => f.where);
    expect(leaks).toEqual([]);
  });

  it("map each of the plugin's own values to algorithm names", async () => {
    // What a normalised name looks like: `X25519MLKEM768`, `RSA-2048`,
    // `ECDSA-P256`, `SLH-DSA-SHA2-128s`, `mlkem768x25519-sha256`.
    const algorithmName = /^[A-Za-z0-9][A-Za-z0-9 ._@-]*$/;
    const suspicious: string[] = [];
    for (const { where, flag } of await flagged()) {
      if (flag.values === undefined) continue;
      const entries = Object.entries(flag.values);
      if (entries.length === 0) suspicious.push(`${where}: an empty values map`);
      for (const [value, mapped] of entries) {
        if (value.trim() === "" || value !== value.trim()) {
          suspicious.push(`${where}: values key ${JSON.stringify(value)}`);
        }
        const names: readonly string[] = typeof mapped === "string" ? [mapped] : mapped;
        if (names.length === 0) suspicious.push(`${where}: ${value} maps to no algorithm`);
        for (const name of names) {
          if (typeof name !== "string" || !algorithmName.test(name) || name !== name.trim()) {
            suspicious.push(`${where}: ${value} maps to ${JSON.stringify(name)}`);
          }
        }
        if (new Set(names).size !== names.length) {
          suspicious.push(`${where}: ${value} lists an algorithm twice`);
        }
      }
    }
    expect(suspicious).toEqual([]);
  });

  it("map only to algorithm names the classifier knows", async () => {
    // A name the core cannot read would land in the inventory as `unknown`
    // for every resource using that value, which reads as a gap, not a typo.
    const unknown: string[] = [];
    for (const { where, flag } of await flagged()) {
      for (const [value, mapped] of Object.entries(flag.values ?? {})) {
        for (const name of typeof mapped === "string" ? [mapped] : mapped) {
          if (lookupCryptoAlgorithm(name) === undefined)
            unknown.push(`${where}: ${value} -> ${name}`);
        }
      }
    }
    expect(unknown).toEqual([]);
  });

  it("keep port and protocol to endpoints, and values off them", async () => {
    const suspicious: string[] = [];
    for (const { where, flag } of await flagged()) {
      if (flag.role === "endpoint") {
        // An endpoint's value is a hostname to probe, not a vocabulary.
        if (flag.values !== undefined) suspicious.push(`${where}: an endpoint with values`);
        if (
          flag.port !== undefined &&
          !(Number.isInteger(flag.port) && flag.port >= 1 && flag.port <= 65535)
        ) {
          suspicious.push(`${where}: port ${flag.port}`);
        }
        // SSH is never on the TLS default port, so it has to say where it is.
        if (flag.protocol === "ssh" && flag.port === undefined) {
          suspicious.push(`${where}: an ssh endpoint without a port`);
        }
      } else if (flag.port !== undefined || flag.protocol !== undefined) {
        suspicious.push(`${where}: port or protocol on a ${flag.role}`);
      }
    }
    expect(suspicious).toEqual([]);
  });

  it("are declared by the providers the inventory is built around", async () => {
    const declared = new Map((await flagged()).map((f) => [`${f.typeKey}.${f.key}`, f.flag.role]));
    expect(declared.get("aws/acm-certificate.keyAlgorithm")).toBe("certificate-key");
    expect(declared.get("aws/alb.sslPolicies")).toBe("tls-policy");
    expect(declared.get("aws/cloudfront-distribution.minimumProtocolVersion")).toBe("tls-policy");
    expect(declared.get("gcp/kms-key.algorithm")).toBe("stored-key");
    expect(declared.get("azure/azure-app-gateway.sslPolicy")).toBe("tls-policy");
    expect(declared.get("cloudflare/zone.originTlsCompliance")).toBe("kex-setting");
    expect(declared.get("kubernetes/k8s-secret.certificateKeyAlgorithm")).toBe("certificate-key");
    expect(declared.get("hashicorp-vault/vault-pki-role.keyAlgorithm")).toBe("certificate-key");
    expect(declared.get("gitlab/deploy-key.keyType")).toBe("ssh-key");
    expect(declared.get("bitbucket/deploy-key.keyType")).toBe("ssh-key");
    expect(declared.get("aws/alb.dnsName")).toBe("endpoint");
    // Objects that are resource types only because the inventory needs them.
    expect(declared.get("aws/kms-key.keySpec")).toBe("stored-key");
    expect(declared.get("aws/ec2-key-pair.keyType")).toBe("ssh-key");
    expect(declared.get("aws/iam-server-certificate.keyAlgorithm")).toBe("certificate-key");
    expect(declared.get("aws/transfer-server.sshKexPolicy")).toBe("kex-setting");
    expect(declared.get("aws/transfer-server.hostKeyTypes")).toBe("ssh-host-key");
    expect(declared.get("aws/api-gateway-domain.securityPolicy")).toBe("tls-policy");
    expect(declared.get("gcp/ssl-policy.postQuantumKeyExchange")).toBe("kex-setting");
    expect(declared.get("gcp/certificate-manager-certificate.keyAlgorithm")).toBe(
      "certificate-key",
    );
    expect(declared.get("gcp/certificate-authority.keyAlgorithm")).toBe("certificate-key");
    expect(declared.get("azure/azure-key-vault-key.keyAlgorithm")).toBe("stored-key");
    expect(declared.get("azure/azure-front-door-domain.serverTlsGroups")).toBe("tls-policy");
    expect(declared.get("azure/azure-front-door-endpoint.hostName")).toBe("endpoint");
    expect(declared.get("hashicorp-vault/vault-transit-key.keyAlgorithm")).toBe("stored-key");
    expect(declared.get("kubernetes/k8s-certificate.keyAlgorithm")).toBe("certificate-key");
    expect(declared.get("github/deploy-key.keyType")).toBe("ssh-key");
    expect(declared.get("github/member-ssh-key.keyType")).toBe("ssh-key");
  });

  it("give a policy that offers hybrid key exchange its hybrid groups", async () => {
    const all = await flagged();
    const valuesOf = (id: string) =>
      all.find((f) => `${f.typeKey}.${f.key}` === id)?.flag.values ?? {};
    const elb = valuesOf("aws/alb.sslPolicies");
    expect(elb["ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09"]).toContain("X25519MLKEM768");
    // Hybrid is offered next to the classical groups, not instead of them.
    expect(elb["ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09"]).toContain("secp256r1");
    expect(elb["ELBSecurityPolicy-2016-08"]).not.toContain("X25519MLKEM768");
    // CNSA 2.0 is pure ML-KEM, which is post-quantum and not a hybrid.
    expect(elb["ELBSecurityPolicy-TLS13-1-3-CNSA2-INTEROP1-FIPS-PQ-2026-07"]).toEqual([
      "MLKEM1024",
      "secp384r1",
    ]);
    // Every policy AWS names with -PQ- offers a post-quantum group.
    for (const [policy, groups] of Object.entries(elb)) {
      expect([policy, [...groups].some((g) => /MLKEM/.test(g))]).toEqual([
        policy,
        policy.includes("-PQ-"),
      ]);
    }
    expect(valuesOf("cloudflare/zone.originTlsCompliance")["pqh"]).toBe("X25519MLKEM768");
    expect(valuesOf("gcp/kms-key.algorithm")["KEM_ECDH_P256"]).toBe("ECDH-P256");
    expect(valuesOf("gcp/kms-key.algorithm")["PQ_SIGN_ML_DSA_65"]).toBe("ML-DSA-65");
    expect(valuesOf("aws/kms-key.keySpec")["ML_KEM_768"]).toBe("ML-KEM-768");
    // An SSH policy keeps its order: the hybrid is what the server prefers.
    expect(
      valuesOf("aws/transfer-server.sshKexPolicy")["TransferSecurityPolicy-2025-03"]?.[0],
    ).toBe("mlkem768x25519-sha256");
    expect(
      [
        ...(valuesOf("aws/transfer-server.sshKexPolicy")["TransferSecurityPolicy-2024-01"] ?? []),
      ].some((kex) => /mlkem/.test(kex)),
    ).toBe(false);
    // Google's DEFERRED is the one value that keeps a load balancer classical
    // (until October 2027, which is when this map has to change).
    const gcpPq = valuesOf("gcp/ssl-policy.postQuantumKeyExchange");
    expect(gcpPq["DEFAULT"]).toContain("X25519MLKEM768");
    expect(gcpPq["ENABLED"]).toContain("X25519MLKEM768");
    expect([...(gcpPq["DEFERRED"] ?? [])].some((g) => /MLKEM/.test(g))).toBe(false);
    const frontDoor = valuesOf("azure/azure-front-door-domain.serverTlsGroups");
    expect(frontDoor["prime256v1"]).toBe("secp256r1");
    expect(frontDoor["X25519MLKEM768"]).toBe("X25519MLKEM768");
    // Vault's `hybrid` is a composite signature, and a key Vault does not
    // hold itself is not given an algorithm.
    const transit = valuesOf("hashicorp-vault/vault-transit-key.keyAlgorithm");
    expect(
      lookupCryptoAlgorithm(String(transit["hybrid-ml-dsa-65-ecdsa-p256"]))?.entry.status,
    ).toBe("hybrid");
    expect(transit["managed_key"]).toBeUndefined();
  });
});

describe("principalRole declarations", () => {
  it("name fields the type actually declares", async () => {
    const loaded = await loader.loadPlugins();
    const suspicious: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        const p = type.principalRole;
        if (!p) continue;
        // Only the explicitly declared keys: a defaulted one that resolves to
        // nothing is the documented "we have no evidence" case.
        for (const key of [
          p.lastUsedKey,
          p.createdKey,
          p.adminIndicatorKey,
          p.parentKey,
          p.mfaKey,
        ]) {
          if (key === undefined) continue;
          if (!type.fields.some((f) => f.key === key)) {
            suspicious.push(`${plugin.manifest.id}/${type.id}.${key}`);
          }
        }
      }
    }
    expect(suspicious).toEqual([]);
  });

  it("only set adminValues alongside an adminIndicatorKey", async () => {
    const loaded = await loader.loadPlugins();
    const bad: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        const p = type.principalRole;
        if (!p) continue;
        if (p.adminValues !== undefined && p.adminIndicatorKey === undefined) {
          bad.push(`${plugin.manifest.id}/${type.id}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("only put mfaKey on user principals", async () => {
    const loaded = await loader.loadPlugins();
    const bad: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        const p = type.principalRole;
        if (!p) continue;
        if (p.mfaKey !== undefined && p.role !== "user") {
          bad.push(`${plugin.manifest.id}/${type.id}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  /**
   * The Revoke button dispatches `revokeActionId` through the ordinary
   * invoke-action path, so a typo'd id fails at the provider mid-review with a
   * message nobody can act on. Nothing else checks these strings.
   */
  it("name a revoke action the plugin's detail view actually offers", async () => {
    const loaded = await loader.loadPlugins();
    const declared: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        const actionId = type.principalRole?.revokeActionId;
        if (actionId) declared.push(`${plugin.manifest.id}/${type.id}:${actionId}`);
      }
    }
    // Each is a `{ type: "plugin-action" }` header action its plugin's
    // `invokeAction` already handles, and each revokes rather than deletes.
    expect(declared.sort()).toEqual([
      "anthropic/api-key:deactivate-key",
      "clickhouse/ch-api-key:disable",
      // Deleting a Capella API key or an Astra token is how those providers
      // revoke a credential; there is no disabled state to move it to.
      "couchbase-capella/capella-api-key:revoke",
      "datadog/user:disable",
      "datastax-astra/astra-token:revoke",
      "docker-hub/dockerhub-access-token:deactivate",
      "docker-hub/dockerhub-org-access-token:deactivate",
      "fastly/api-token:revoke",
      "influxdb-cloud/influx-token:deactivate",
      "jfrog/jfrog-access-token:revoke",
      "snowflake/snowflake-user:disable",
      "tailscale/user:suspend",
      "temporal-cloud/api-key:disable",
      "wasabi/access-key:deactivate",
      "weaviate-cloud/db-user:deactivate",
      "workos/organization-api-key:expire",
      "workos/organization-membership:deactivate",
    ]);
  });

  /**
   * `offboardByDelete` puts a Remove button on a departing person's
   * offboarding checklist that calls the plugin's `deleteResource`. Pinned so
   * a new declaration is a reviewed decision (a delete that also destroys data
   * the organization owns must never be offered as offboarding), and each
   * must be on a type the host can delete.
   */
  it("offer offboarding removal only on deletable membership and key types", async () => {
    const loaded = await loader.loadPlugins();
    const declared: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        if (!type.principalRole?.offboardByDelete) continue;
        declared.push(`${plugin.manifest.id}/${type.id}`);
        expect(type.supportsDelete, `${plugin.manifest.id}/${type.id}`).not.toBe(false);
      }
    }
    expect(declared.sort()).toEqual([
      "anthropic/organization-user",
      "anthropic/workspace-member",
      "docker-hub/dockerhub-member",
      "gitlab/group-member",
      "gitlab/project-member",
      "openai/organization-user",
      "openai/project-user",
      "turso/turso-organization-member",
    ]);
  });

  /**
   * Access-review findings and posture findings share one dismissal store
   * (`posture_dismissals`), keyed on `(organizationId, resourceId, ruleId)`.
   * The namespaces stay disjoint because the review's rule ids all start
   * `access-review:`: a plugin claiming that prefix would let one dismissal
   * silence a finding on the other surface.
   */
  it("leave the access-review rule-id namespace to the access review", async () => {
    const loaded = await loader.loadPlugins();
    const collisions: string[] = [];
    for (const { plugin } of loaded) {
      for (const type of plugin.resourceTypes) {
        for (const rule of type.postureChecks ?? []) {
          if (rule.id.startsWith("access-review:")) {
            collisions.push(`${plugin.manifest.id}/${type.id}/${rule.id}`);
          }
        }
      }
    }
    expect(collisions).toEqual([]);
  });
});

/**
 * The Metrics tab is stated twice, in two places that never see each other.
 *
 * The hosts *fetch* series when the resource type declares `supportsMetrics`
 * (or has a peer integration with `exposeMetricsToParent`: the managed-K8s
 * types get all of their series from the Kubernetes peer). The hosts *render*
 * the tab when the schema `renderDetail` returns carries `metricsCapability`.
 * Neither statement can see the other, nothing type-checks the pair, and both
 * ways of getting it wrong are silent:
 *
 *  - declaration without capability: the fetch fires, series come back, and
 *    there is no tab to put them in. This was issue #111: ~100 resource types
 *    across thirteen plugins, including everything AWS and Azure list.
 *  - capability without declaration: the tab is there and permanently empty,
 *    because nothing ever asks the plugin for the series.
 *
 * So assert the pair over the whole registry, in both directions, by actually
 * rendering each type. `createMockResource` gives every declared field a value,
 * which is what makes this catch a capability that a renderer only attaches on
 * some branch.
 */
describe("metrics declarations", () => {
  function renderEveryType(): Array<{
    id: string;
    hasMetrics: boolean;
    declaresCapability: boolean;
  }> {
    const out: Array<{ id: string; hasMetrics: boolean; declaresCapability: boolean }> = [];
    for (const plugin of registry.BUNDLED_PLUGINS) {
      const client = plugin.createClient(makeMockCredentials(plugin));
      for (const rt of plugin.resourceTypes) {
        const schema = client.renderDetail(createMockResource(plugin.manifest.id, rt));
        out.push({
          id: `${plugin.manifest.id}/${rt.id}`,
          hasMetrics: resourceTypeHasMetrics(rt),
          declaresCapability: !!schema.metricsCapability,
        });
      }
    }
    return out;
  }

  it("every type the host fetches metrics for renders a Metrics tab", () => {
    const stranded = renderEveryType()
      .filter((t) => t.hasMetrics && !t.declaresCapability)
      .map((t) => t.id);
    expect(
      stranded,
      "these types fetch metric series into a detail view with no Metrics tab",
    ).toEqual([]);
  });

  it("every Metrics tab belongs to a type the host fetches metrics for", () => {
    const empty = renderEveryType()
      .filter((t) => !t.hasMetrics && t.declaresCapability)
      .map((t) => t.id);
    expect(
      empty,
      "these types render a Metrics tab nothing will ever fetch series for — set supportsMetrics",
    ).toEqual([]);
  });

  /**
   * The flag alone is not enough: the host's condition is
   * `supportsMetrics && client.fetchMetricSeries`, so a type that declares it
   * on a plugin with no fetcher gets a tab that stays empty forever. Peer-only
   * types are exempt by construction: their series come from the peer's
   * client, which is why they leave `supportsMetrics` unset in the first place.
   */
  it("supportsMetrics only appears on plugins whose client can fetch series", () => {
    const bad: string[] = [];
    for (const plugin of registry.BUNDLED_PLUGINS) {
      const client = plugin.createClient(makeMockCredentials(plugin));
      if (typeof client.fetchMetricSeries === "function") continue;
      for (const rt of plugin.resourceTypes) {
        if (rt.supportsMetrics) bad.push(`${plugin.manifest.id}/${rt.id}`);
      }
    }
    expect(bad).toEqual([]);
  });
});

describe("getPlugin", () => {
  it("returns a loaded plugin by id", async () => {
    const p = await loader.getPlugin("aws");
    expect(p).toBeDefined();
    expect(p!.plugin.manifest.id).toBe("aws");
  });

  it("returns undefined for an unknown id", async () => {
    expect(await loader.getPlugin("does-not-exist")).toBeUndefined();
  });
});
