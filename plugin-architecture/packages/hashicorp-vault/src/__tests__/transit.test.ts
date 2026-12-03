import { hostClient } from "@infrawrench/plugin-base/effect";
import { describe, expect, it } from "vitest";
import { VaultClient } from "../client.js";
import { mapTransitKey, TRANSIT_KEY_ALGORITHMS, transitKeyAlgorithm } from "../mappers.js";
import { renderVaultDetail } from "../render.js";
import { TransitKeyResourceType } from "../resource-types.js";
import { vaultTerraformExport } from "../terraform.js";
import type { Call } from "./helpers.js";
import { makeHttp } from "./helpers.js";

const ACCOUNT = "acct";
/** Stands in for the public key Vault returns with an asymmetric key version. */
const PUBLIC_KEY = "-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQ\n-----END PUBLIC KEY-----";

function client(route: (call: Call) => unknown) {
  const { http, calls } = makeHttp(route);
  return {
    c: hostClient(
      new VaultClient({ address: "https://vault.example.com:8200", token: "hvs.t" }, {
        http,
      } as never),
    ),
    calls,
  };
}

const KEYS: Record<string, unknown> = {
  orders: {
    type: "aes256-gcm96",
    latest_version: 2,
    min_decryption_version: 1,
    min_encryption_version: 0,
    deletion_allowed: false,
    exportable: false,
    auto_rotate_period: 2_592_000,
    supports_encryption: true,
    supports_decryption: true,
    supports_signing: false,
    supports_derivation: true,
    keys: { "1": 1_442_851_412, "2": 1_760_000_000 },
  },
  signer: {
    type: "ecdsa-p256",
    latest_version: 1,
    supports_signing: true,
    keys: {
      "1": { creation_time: "2026-05-01T10:00:00Z", name: "P-256", public_key: PUBLIC_KEY },
    },
  },
};

const route = (call: Call) => {
  const p = call.url.pathname;
  if (p === "/v1/sys/mounts")
    return { data: { "transit/": { type: "transit" }, "secret/": { type: "kv" } } };
  if (p === "/v1/transit/keys" && call.url.searchParams.get("list"))
    return { data: { keys: Object.keys(KEYS) } };
  const name = /^\/v1\/transit\/keys\/([^/]+)$/.exec(p)?.[1];
  if (name && call.method === "GET") {
    return KEYS[name] ? { data: KEYS[name] } : { status: 404, body: { errors: [] } };
  }
  return {};
};

describe("the algorithm a transit key is named by", () => {
  it("is the type as Vault wrote it for the types that say everything", () => {
    expect(transitKeyAlgorithm({ type: "rsa-4096" })).toBe("rsa-4096");
    expect(transitKeyAlgorithm({ type: "aes256-gcm96" })).toBe("aes256-gcm96");
    expect(transitKeyAlgorithm({})).toBeUndefined();
  });

  it("adds the parameter set to the post-quantum types", () => {
    expect(transitKeyAlgorithm({ type: "ml-dsa", parameter_set: "65" })).toBe("ml-dsa-65");
    expect(transitKeyAlgorithm({ type: "slh-dsa", parameter_set: "SLH-DSA-SHAKE-192f" })).toBe(
      "slh-dsa-shake-192f",
    );
    // A set this plugin has not heard of is not guessed at.
    expect(transitKeyAlgorithm({ type: "ml-dsa", parameter_set: "99" })).toBe("ml-dsa");
    expect(transitKeyAlgorithm({ type: "slh-dsa" })).toBe("slh-dsa");
  });

  it("names both halves of a hybrid key", () => {
    expect(
      transitKeyAlgorithm({
        type: "hybrid",
        parameter_set: "87",
        hybrid_key_type_pqc: "ml-dsa",
        hybrid_key_type_ec: "ecdsa-p384",
      }),
    ).toBe("hybrid-ml-dsa-87-ecdsa-p384");
    expect(transitKeyAlgorithm({ type: "hybrid", parameter_set: "65" })).toBe("hybrid");
  });

  it("follows the newest version after a rotation that changed the algorithm", () => {
    expect(
      transitKeyAlgorithm({
        type: "ecdsa-p256",
        latest_version_type: "ml-dsa",
        parameter_set: "44",
      }),
    ).toBe("ml-dsa-44");
  });

  it("has a values entry for everything it can say, except a managed key", () => {
    const said = [
      transitKeyAlgorithm({ type: "ml-dsa", parameter_set: "44" }),
      transitKeyAlgorithm({ type: "ml-dsa" }),
      transitKeyAlgorithm({ type: "slh-dsa", parameter_set: "slh-dsa-sha2-128s" }),
      transitKeyAlgorithm({ type: "slh-dsa" }),
      transitKeyAlgorithm({ type: "hybrid", parameter_set: "44", hybrid_key_type_ec: "ed25519" }),
      transitKeyAlgorithm({ type: "hybrid" }),
      transitKeyAlgorithm({ type: "hmac" }),
    ];
    for (const word of said) expect(TRANSIT_KEY_ALGORITHMS[word!]).toBeTruthy();
    expect(TRANSIT_KEY_ALGORITHMS["managed_key"]).toBeUndefined();
    expect(TRANSIT_KEY_ALGORITHMS["rsa-2048"]).toBe("RSA-2048");
    expect(TRANSIT_KEY_ALGORITHMS["ml-dsa-65"]).toBe("ML-DSA-65");
    expect(TRANSIT_KEY_ALGORITHMS["slh-dsa-shake-256f"]).toBe("SLH-DSA-SHAKE-256f");
    expect(TRANSIT_KEY_ALGORITHMS["hybrid-ml-dsa-65-ecdsa-p256"]).toBe("ML-DSA-65-ECDSA-P256");
    // 16 plain types, 3 bare post-quantum types, 3 ML-DSA sets, 12 SLH-DSA sets, 3 x 4 hybrids.
    expect(Object.keys(TRANSIT_KEY_ALGORITHMS)).toHaveLength(46);
  });

  it("is the field the type flags as a stored key", () => {
    const field = TransitKeyResourceType.fields.find((f) => f.key === "keyAlgorithm");
    expect(field?.crypto).toEqual({ role: "stored-key", values: TRANSIT_KEY_ALGORITHMS });
  });
});

describe("transit keys", () => {
  it("lists the keys of every transit engine with one read each", async () => {
    const { c, calls } = client(route);
    const keys = await c.listResources("vault-transit-key", ACCOUNT);
    expect(keys.map((k) => k.externalId)).toEqual(["transit::orders", "transit::signer"]);
    expect(keys[0]!.parentResourceId).toBe(`${ACCOUNT}:vault-mount:transit`);
    expect(keys[0]!.fields).toMatchObject({
      mount: "transit",
      name: "orders",
      type: "aes256-gcm96",
      keyAlgorithm: "aes256-gcm96",
      latestVersion: 2,
      autoRotatePeriod: 2_592_000,
      createdAt: "2015-09-21T16:03:32.000Z",
      rotatedAt: "2025-10-09T08:53:20.000Z",
      supportsEncryption: true,
    });
    expect(keys[1]!.fields).toMatchObject({
      keyAlgorithm: "ecdsa-p256",
      rotatedAt: "2026-05-01T10:00:00.000Z",
    });
    expect(calls.map((x) => x.url.pathname)).not.toContain("/v1/secret/keys");
    // Nothing reads or exports key material.
    expect(calls.every((x) => x.method === "GET")).toBe(true);
    expect(calls.some((x) => /\/(export|backup|wrapping_key)/.test(x.url.pathname))).toBe(false);
  });

  it("keeps no public key from an asymmetric key", async () => {
    const { c } = client(route);
    const keys = await c.listResources("vault-transit-key", ACCOUNT);
    const one = await c.getResource(
      "vault-transit-key",
      `${ACCOUNT}:vault-transit-key:transit::signer`,
      ACCOUNT,
    );
    expect(JSON.stringify([keys, one])).not.toContain("PUBLIC KEY");
  });

  it("keeps a key whose read is refused, without an algorithm", async () => {
    const { c } = client((call) =>
      call.url.pathname === "/v1/transit/keys/orders"
        ? { status: 403, body: { errors: ["permission denied"] } }
        : route(call),
    );
    const keys = await c.listResources("vault-transit-key", ACCOUNT);
    expect(keys.map((k) => k.fields["keyAlgorithm"])).toEqual([undefined, "ecdsa-p256"]);
  });

  it("creates a hybrid key with its parameter set and both halves", async () => {
    const { c, calls } = client((call) =>
      call.method === "GET"
        ? {
            data: {
              type: "hybrid",
              parameter_set: "65",
              hybrid_key_type_pqc: "ml-dsa",
              hybrid_key_type_ec: "ed25519",
            },
          }
        : {},
    );
    const key = await c.createResource("vault-transit-key", ACCOUNT, {
      mount: "transit",
      name: "release",
      type: "hybrid",
      mlDsaParameterSet: "65",
      hybridKeyTypeEc: "ed25519",
      autoRotatePeriod: "720h",
    });
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url.pathname).toBe("/v1/transit/keys/release");
    expect(calls[0]!.body).toEqual({
      type: "hybrid",
      parameter_set: "65",
      hybrid_key_type_pqc: "ml-dsa",
      hybrid_key_type_ec: "ed25519",
      auto_rotate_period: "720h",
    });
    expect(key.fields["keyAlgorithm"]).toBe("hybrid-ml-dsa-65-ed25519");
  });

  it("sends no parameter set for a type that has none", async () => {
    const { c, calls } = client((call) =>
      call.method === "GET" ? { data: { type: "rsa-4096" } } : {},
    );
    await c.createResource(
      "vault-transit-key",
      ACCOUNT,
      { name: "wrap", type: "rsa-4096", mlDsaParameterSet: "65" },
      `${ACCOUNT}:vault-mount:transit`,
    );
    expect(calls[0]!.body).toEqual({ type: "rsa-4096" });
  });

  it("offers the engines and the types as pickers", async () => {
    const { c } = client(route);
    const config = await c.getCreateConfig("vault-transit-key");
    const field = (key: string) => config.fields.find((f) => f.key === key);
    expect(field("mount")?.options?.map((o) => o.id)).toEqual(["transit"]);
    expect(field("type")?.options?.map((o) => o.id)).toContain("ml-dsa");
    expect(field("slhDsaParameterSet")?.options).toHaveLength(12);
  });

  it("updates the config, rotates and deletes on the key's own paths", async () => {
    const { c, calls } = client(route);
    const id = `${ACCOUNT}:vault-transit-key:transit::orders`;
    await c.updateResource("vault-transit-key", id, ACCOUNT, {
      minDecryptionVersion: "2",
      deletionAllowed: "true",
      autoRotatePeriod: "",
    });
    await c.invokeAction("vault-transit-key", id, "rotate", ACCOUNT);
    await c.deleteResource("vault-transit-key", id, ACCOUNT);
    const writes = calls.filter((x) => x.method !== "GET");
    expect(writes.map((w) => `${w.method} ${w.url.pathname}`)).toEqual([
      "POST /v1/transit/keys/orders/config",
      "POST /v1/transit/keys/orders/rotate",
      "DELETE /v1/transit/keys/orders",
    ]);
    expect(writes[0]!.body).toEqual({
      min_decryption_version: 2,
      deletion_allowed: true,
      auto_rotate_period: 0,
    });
  });

  it("offers Rotate, but not for a managed key", () => {
    const labels = (type: string) =>
      (
        renderVaultDetail(mapTransitKey(ACCOUNT, "transit", "k", { type }), "https://v")
          .headerActions ?? []
      ).map((a) => (a.kind === "action" ? a.label : ""));
    expect(labels("ecdsa-p256")).toEqual(["Rotate"]);
    expect(labels("managed_key")).toEqual([]);
  });

  it("exports to Terraform without key material", () => {
    const out = vaultTerraformExport.mapResource(
      mapTransitKey(ACCOUNT, "transit", "release", {
        type: "ml-dsa",
        parameter_set: "65",
        deletion_allowed: true,
        auto_rotate_period: 3600,
        keys: { "1": { creation_time: "2026-05-01T10:00:00Z", hybrid_public_key: PUBLIC_KEY } },
      }),
    );
    expect(out?.resource).toMatchObject({
      type: "vault_transit_secret_backend_key",
      name: "transit_release",
      importId: "transit/keys/release",
    });
    expect(out?.resource.attributes).toEqual({
      backend: { kind: "string", value: "transit" },
      name: { kind: "string", value: "release" },
      type: { kind: "string", value: "ml-dsa" },
      parameter_set: { kind: "string", value: "65" },
      deletion_allowed: { kind: "bool", value: true },
      auto_rotate_period: { kind: "number", value: 3600 },
    });
    expect(
      vaultTerraformExport.mapResource(
        mapTransitKey(ACCOUNT, "transit", "hsm", { type: "managed_key" }),
      ),
    ).toBeNull();
  });
});
