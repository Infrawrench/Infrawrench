import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import type { ResourceInstance } from "@infrawrench/plugin-base";
import * as listers from "../resource-listers.js";
import type { ListerContext } from "../resource-listers/shared.js";
import { gcpGetCreateConfig, gcpCreateResource } from "../create-handlers.js";
import type { GcpCreateContext } from "../create-context.js";
import { updateSslPolicy } from "../ssl-policy-handlers.js";
import type { GcpClientContext } from "../shared.js";
import { gcpTerraformExport } from "../terraform.js";
import { SSL_POLICY_PQ_GROUPS, SslPolicyResourceType } from "../resources/ssl-policy.js";
import { CertificateAuthorityResourceType } from "../resources/certificate-authority.js";
import { CertificateManagerCertificateResourceType } from "../resources/certificate-manager-certificate.js";

const ACCT = "acct1";
const PROJ = "proj1";

// A self-signed P-256 certificate made for the lister tests; public material only.
const P256_CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBbDCCARKgAwIBAgIUCH/9Lj7IxLqkWTtCzATVhqwKHv0wCgYIKoZIzj0EAwIw
HDEaMBgGA1UEAwwRcDI1Ni5leGFtcGxlLnRlc3QwHhcNMjYxMjAzMTQzNjM4WhcN
MzYxMTMwMTQzNjM4WjAcMRowGAYDVQQDDBFwMjU2LmV4YW1wbGUudGVzdDBZMBMG
ByqGSM49AgEGCCqGSM49AwEHA0IABIQK5/r5n+ZIGpMB01nDRFe/k+5q5ObNWqJj
o6TBEqHTl9AapIsbXzjSdXrNeNu/yFRiuV7HeeBO9UIz/6vjpzCjMjAwMB0GA1Ud
DgQWBBQyjaWpHho1uVrd2mWM1k86UgpkJDAPBgNVHRMBAf8EBTADAQH/MAoGCCqG
SM49BAMCA0gAMEUCIHj7xB+pGKRQvTBxJTN9TCJ3cuaIDix5W8M5VUmEkuxvAiEA
2kCqwExrlLztMnbGq8knps95K0+XdfRNVY+HXrQikvk=
-----END CERTIFICATE-----`;

function listerCtx(opts: {
  get?: (url: string) => unknown;
  paginate?: (url: string, key: string) => unknown[];
}): ListerContext {
  return {
    get: vi.fn(async (url: string) => (opts.get ? opts.get(url) : {})) as ListerContext["get"],
    paginate: vi.fn(async (url: string, key: string) =>
      opts.paginate ? opts.paginate(url, key) : [],
    ) as ListerContext["paginate"],
    id: (a, t, e) => `${a}:${t}:${e}`,
    now: () => "2026-01-01T00:00:00.000Z",
  };
}

let fetchSpy: Mock;
beforeEach(() => {
  fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.spyOn(globalThis, "fetch").mockImplementation(fetchSpy as never);
});
afterEach(() => vi.restoreAllMocks());

function sent(i = 0): { url: string; method: string; body: Record<string, unknown> } {
  const [url, init] = fetchSpy.mock.calls[i]! as [string, RequestInit];
  return {
    url: String(url),
    method: String(init.method),
    body: init.body ? JSON.parse(init.body as string) : {},
  };
}

describe("listSslPolicies", () => {
  it("reads global and regional policies from the aggregated list", async () => {
    let asked = "";
    const ctx = listerCtx({
      get: (url) => {
        asked = url;
        return {
          items: {
            global: {
              sslPolicies: [
                {
                  name: "modern",
                  profile: "MODERN",
                  minTlsVersion: "TLS_1_2",
                  postQuantumKeyExchange: "DEFERRED",
                  enabledFeatures: ["A", "B"],
                  warnings: [{ code: "X", message: "careful" }],
                  creationTimestamp: "2026-05-01T00:00:00Z",
                },
              ],
            },
            "regions/europe-west1": {
              sslPolicies: [
                {
                  name: "eu",
                  profile: "CUSTOM",
                  minTlsVersion: "TLS_1_2",
                  customFeatures: ["TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256"],
                  region: "https://www.googleapis.com/compute/v1/projects/p/regions/europe-west1",
                },
              ],
            },
            "regions/us-east1": { warning: { code: "NO_RESULTS_ON_PAGE" } },
          },
        };
      },
    });
    const [global, regional] = await listers.listSslPolicies(ctx, ACCT, PROJ);
    expect(asked).toContain(`/projects/${PROJ}/aggregated/sslPolicies`);
    expect(global!.externalId).toBe("global/sslPolicies/modern");
    expect(global!.fields).toMatchObject({
      scope: "global",
      profile: "MODERN",
      minTlsVersion: "TLS_1_2",
      postQuantumKeyExchange: "DEFERRED",
      enabledFeatureCount: 2,
      warnings: "careful",
    });
    expect(regional!.externalId).toBe("regions/europe-west1/sslPolicies/eu");
    expect(regional!.fields["scope"]).toBe("europe-west1");
    expect(regional!.fields["customFeatures"]).toBe("TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256");
    // A policy that does not set it behaves as DEFAULT.
    expect(regional!.fields["postQuantumKeyExchange"]).toBe("DEFAULT");
  });

  it("maps every value of the setting, and only DEFERRED to classical groups", () => {
    const field = SslPolicyResourceType.fields.find((f) => f.key === "postQuantumKeyExchange")!;
    expect(field.crypto?.role).toBe("kex-setting");
    expect(Object.keys(field.crypto?.values ?? {}).sort()).toEqual([...field.enumValues!].sort());
    expect(SSL_POLICY_PQ_GROUPS["DEFAULT"]).toContain("X25519MLKEM768");
    expect(SSL_POLICY_PQ_GROUPS["ENABLED"]).toContain("X25519MLKEM768");
    // Hybrid is offered next to the classical groups, not instead of them.
    expect(SSL_POLICY_PQ_GROUPS["ENABLED"]).toContain("x25519");
    expect(SSL_POLICY_PQ_GROUPS["DEFERRED"]).toEqual(["x25519", "secp256r1", "secp384r1"]);
  });
});

describe("listCertificateManagerCertificates", () => {
  it("keeps the key algorithm and never the certificate", async () => {
    let asked = "";
    const ctx = listerCtx({
      paginate: (url, key) => {
        asked = `${url} ${key}`;
        return [
          {
            name: `projects/${PROJ}/locations/global/certificates/own`,
            selfManaged: {},
            pemCertificate: P256_CERTIFICATE,
            sanDnsnames: ["p256.example.test"],
            expireTime: "2036-11-30T14:36:38Z",
            scope: "ALL_REGIONS",
            usedBy: [{ name: "map-entry" }],
            createTime: "2026-12-03T00:00:00Z",
          },
          {
            name: `projects/${PROJ}/locations/europe-west1/certificates/pending`,
            managed: {
              domains: ["a.example.test"],
              state: "PROVISIONING",
              issuanceConfig: `projects/${PROJ}/locations/europe-west1/certificateIssuanceConfigs/cfg`,
            },
          },
          {
            name: `projects/${PROJ}/locations/global/certificates/workload`,
            managedIdentity: { identity: "spiffe://x/y", state: "ACTIVE" },
          },
        ];
      },
    });
    const [own, pending, workload] = await listers.listCertificateManagerCertificates(
      ctx,
      ACCT,
      PROJ,
    );
    expect(asked).toBe(
      `https://certificatemanager.googleapis.com/v1/projects/${PROJ}/locations/-/certificates certificates`,
    );
    expect(own!.fields).toMatchObject({
      name: "own",
      location: "global",
      type: "SELF_MANAGED",
      state: "ACTIVE",
      scope: "ALL_REGIONS",
      domains: "p256.example.test",
      keyAlgorithm: "ECDSA-P256",
      inUse: true,
    });
    expect(JSON.stringify(own)).not.toContain("BEGIN CERTIFICATE");
    expect(pending!.fields).toMatchObject({
      location: "europe-west1",
      type: "MANAGED",
      state: "PROVISIONING",
      scope: "DEFAULT",
      domains: "a.example.test",
      // Nothing issued yet: empty, never a guess.
      keyAlgorithm: "",
      issuanceConfig: "cfg",
      inUse: false,
    });
    expect(workload!.fields["type"]).toBe("MANAGED_IDENTITY");
  });

  it("flags the key algorithm as a certificate key", () => {
    const field = CertificateManagerCertificateResourceType.fields.find(
      (f) => f.key === "keyAlgorithm",
    )!;
    expect(field.crypto).toEqual({ role: "certificate-key" });
  });
});

describe("listCaPools", () => {
  it("summarises the key types a pool allows", async () => {
    const ctx = listerCtx({
      paginate: () => [
        {
          name: `projects/${PROJ}/locations/us-central1/caPools/strict`,
          tier: "ENTERPRISE",
          issuancePolicy: {
            maximumLifetime: "2592000s",
            allowedKeyTypes: [
              { rsa: { minModulusSize: "3072", maxModulusSize: "4096" } },
              { rsa: { minModulusSize: "2048", maxModulusSize: "2048" } },
              { rsa: { minModulusSize: "4096" } },
              { rsa: {} },
              { ellipticCurve: { signatureAlgorithm: "ECDSA_P384" } },
              { ellipticCurve: { signatureAlgorithm: "EDDSA_25519" } },
              { ellipticCurve: {} },
            ],
          },
          publishingOptions: { publishCaCert: true },
        },
        { name: `projects/${PROJ}/locations/us-east1/caPools/open`, tier: "DEVOPS" },
      ],
    });
    const [strict, open] = await listers.listCaPools(ctx, ACCT, PROJ);
    expect(strict!.fields).toMatchObject({
      name: "strict",
      location: "us-central1",
      tier: "ENTERPRISE",
      allowedKeyTypes:
        "RSA 3072 to 4096, RSA 2048, RSA 4096 or larger, RSA, ECDSA P-384, Ed25519, Any elliptic curve",
      maximumLifetime: "2592000s",
      publishCaCert: true,
      publishCrl: false,
    });
    // No allowed key types means the pool accepts any key.
    expect(open!.fields["allowedKeyTypes"]).toBe("Any");
  });
});

describe("listCertificateAuthorities", () => {
  const pool = `projects/${PROJ}/locations/us-central1/caPools/pool`;

  it("reads the key from the CA certificate, or the key spec before there is one", async () => {
    let asked = "";
    const ctx = listerCtx({
      paginate: (url) => {
        asked = url;
        return [
          {
            name: `${pool}/certificateAuthorities/on-kms`,
            type: "SELF_SIGNED",
            tier: "ENTERPRISE",
            state: "ENABLED",
            lifetime: "315360000s",
            keySpec: {
              cloudKmsKeyVersion:
                "projects/p/locations/l/keyRings/r/cryptoKeys/k/cryptoKeyVersions/1",
            },
            pemCaCertificates: [P256_CERTIFICATE],
            caCertificateDescriptions: [
              {
                subjectDescription: {
                  subject: { commonName: "Root" },
                  notAfterTime: "2036-11-30T14:36:38Z",
                },
              },
            ],
          },
          {
            name: `${pool}/certificateAuthorities/waiting`,
            type: "SUBORDINATE",
            state: "AWAITING_USER_ACTIVATION",
            keySpec: { algorithm: "RSA_PKCS1_4096_SHA256" },
            config: { subjectConfig: { subject: { commonName: "Sub" } } },
          },
          {
            name: `${pool}/certificateAuthorities/waiting-on-kms`,
            keySpec: {
              cloudKmsKeyVersion:
                "projects/p/locations/l/keyRings/r/cryptoKeys/k/cryptoKeyVersions/2",
            },
          },
        ];
      },
    });
    const [onKms, waiting, unknown] = await listers.listCertificateAuthorities(ctx, ACCT, PROJ);
    expect(asked).toBe(
      `https://privateca.googleapis.com/v1/projects/${PROJ}/locations/-/caPools/-/certificateAuthorities`,
    );
    expect(onKms!.fields).toMatchObject({
      name: "on-kms",
      caPool: "pool",
      location: "us-central1",
      type: "SELF_SIGNED",
      state: "ENABLED",
      keyAlgorithm: "ECDSA-P256",
      commonName: "Root",
      expireTime: "2036-11-30T14:36:38Z",
    });
    expect(onKms!.parentResourceId).toBe(`${ACCT}:ca-pool:${pool}`);
    expect(JSON.stringify(onKms)).not.toContain("BEGIN CERTIFICATE");
    expect(waiting!.fields).toMatchObject({
      keyAlgorithm: "RSA-4096",
      keySpec: "RSA_PKCS1_4096_SHA256",
      commonName: "Sub",
      expireTime: "",
    });
    // No certificate and a key the API does not describe: empty, never a guess.
    expect(unknown!.fields["keyAlgorithm"]).toBe("");
  });

  it("flags the key algorithm without a values map, since it is already a name", () => {
    const field = CertificateAuthorityResourceType.fields.find((f) => f.key === "keyAlgorithm")!;
    expect(field.crypto).toEqual({ role: "certificate-key" });
  });
});

describe("ssl-policy create", () => {
  function createCtx(): GcpCreateContext {
    return {
      get: vi.fn(async () => ({}) as never),
      paginate: vi.fn(async () => []),
      hostServices: undefined,
      token: vi.fn(async () => "tok"),
      project: "proj",
      id: (a, t, e) => `${a}:${t}:${e}`,
      now: () => "2026-01-01T00:00:00.000Z",
      machineTypeSpecCache: new Map(),
    };
  }

  it("offers pickers for scope, profile, TLS version and post-quantum key exchange", async () => {
    const config = await gcpGetCreateConfig(createCtx(), "ssl-policy");
    const byKey = new Map(config.fields.map((f) => [f.key, f]));
    for (const key of ["scope", "profile", "minTlsVersion", "postQuantumKeyExchange"]) {
      expect([key, byKey.get(key)?.kind]).toEqual([key, "select"]);
    }
  });

  it("creates a global policy", async () => {
    const out = await gcpCreateResource(createCtx(), "ssl-policy", "acct", {
      name: "strict",
      profile: "RESTRICTED",
      minTlsVersion: "TLS_1_3",
      postQuantumKeyExchange: "ENABLED",
      description: "edge",
    });
    expect(sent()).toEqual({
      url: "https://compute.googleapis.com/compute/v1/projects/proj/global/sslPolicies",
      method: "POST",
      body: {
        name: "strict",
        profile: "RESTRICTED",
        minTlsVersion: "TLS_1_3",
        postQuantumKeyExchange: "ENABLED",
        description: "edge",
      },
    });
    expect(out.id).toBe("acct:ssl-policy:global/sslPolicies/strict");
    expect(out.fields).toMatchObject({ scope: "global", postQuantumKeyExchange: "ENABLED" });
  });

  it("creates a regional policy with the defaults", async () => {
    const out = await gcpCreateResource(createCtx(), "ssl-policy", "acct", {
      name: "eu",
      scope: "europe-west1",
    });
    expect(sent().url).toBe(
      "https://compute.googleapis.com/compute/v1/projects/proj/regions/europe-west1/sslPolicies",
    );
    expect(sent().body).toEqual({
      name: "eu",
      profile: "MODERN",
      minTlsVersion: "TLS_1_2",
      postQuantumKeyExchange: "DEFAULT",
    });
    expect(out.externalId).toBe("regions/europe-west1/sslPolicies/eu");
    expect(out.fields["scope"]).toBe("europe-west1");
  });

  it("refuses a value outside the pickers, an unknown region and a failed call", async () => {
    const create = (fields: Record<string, string>) =>
      gcpCreateResource(createCtx(), "ssl-policy", "acct", fields);
    await expect(create({})).rejects.toThrow("needs a name");
    await expect(create({ name: "x", scope: "moon-1" })).rejects.toThrow("Unknown region");
    await expect(create({ name: "x", postQuantumKeyExchange: "NEVER" })).rejects.toThrow(
      "Post-quantum key exchange must be one of",
    );
    // A CUSTOM profile needs a cipher list the form cannot give.
    await expect(create({ name: "x", profile: "CUSTOM" })).rejects.toThrow("Profile must be");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockResolvedValueOnce(new Response("nope", { status: 400 }));
    await expect(create({ name: "x" })).rejects.toThrow("SSL policy create failed: 400: nope");
  });
});

describe("updateSslPolicy", () => {
  function policy(over: Partial<ResourceInstance> = {}): ResourceInstance {
    return {
      id: "acct:ssl-policy:global/sslPolicies/web",
      pluginId: "gcp",
      resourceTypeId: "ssl-policy",
      accountId: "acct",
      displayName: "web",
      fields: {
        name: "web",
        scope: "global",
        description: "",
        profile: "MODERN",
        minTlsVersion: "TLS_1_2",
        postQuantumKeyExchange: "DEFERRED",
      },
      resolvedOutputs: {},
      secretStates: [],
      externalId: "global/sslPolicies/web",
      createdAt: "t",
      updatedAt: "t",
      ...over,
    };
  }
  function clientCtx(): GcpClientContext {
    return {
      project: "proj",
      serviceAccountKey: {} as never,
      hostServices: undefined,
      token: vi.fn(async () => "tok"),
      get: vi.fn(async () => ({ fingerprint: "fp1" }) as never),
      paginate: vi.fn(async () => []),
      id: (a, t, e) => `${a}:${t}:${e}`,
      now: () => "t",
      getResource: vi.fn(),
    };
  }

  it("patches only what changed, with the current fingerprint", async () => {
    const ctx = clientCtx();
    await updateSslPolicy(ctx, policy(), {
      profile: "MODERN",
      minTlsVersion: "TLS_1_2",
      postQuantumKeyExchange: "ENABLED",
      description: "",
    });
    expect(ctx.get).toHaveBeenCalledWith(
      "https://compute.googleapis.com/compute/v1/projects/proj/global/sslPolicies/web",
    );
    expect(sent()).toEqual({
      url: "https://compute.googleapis.com/compute/v1/projects/proj/global/sslPolicies/web",
      method: "PATCH",
      body: { postQuantumKeyExchange: "ENABLED", fingerprint: "fp1" },
    });
  });

  it("patches a regional policy at its own path", async () => {
    await updateSslPolicy(
      clientCtx(),
      policy({ externalId: "regions/europe-west1/sslPolicies/eu" }),
      { description: "new" },
    );
    expect(sent().url).toContain("/projects/proj/regions/europe-west1/sslPolicies/eu");
    expect(sent().body).toEqual({ description: "new", fingerprint: "fp1" });
  });

  it("empties the cipher list when leaving a CUSTOM profile", async () => {
    const custom = policy();
    custom.fields["profile"] = "CUSTOM";
    await updateSslPolicy(clientCtx(), custom, { profile: "RESTRICTED" });
    expect(sent().body).toMatchObject({ profile: "RESTRICTED", customFeatures: [] });
  });

  it("sends nothing when nothing changed, and refuses what it cannot set", async () => {
    await updateSslPolicy(clientCtx(), policy(), { profile: "MODERN" });
    expect(fetchSpy).not.toHaveBeenCalled();
    await expect(updateSslPolicy(clientCtx(), policy(), { profile: "CUSTOM" })).rejects.toThrow(
      "CUSTOM profile",
    );
    await expect(
      updateSslPolicy(clientCtx(), policy(), { postQuantumKeyExchange: "NEVER" }),
    ).rejects.toThrow("must be one of");
    await expect(
      updateSslPolicy(clientCtx(), policy({ externalId: "../instances/x" }), { profile: "MODERN" }),
    ).rejects.toThrow("Cannot determine");
    fetchSpy.mockResolvedValueOnce(new Response("stale", { status: 412 }));
    await expect(
      updateSslPolicy(clientCtx(), policy(), { minTlsVersion: "TLS_1_0" }),
    ).rejects.toThrow("GCP Compute API 412: stale");
  });
});

describe("ssl-policy Terraform export", () => {
  function tfResource(fields: Record<string, string>): ResourceInstance {
    return {
      id: "a:ssl-policy:x",
      pluginId: "gcp",
      resourceTypeId: "ssl-policy",
      accountId: "a",
      displayName: "x",
      fields,
      resolvedOutputs: {},
      secretStates: [],
      externalId: "global/sslPolicies/x",
      createdAt: "t",
      updatedAt: "t",
    };
  }

  it("maps a global policy and leaves the default setting out", () => {
    const out = gcpTerraformExport.mapResource(
      tfResource({
        name: "web",
        scope: "global",
        profile: "MODERN",
        minTlsVersion: "TLS_1_2",
        postQuantumKeyExchange: "DEFAULT",
      }),
    );
    expect(out?.resource.type).toBe("google_compute_ssl_policy");
    expect(out?.resource.importId).toBe("web");
    expect(out?.resource.attributes).toEqual({
      name: { kind: "string", value: "web" },
      profile: { kind: "string", value: "MODERN" },
      min_tls_version: { kind: "string", value: "TLS_1_2" },
    });
  });

  it("maps a regional policy with its setting and custom ciphers", () => {
    const out = gcpTerraformExport.mapResource(
      tfResource({
        name: "eu",
        scope: "europe-west1",
        profile: "CUSTOM",
        minTlsVersion: "TLS_1_2",
        postQuantumKeyExchange: "DEFERRED",
        customFeatures: "A, B",
      }),
    );
    expect(out?.resource.type).toBe("google_compute_region_ssl_policy");
    expect(out?.resource.importId).toBe("europe-west1/eu");
    expect(out?.resource.attributes).toMatchObject({
      region: { value: "europe-west1" },
      post_quantum_key_exchange: { value: "DEFERRED" },
      custom_features: { kind: "list", items: [{ value: "A" }, { value: "B" }] },
    });
  });
});
