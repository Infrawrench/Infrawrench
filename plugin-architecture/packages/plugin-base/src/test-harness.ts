import { describe, it, expect } from "vitest";
import type { HostPlugin, HostPluginClient } from "./contract-effect.js";
import type { Plugin, PluginManifest } from "./manifest.js";
import type { ResourceInstance } from "./instance.js";
import type { ResourceTypeDefinition } from "./resource.js";
import { clientContractProblems, validatePluginContract } from "./define-plugin.js";
import { hostPlugin } from "./effect.js";
import {
  pluginManifestSchema,
  resourceTypeDefinitionSchema,
  detailViewSchema,
  validate,
} from "./validation/index.js";
import { findUnsafeSvgConstructs } from "./svg-safety.js";

/** Credentials that construct a client without contacting anything. */
export function makeMockCredentials(
  plugin: Pick<Plugin, "testCredentials">,
): Record<string, string> {
  return { ...plugin.testCredentials };
}

export function createMockResource(
  pluginId: string,
  resourceType: ResourceTypeDefinition,
): ResourceInstance {
  const fields: Record<string, string | number | boolean> = {};
  for (const field of resourceType.fields) {
    switch (field.kind) {
      case "string":
        fields[field.key] = `test-${field.key}`;
        break;
      case "number":
        fields[field.key] = 42;
        break;
      case "boolean":
        fields[field.key] = true;
        break;
      case "enum":
        fields[field.key] = field.enumValues?.[0] ?? "default";
        break;
      case "secret":
      case "association":
        fields[field.key] = `mock-${field.key}`;
        break;
      case "password":
        // Write-only: never populated from stored values, so leave it unset to
        // mirror what providers actually return.
        break;
    }
  }

  return {
    id: `mock-${pluginId}-${resourceType.id}-001`,
    pluginId,
    resourceTypeId: resourceType.id,
    accountId: `mock-account-${pluginId}`,
    displayName: `Test ${resourceType.displayName}`,
    fields,
    resolvedOutputs: {},
    secretStates: [],
    externalId: `ext-${resourceType.id}-001`,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * What is wrong with a plugin's `deployTarget` declaration, given its client:
 * one entry per problem, empty when it is sound. The manifest schema checks
 * shapes; this checks what only makes sense across fields: each target id
 * once, what it accepts, limits a route table can be checked against, sizes
 * offered smallest first, and that a target the router reaches by anything
 * other than plain HTTP comes with `deployRouterCredentials()` to sign with.
 */
export function deployTargetProblems(
  manifest: Pick<PluginManifest, "deployTarget">,
  client: object,
): string[] {
  const declaration = manifest.deployTarget;
  if (!declaration) return [];
  const problems: string[] = [];
  const has = (method: string) => typeof Reflect.get(client, method) === "function";
  const positiveInt = (n: number) => Number.isInteger(n) && n > 0;
  if (declaration.targets.length === 0) problems.push("deployTarget declares no targets");
  const seen = new Set<string>();
  for (const target of declaration.targets) {
    const at = `deployTarget.targets[${target.id}]`;
    if (seen.has(target.id)) problems.push(`${at} is declared more than once`);
    seen.add(target.id);
    if (!/^[a-z][a-z0-9-]*$/.test(target.id)) problems.push(`${at}.id is not lowercase kebab-case`);
    if (target.label.trim().length === 0) problems.push(`${at}.label is empty`);
    if (target.accepts.length === 0) problems.push(`${at}.accepts is empty`);
    if (new Set(target.accepts).size !== target.accepts.length) {
      problems.push(`${at}.accepts names an artifact kind twice`);
    }
    const { maxRequestBodyBytes, maxDurationSeconds } = target.limits;
    if (maxRequestBodyBytes !== null && !positiveInt(maxRequestBodyBytes)) {
      problems.push(`${at}.limits.maxRequestBodyBytes is not a positive integer`);
    }
    // A day: anything longer is no request limit a route table could be checked against.
    if (
      maxDurationSeconds !== null &&
      (!positiveInt(maxDurationSeconds) || maxDurationSeconds > 86_400)
    ) {
      problems.push(`${at}.limits.maxDurationSeconds is not between 1 and 86400`);
    }
    if (target.typicalDeploySeconds !== undefined && !positiveInt(target.typicalDeploySeconds)) {
      problems.push(`${at}.typicalDeploySeconds is not a positive integer`);
    }
    const sizes = target.memoryOptionsMb ?? [];
    if (target.memoryOptionsMb !== undefined && sizes.length === 0) {
      problems.push(`${at}.memoryOptionsMb is empty (leave it out instead)`);
    }
    if (sizes.some((size) => !positiveInt(size))) {
      problems.push(`${at}.memoryOptionsMb holds a size that is not a positive integer`);
    }
    if (sizes.some((size, i) => i > 0 && size <= (sizes[i - 1] ?? 0))) {
      problems.push(`${at}.memoryOptionsMb is not strictly ascending`);
    }
    if (target.invoke !== "http" && !has("deployRouterCredentials")) {
      problems.push(
        `${at}.invoke is ${target.invoke} but the client has no deployRouterCredentials()`,
      );
    }
  }
  if (declaration.helpLink && !declaration.helpLink.url.startsWith("https://")) {
    problems.push("deployTarget.helpLink.url is not https");
  }
  return problems;
}

export function runPluginContractTests(contract: Plugin, credentials?: Record<string, string>) {
  const creds = credentials ?? makeMockCredentials(contract);
  const plugin = hostPlugin(contract);

  describe(`${plugin.manifest.displayName} contract`, () => {
    describe("manifest", () => {
      it("passes validation", () => {
        const result = validate(pluginManifestSchema, plugin.manifest);
        expect(result.success ? [] : result.issues).toEqual([]);
      });

      it("has non-empty credentialFields", () => {
        expect(plugin.manifest.credentialFields.length).toBeGreaterThan(0);
      });

      it("logoSvg starts with <svg", () => {
        expect(plugin.manifest.logoSvg.trimStart()).toMatch(/^<svg/);
      });

      // Every host injects this string with `dangerouslySetInnerHTML` and
      // there is no script CSP behind those call sites, so "it looks like a
      // logo" is not enough: it has to be provably inert. The same predicate
      // refines `pluginManifestSchema`, so a failure here is a plugin that
      // would not have loaded; the assertion is repeated at the contract level
      // because this is where it names the offending construct.
      it("logoSvg contains nothing that can execute or fetch", () => {
        expect(findUnsafeSvgConstructs(plugin.manifest.logoSvg)).toEqual([]);
      });

      it("id is lowercase kebab-case", () => {
        expect(plugin.manifest.id).toMatch(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/);
      });

      if (plugin.manifest.sqlDriver) {
        it("sqlDriver.credentialKey exists in credentialFields", () => {
          const keys = plugin.manifest.credentialFields.map((f) => f.key);
          expect(keys).toContain(plugin.manifest.sqlDriver!.credentialKey);
        });
      }

      if (plugin.manifest.kvDriver) {
        it("kvDriver.credentialKey exists in credentialFields", () => {
          const keys = plugin.manifest.credentialFields.map((f) => f.key);
          expect(keys).toContain(plugin.manifest.kvDriver!.credentialKey);
        });
      }

      if (plugin.manifest.dockerDriver) {
        it("dockerDriver.credentialKey exists in credentialFields", () => {
          const keys = plugin.manifest.credentialFields.map((f) => f.key);
          expect(keys).toContain(plugin.manifest.dockerDriver!.credentialKey);
        });
      }
    });

    describe("resource types", () => {
      it("has at least one resource type", () => {
        expect(plugin.resourceTypes.length).toBeGreaterThan(0);
      });

      it("resource type IDs are unique", () => {
        const ids = plugin.resourceTypes.map((rt) => rt.id);
        expect(new Set(ids).size).toBe(ids.length);
      });

      for (const rt of plugin.resourceTypes) {
        it(`${rt.id} passes validation`, () => {
          const result = validate(resourceTypeDefinitionSchema, rt);
          expect(result.success ? [] : result.issues).toEqual([]);
        });

        if (rt.parentTypeId) {
          it(`${rt.id} parentTypeId references a sibling type`, () => {
            const siblingIds = plugin.resourceTypes.map((s) => s.id);
            expect(siblingIds).toContain(rt.parentTypeId);
          });
        }
      }
    });

    describe("client", () => {
      it("createClient does not throw", () => {
        expect(() => plugin.createClient(creds)).not.toThrow();
      });

      it("client has required methods", () => {
        const client = plugin.createClient(creds);
        expect(typeof client.listResources).toBe("function");
        expect(typeof client.getResource).toBe("function");
        expect(typeof client.resolveOutput).toBe("function");
        expect(typeof client.renderDetail).toBe("function");
        expect(typeof client.renderSidebarItem).toBe("function");
      });
    });

    describe("renderDetail", () => {
      const client = plugin.createClient(creds);

      for (const rt of plugin.resourceTypes) {
        it(`returns valid DetailViewSchema for ${rt.id}`, () => {
          const mockResource = createMockResource(plugin.manifest.id, rt);
          const schema = client.renderDetail(mockResource);
          const result = validate(detailViewSchema, schema);
          expect(result.success ? [] : result.issues).toEqual([]);
        });
      }
    });

    describe("renderSidebarItem", () => {
      const client = plugin.createClient(creds);

      for (const rt of plugin.resourceTypes) {
        it(`returns { id, label } for ${rt.id}`, () => {
          const mockResource = createMockResource(plugin.manifest.id, rt);
          const item = client.renderSidebarItem(mockResource);
          expect(item).toBeDefined();
          expect(typeof item.id).toBe("string");
          expect(item.id.length).toBeGreaterThan(0);
          expect(typeof item.label).toBe("string");
          expect(item.label.length).toBeGreaterThan(0);
        });
      }
    });

    describe("optional method consistency", () => {
      it("implements everything the manifest and resource types declare", () => {
        const client = plugin.createClient(creds);
        expect(clientContractProblems(contract, client)).toEqual([]);
        expect(validatePluginContract(contract)).toEqual([]);
      });

      const ciKinds = plugin.manifest.ciExecutor?.kinds ?? [];
      if (ciKinds.length > 0) {
        it("ciExecutor declares each kind once", () => {
          const kinds = ciKinds.map((k) => k.kind);
          expect(new Set(kinds).size).toBe(kinds.length);
        });
      }
      if (plugin.manifest.deployTarget) {
        it("deployTarget declares each target once, with sane limits and what it needs", () => {
          expect(deployTargetProblems(plugin.manifest, plugin.createClient(creds))).toEqual([]);
        });
      }
      const tokenFormats = plugin.manifest.tokenFormats ?? [];
      if (tokenFormats.length > 0) {
        it("tokenFormats are unique and name declared credential fields", () => {
          const keys = new Set(plugin.manifest.credentialFields.map((f) => f.key));
          const ids = tokenFormats.map((t) => t.id);
          expect(new Set(ids).size).toBe(ids.length);
          for (const format of tokenFormats) {
            expect(format.scannerTypes.length + (format.prefixes?.length ?? 0)).toBeGreaterThan(0);
            for (const field of format.credentialFields ?? []) expect(keys.has(field)).toBe(true);
          }
        });
      }
    });
  });
}

/**
 * Standard rendering tests for every plugin.
 * Validates that renderDetail and renderSidebarItem produce valid output
 * for each resource type. Plugins can pass extra test cases via `extras`.
 */
export function runPluginRenderingTests(
  contract: Plugin,
  extras?: (client: HostPluginClient, plugin: HostPlugin) => void,
) {
  const plugin = hostPlugin(contract);
  const client = plugin.createClient(makeMockCredentials(contract));

  describe(`${plugin.manifest.displayName} rendering`, () => {
    for (const rt of plugin.resourceTypes) {
      describe(rt.id, () => {
        const resource = createMockResource(plugin.manifest.id, rt);

        it("renderDetail returns valid schema", () => {
          const schema = client.renderDetail(resource);
          const result = validate(detailViewSchema, schema);
          expect(result.success ? [] : result.issues).toEqual([]);
        });

        it("renderDetail has non-empty title", () => {
          const schema = client.renderDetail(resource);
          expect(schema.title).toBeTruthy();
        });

        it("renderDetail has at least one section", () => {
          const schema = client.renderDetail(resource);
          expect(schema.sections.length).toBeGreaterThan(0);
        });

        it("renderSidebarItem returns valid shape", () => {
          const item = client.renderSidebarItem(resource);
          expect(typeof item.id).toBe("string");
          expect(item.id.length).toBeGreaterThan(0);
          expect(typeof item.label).toBe("string");
          expect(item.label.length).toBeGreaterThan(0);
        });
      });
    }

    extras?.(client, plugin);
  });
}

export { FakeHttpReply, fakeCiHttp } from "./ci-fake-http.js";
export type { FakeHttpCall } from "./ci-fake-http.js";
