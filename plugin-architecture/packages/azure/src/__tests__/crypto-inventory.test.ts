import { describe, expect, it, vi } from "vitest";
import type { ResourceInstance } from "@infrawrench/plugin-base";
import * as listers from "../resource-listers.js";
import type { ListerContext } from "../resource-listers.js";
import { keyVaultKeyAlgorithm } from "../resource-listers/key-vault-keys.js";
import {
  FRONT_DOOR_MANAGED_GROUP_POLICIES,
  FRONT_DOOR_TLS_GROUPS,
  FRONT_DOOR_TLS_GROUP_VALUES,
  frontDoorEffectiveGroups,
} from "../front-door-tls.js";
import { parseFrontDoorGroups, updateFrontDoorDomain } from "../front-door-update.js";
import { deleteAzureResource } from "../delete-handlers.js";
import { azureTerraformExport } from "../terraform.js";
import { plugin } from "../plugin.js";

const ACCT = "acct";
const SUB = "/subscriptions/sub1";

function makeCtx(getImpl: (url: string) => unknown) {
  const get = vi.fn(async (url: string) => {
    const answer = getImpl(url);
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const ctx: ListerContext = {
    get: get as ListerContext["get"],
    post: vi.fn(async () => ({})) as ListerContext["post"],
    put: vi.fn(async () => ({})) as ListerContext["put"],
    del: vi.fn(async () => undefined),
    id: (a, t, e) => `${a}:${t}:${e}`,
    now: () => "2026-12-03T00:00:00Z",
    subscriptionId: "sub1",
  };
  return { ctx, get };
}

function typeOf(id: string) {
  const type = plugin.resourceTypes.find((t) => t.id === id);
  if (!type) throw new Error(`no type ${id}`);
  return type;
}

describe("keyVaultKeyAlgorithm", () => {
  it("names RSA keys by size and EC keys by curve", () => {
    expect(keyVaultKeyAlgorithm("RSA", 2048, "")).toBe("RSA-2048");
    expect(keyVaultKeyAlgorithm("RSA-HSM", 4096, "")).toBe("RSA-4096");
    expect(keyVaultKeyAlgorithm("EC", undefined, "P-256")).toBe("ECDSA-P256");
    expect(keyVaultKeyAlgorithm("EC-HSM", undefined, "P-521")).toBe("ECDSA-P521");
    expect(keyVaultKeyAlgorithm("EC", undefined, "P-256K")).toBe("ECDSA-secp256k1");
    expect(keyVaultKeyAlgorithm("oct-HSM", 256, "")).toBe("AES-256");
  });

  it("keeps the bare family when Azure sent no size or curve", () => {
    expect(keyVaultKeyAlgorithm("RSA", undefined, "")).toBe("RSA");
    expect(keyVaultKeyAlgorithm("EC", undefined, "")).toBe("EC");
    expect(keyVaultKeyAlgorithm("oct", undefined, "")).toBe("AES");
  });

  it("passes a key type it does not know through as Azure spelled it", () => {
    expect(keyVaultKeyAlgorithm("KEM-X", undefined, "")).toBe("KEM-X");
  });
});

describe("listKeyVaultKeys", () => {
  const vaultId = `${SUB}/resourceGroups/rg1/providers/Microsoft.KeyVault/vaults/kv1`;
  const vaults = { value: [{ id: vaultId, name: "kv1", location: "westeurope" }] };
  const listRow = (name: string) => ({
    id: `${vaultId}/keys/${name}`,
    name,
    location: "westeurope",
    properties: {
      attributes: { enabled: true, created: 1596493796, exp: 1900000000 },
      keyUri: `https://kv1.vault.azure.net:443/keys/${name}`,
    },
  });

  it("reads each key for its type, size and curve", async () => {
    const { ctx, get } = makeCtx((url) => {
      if (url.includes("/vaults?")) return vaults;
      if (url.includes("/keys?")) return { value: [listRow("rsa"), listRow("ec")] };
      if (url.includes("/keys/rsa?")) {
        return {
          ...listRow("rsa"),
          properties: {
            ...listRow("rsa").properties,
            kty: "RSA",
            keySize: 2048,
            keyOps: ["sign", "verify"],
            keyUriWithVersion: "https://kv1.vault.azure.net:443/keys/rsa/abc",
            rotationPolicy: { lifetimeActions: [{ action: { type: "rotate" } }] },
          },
        };
      }
      if (url.includes("/keys/ec?")) {
        return { ...listRow("ec"), properties: { kty: "EC-HSM", curveName: "P-384" } };
      }
      throw new Error(`unexpected ${url}`);
    });
    const keys = await listers.listKeyVaultKeys(ctx, ACCT);
    expect(get).toHaveBeenCalledWith(
      `https://management.azure.com${vaultId}/keys?api-version=2023-07-01`,
    );
    const byName = Object.fromEntries(keys.map((k) => [k.fields["name"], k]));
    expect(byName["rsa"]).toMatchObject({
      id: "acct:azure-key-vault-key:rg1/kv1/rsa",
      resourceTypeId: "azure-key-vault-key",
      externalId: "rg1/kv1/rsa",
      displayName: "kv1/rsa",
      createdAt: "2020-08-03T22:29:56.000Z",
      fields: {
        vaultName: "kv1",
        resourceGroup: "rg1",
        keyAlgorithm: "RSA-2048",
        keyType: "RSA",
        keySize: 2048,
        hsmBacked: false,
        keyOps: "sign, verify",
        enabled: true,
        expiresAt: "2030-03-17T17:46:40.000Z",
        autoRotate: true,
      },
      resolvedOutputs: { keyUriWithVersion: "https://kv1.vault.azure.net:443/keys/rsa/abc" },
    });
    expect(byName["ec"]!.fields).toMatchObject({
      keyAlgorithm: "ECDSA-P384",
      keyType: "EC-HSM",
      curve: "P-384",
      hsmBacked: true,
      autoRotate: false,
    });
  });

  it("uses the list row when it already carries the key type", async () => {
    const { ctx, get } = makeCtx((url) => {
      if (url.includes("/vaults?")) return vaults;
      if (url.includes("/keys?")) {
        return { value: [{ ...listRow("k"), properties: { kty: "RSA", keySize: 3072 } }] };
      }
      throw new Error(`unexpected ${url}`);
    });
    const [key] = await listers.listKeyVaultKeys(ctx, ACCT);
    expect(key!.fields["keyAlgorithm"]).toBe("RSA-3072");
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("leaves the algorithm out when the key cannot be read", async () => {
    const { ctx } = makeCtx((url) => {
      if (url.includes("/vaults?")) return vaults;
      if (url.includes("/keys?")) return { value: [listRow("k")] };
      return new Error("Azure API 500: boom");
    });
    const [key] = await listers.listKeyVaultKeys(ctx, ACCT);
    expect(key!.fields["name"]).toBe("k");
    expect("keyAlgorithm" in key!.fields).toBe(false);
    expect("keyType" in key!.fields).toBe(false);
  });

  it("fails the list when a vault's keys cannot be listed for another reason", async () => {
    const { ctx } = makeCtx((url) =>
      url.includes("/vaults?") ? vaults : new Error("Azure API 500: boom"),
    );
    await expect(listers.listKeyVaultKeys(ctx, ACCT)).rejects.toThrow("500");
  });

  it("drops the keys of a vault that is gone", async () => {
    const { ctx } = makeCtx((url) =>
      url.includes("/vaults?") ? vaults : new Error("Azure API 404: gone"),
    );
    expect(await listers.listKeyVaultKeys(ctx, ACCT)).toEqual([]);
  });

  it("never stores key material", () => {
    const type = typeOf("azure-key-vault-key");
    const keys = [...type.fields.map((f) => f.key), ...type.outputs.map((o) => o.key)];
    expect(keys.some((k) => /^(n|e|d|x|y|k|value|material)$/i.test(k))).toBe(false);
    expect(type.fields.find((f) => f.key === "keyAlgorithm")?.crypto).toEqual({
      role: "stored-key",
    });
    expect(type.supportsDelete).toBe(false);
  });
});

describe("Front Door key exchange policies", () => {
  it("lists the documented groups of the managed policies", () => {
    expect(FRONT_DOOR_MANAGED_GROUP_POLICIES["Standard"]).toEqual([
      "SecP256r1MLKEM768",
      "X25519MLKEM768",
      "prime256v1",
      "secp384r1",
      "secp521r1",
    ]);
    // Enhanced is Standard without the X25519-based exchanges.
    expect(FRONT_DOOR_MANAGED_GROUP_POLICIES["Enhanced"]).toEqual(
      FRONT_DOOR_MANAGED_GROUP_POLICIES["Standard"]!.filter((g) => !g.includes("X25519")),
    );
    expect(FRONT_DOOR_MANAGED_GROUP_POLICIES["Custom"]).toBeUndefined();
  });

  it("maps every group Azure names, and only those", () => {
    expect(Object.keys(FRONT_DOOR_TLS_GROUP_VALUES).sort()).toEqual(
      [...FRONT_DOOR_TLS_GROUPS].sort(),
    );
    for (const groups of Object.values(FRONT_DOOR_MANAGED_GROUP_POLICIES)) {
      for (const group of groups) expect(FRONT_DOOR_TLS_GROUP_VALUES[group]).toBeDefined();
    }
  });

  it("reads a custom policy from its own list and guesses nothing", () => {
    expect(frontDoorEffectiveGroups("Custom", ["secp384r1", "X25519"])).toBe("secp384r1,X25519");
    expect(frontDoorEffectiveGroups("Custom", undefined)).toBe("");
    expect(frontDoorEffectiveGroups("Stricter", ["secp384r1"])).toBe("");
  });

  it("flags the groups field and the hostname, not the policy name", () => {
    for (const id of ["azure-front-door-endpoint", "azure-front-door-domain"]) {
      const type = typeOf(id);
      expect(type.fields.find((f) => f.key === "serverTlsGroups")?.crypto).toEqual({
        role: "tls-policy",
        values: FRONT_DOOR_TLS_GROUP_VALUES,
      });
      expect(type.fields.find((f) => f.key === "serverTlsGroupPolicy")?.crypto).toBeUndefined();
      expect(type.outputs.find((o) => o.key === "hostName")?.crypto).toEqual({ role: "endpoint" });
    }
  });
});

describe("Front Door listers", () => {
  const afdId = `${SUB}/resourceGroups/rg1/providers/Microsoft.Cdn/profiles/fd1`;
  const profiles = {
    value: [
      {
        id: afdId,
        name: "fd1",
        location: "Global",
        sku: { name: "Premium_AzureFrontDoor" },
        properties: {
          provisioningState: "Succeeded",
          resourceState: "Active",
          frontDoorId: "guid-1",
          originResponseTimeoutSeconds: 60,
        },
      },
      {
        id: `${SUB}/resourceGroups/rg1/providers/Microsoft.Cdn/profiles/classic`,
        name: "classic",
        sku: { name: "Standard_Microsoft" },
        properties: {},
      },
    ],
  };
  const domain = (name: string, tlsSettings: Record<string, unknown> | undefined) => ({
    id: `${afdId}/customDomains/${name}`,
    name,
    properties: {
      hostName: `${name}.example.com`,
      domainValidationState: "Approved",
      provisioningState: "Succeeded",
      deploymentStatus: "Succeeded",
      ...(tlsSettings ? { tlsSettings } : {}),
    },
  });

  it("lists Front Door profiles and skips classic CDN ones", async () => {
    const { ctx, get } = makeCtx(() => profiles);
    const out = await listers.listFrontDoorProfiles(ctx, ACCT);
    expect(get).toHaveBeenCalledWith(
      "https://management.azure.com/subscriptions/sub1/providers/Microsoft.Cdn/profiles?api-version=2026-07-01",
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      id: "acct:azure-front-door:rg1/fd1",
      externalId: "rg1/fd1",
      fields: { name: "fd1", sku: "Premium_AzureFrontDoor", originResponseTimeoutSeconds: 60 },
      resolvedOutputs: { frontDoorId: "guid-1", resourceId: afdId },
    });
  });

  it("gives an endpoint its hostname and the Standard groups", async () => {
    const { ctx } = makeCtx((url) => {
      if (url.includes("/profiles?")) return profiles;
      if (url.includes("/fd1/afdEndpoints?")) {
        return {
          value: [
            {
              id: `${afdId}/afdEndpoints/web`,
              name: "web",
              properties: {
                hostName: "web-abc.z01.azurefd.net",
                enabledState: "Enabled",
                provisioningState: "Succeeded",
              },
            },
          ],
        };
      }
      throw new Error(`unexpected ${url}`);
    });
    const [endpoint] = await listers.listFrontDoorEndpoints(ctx, ACCT);
    expect(endpoint).toMatchObject({
      id: "acct:azure-front-door-endpoint:rg1/fd1/web",
      fields: {
        profileName: "fd1",
        enabledState: "Enabled",
        serverTlsGroupPolicy: "Standard",
        serverTlsGroups: "SecP256r1MLKEM768,X25519MLKEM768,prime256v1,secp384r1,secp521r1",
      },
      resolvedOutputs: { hostName: "web-abc.z01.azurefd.net" },
    });
  });

  it("reads a custom domain's TLS settings and key exchange policy", async () => {
    const { ctx, get } = makeCtx((url) => {
      if (url.includes("/profiles?")) return profiles;
      if (url.includes("/fd1/customDomains?")) {
        return {
          value: [
            domain("unset", { certificateType: "ManagedCertificate", minimumTlsVersion: "TLS12" }),
            domain("enhanced", {
              certificateType: "ManagedCertificate",
              serverTlsGroupPolicy: "Enhanced",
            }),
            domain("custom", {
              certificateType: "CustomerCertificate",
              minimumTlsVersion: "TLS13",
              cipherSuiteSetType: "TLS12_2023",
              serverTlsGroupPolicy: "Custom",
              serverTlsGroups: ["SecP384r1MLKEM1024", "secp384r1"],
            }),
            domain("classical", {
              certificateType: "ManagedCertificate",
              serverTlsGroupPolicy: "Custom",
              serverTlsGroups: ["prime256v1"],
            }),
          ],
        };
      }
      throw new Error(`unexpected ${url}`);
    });
    const out = await listers.listFrontDoorDomains(ctx, ACCT);
    expect(get).toHaveBeenCalledWith(
      `https://management.azure.com${afdId}/customDomains?api-version=2026-07-01`,
    );
    const byName = Object.fromEntries(out.map((d) => [d.fields["name"], d]));
    // No policy on the domain is the documented default.
    expect(byName["unset"]!.fields).toMatchObject({
      minimumTlsVersion: "TLS12",
      serverTlsGroupPolicy: "Standard",
      serverTlsGroups: "SecP256r1MLKEM768,X25519MLKEM768,prime256v1,secp384r1,secp521r1",
    });
    expect(byName["enhanced"]!.fields["serverTlsGroups"]).toBe(
      "SecP256r1MLKEM768,prime256v1,secp384r1,secp521r1",
    );
    expect(byName["custom"]).toMatchObject({
      id: "acct:azure-front-door-domain:rg1/fd1/custom",
      displayName: "custom.example.com",
      fields: {
        certificateType: "CustomerCertificate",
        cipherSuiteSetType: "TLS12_2023",
        serverTlsGroupPolicy: "Custom",
        serverTlsGroups: "SecP384r1MLKEM1024,secp384r1",
      },
      resolvedOutputs: { hostName: "custom.example.com" },
    });
    // A custom policy can be classical only.
    expect(byName["classical"]!.fields["serverTlsGroups"]).toBe("prime256v1");
  });

  it("reads no children of a classic CDN profile", async () => {
    const { ctx, get } = makeCtx((url) => (url.includes("/profiles?") ? profiles : { value: [] }));
    await listers.listFrontDoorDomains(ctx, ACCT);
    expect(get.mock.calls.some(([url]) => String(url).includes("/classic/"))).toBe(false);
  });
});

function instance(typeId: string, externalId: string, fields = {}): ResourceInstance {
  return {
    id: `acct:${typeId}:${externalId}`,
    pluginId: "azure",
    resourceTypeId: typeId,
    accountId: ACCT,
    displayName: externalId,
    fields,
    resolvedOutputs: {},
    secretStates: [],
    externalId,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

describe("updateFrontDoorDomain", () => {
  const url =
    "https://management.azure.com/subscriptions/sub1/resourceGroups/rg1/providers/Microsoft.Cdn/profiles/fd1/customDomains/www?api-version=2026-07-01";
  const current = {
    properties: {
      hostName: "www.example.com",
      tlsSettings: {
        certificateType: "CustomerCertificate",
        minimumTlsVersion: "TLS12",
        secret: { id: "/secret" },
        serverTlsGroupPolicy: "Custom",
        serverTlsGroups: ["prime256v1"],
      },
    },
  };
  const makeHttp = (body: unknown = current) => ({
    get: vi.fn(async () => body),
    patch: vi.fn(async (_url: string, _body: unknown) => ({})),
    subscriptionId: "sub1",
  });
  const www = instance("azure-front-door-domain", "rg1/fd1/www");

  it("sends the domain's TLS settings back with only the policy changed", async () => {
    const http = makeHttp();
    await updateFrontDoorDomain(http as never, www, { serverTlsGroupPolicy: "Enhanced" });
    expect(http.get).toHaveBeenCalledWith(url);
    expect(http.patch).toHaveBeenCalledWith(url, {
      properties: {
        tlsSettings: {
          certificateType: "CustomerCertificate",
          minimumTlsVersion: "TLS12",
          secret: { id: "/secret" },
          serverTlsGroupPolicy: "Enhanced",
        },
      },
    });
  });

  it("sends the chosen groups with a Custom policy, in Azure's spelling", async () => {
    const http = makeHttp();
    await updateFrontDoorDomain(http as never, www, {
      serverTlsGroupPolicy: "Custom",
      serverTlsGroups: "x25519mlkem768, secp384r1, secp384r1",
    });
    const body = http.patch.mock.calls[0]![1] as {
      properties: { tlsSettings: Record<string, unknown> };
    };
    expect(body.properties.tlsSettings["serverTlsGroups"]).toEqual(["X25519MLKEM768", "secp384r1"]);
  });

  it("refuses a group Azure does not offer, a Custom policy with none, and an unknown policy", async () => {
    expect(() => parseFrontDoorGroups("secp384r1, ffdhe2048")).toThrow("ffdhe2048");
    const http = makeHttp();
    await expect(
      updateFrontDoorDomain(http as never, www, {
        serverTlsGroupPolicy: "Custom",
        serverTlsGroups: " ",
      }),
    ).rejects.toThrow("at least one");
    await expect(
      updateFrontDoorDomain(http as never, www, { serverTlsGroupPolicy: "Strict" }),
    ).rejects.toThrow("not a Front Door key exchange policy");
    expect(http.patch).not.toHaveBeenCalled();
  });

  it("refuses a domain with no HTTPS settings", async () => {
    const http = makeHttp({ properties: { hostName: "www.example.com" } });
    await expect(
      updateFrontDoorDomain(http as never, www, { serverTlsGroupPolicy: "Standard" }),
    ).rejects.toThrow("no HTTPS settings");
    expect(http.patch).not.toHaveBeenCalled();
  });
});

describe("deleting Front Door resources", () => {
  const run = async (typeId: string, externalId: string) => {
    const del = vi.fn(async (_url: string) => undefined);
    const ctx = {
      del,
      subscriptionId: "sub1",
      getResource: vi.fn(async () => instance(typeId, externalId)),
    };
    await deleteAzureResource(ctx as never, typeId, "id", ACCT);
    return del.mock.calls[0]![0];
  };

  it("deletes a profile, an endpoint and a custom domain at their own paths", async () => {
    const base =
      "https://management.azure.com/subscriptions/sub1/resourceGroups/rg1/providers/Microsoft.Cdn/profiles/fd1";
    expect(await run("azure-front-door", "rg1/fd1")).toBe(`${base}?api-version=2026-07-01`);
    expect(await run("azure-front-door-endpoint", "rg1/fd1/web")).toBe(
      `${base}/afdEndpoints/web?api-version=2026-07-01`,
    );
    expect(await run("azure-front-door-domain", "rg1/fd1/www")).toBe(
      `${base}/customDomains/www?api-version=2026-07-01`,
    );
  });
});

describe("terraform export", () => {
  it("maps a Front Door profile", () => {
    expect(
      azureTerraformExport.mapResource(
        instance("azure-front-door", "rg1/fd1", {
          name: "fd1",
          resourceGroup: "rg1",
          sku: "Standard_AzureFrontDoor",
        }),
      ),
    ).toMatchObject({
      resource: {
        type: "azurerm_cdn_frontdoor_profile",
        attributes: { sku_name: { value: "Standard_AzureFrontDoor" } },
      },
    });
  });
});
