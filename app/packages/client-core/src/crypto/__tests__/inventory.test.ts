import { describe, expect, it } from "vitest";
import type { ResourceInstance, TerraformExportCapability } from "@infrawrench/plugin-base";
import {
  computeCryptoInventory,
  cryptoAssetKey,
  cryptoEndpointProbeAssets,
  cryptoEndpointStatus,
  cryptoEndpointTargets,
  cryptoHeldKeyAsset,
  cryptoTerraformAttributes,
  normalizeCryptoEndpointHost,
  parseCryptoEndpointValue,
  type CryptoInventoryPlugin,
  type CryptoInventoryResource,
} from "..";
import { keyText } from "./corpus-files";

const POLICIES = {
  "Policy-Classic": ["X25519", "secp256r1"],
  "Policy-PQ": ["X25519MLKEM768", "X25519"],
  "Policy-CNSA2": ["MLKEM1024"],
} as const;

const plugin: CryptoInventoryPlugin = {
  id: "cloud",
  displayName: "Cloud",
  resourceTypes: [
    {
      id: "certificate",
      displayName: "Certificate",
      fields: [
        { key: "keyAlgorithm", label: "Key algorithm", crypto: { role: "certificate-key" } },
        { key: "name", label: "Name" },
      ],
      outputs: [],
    },
    {
      id: "balancer",
      displayName: "Load balancer",
      fields: [
        {
          key: "sslPolicies",
          label: "TLS policies",
          crypto: { role: "tls-policy", values: POLICIES },
        },
      ],
      outputs: [
        { key: "dnsName", label: "DNS name", crypto: { role: "endpoint" } },
        { key: "aliases", label: "Aliases", crypto: { role: "endpoint" } },
        {
          key: "secretHost",
          label: "Secret host",
          sensitive: true,
          crypto: { role: "endpoint" },
        },
      ],
    },
    {
      id: "server",
      displayName: "Server",
      fields: [
        { key: "sshKey", label: "SSH key", crypto: { role: "ssh-key" } },
        { key: "hostKey", label: "Host key", crypto: { role: "ssh-host-key" } },
        { key: "pem", label: "Certificate", crypto: { role: "certificate-key" } },
        {
          key: "ip",
          label: "Address",
          crypto: { role: "endpoint", port: 22, protocol: "ssh" },
        },
      ],
      outputs: [],
    },
  ],
};

const resource = (
  id: string,
  resourceTypeId: string,
  fields: Record<string, unknown>,
  outputs: Record<string, unknown> = {},
): CryptoInventoryResource => ({
  id,
  pluginId: "cloud",
  resourceTypeId,
  accountId: "acct-1",
  displayName: id,
  fields,
  outputs,
});

const inventory = (resources: CryptoInventoryResource[]) =>
  computeCryptoInventory({ plugins: [plugin], resources });

describe("computeCryptoInventory", () => {
  it("reads an algorithm name under the usage its role gives", () => {
    const [asset, ...rest] = inventory([
      resource("cert-1", "certificate", { keyAlgorithm: "RSA-2048", name: "RSA-4096" }),
    ]);
    expect(rest).toEqual([]);
    expect(asset).toMatchObject({
      source: "infrastructure",
      algorithm: "RSA",
      keySize: 2048,
      usage: "certificate",
      status: "vulnerable",
      priority: 2,
      confidence: "confirmed",
      ruleId: "infrastructure.certificate-key",
      location: {
        kind: "resource",
        pluginId: "cloud",
        accountId: "acct-1",
        resourceTypeId: "certificate",
        resourceId: "cert-1",
        field: "keyAlgorithm",
        displayName: "cert-1",
      },
    });
    expect(asset!.detail).toMatchObject({
      pluginName: "Cloud",
      resourceTypeName: "Certificate",
      fieldLabel: "Key algorithm",
      value: "RSA-2048",
    });
  });

  it("classifies a post-quantum key as pq and a dotted OID through the core's table", () => {
    const assets = inventory([
      resource("pq", "certificate", { keyAlgorithm: "ML-DSA-65" }),
      resource("oid", "certificate", { keyAlgorithm: "1.2.840.113549.1.1.1" }),
      resource("odd", "certificate", { keyAlgorithm: "1.2.3.4.5.6" }),
    ]);
    const by = Object.fromEntries(
      assets.map((a) => [a.location.kind === "resource" ? a.location.resourceId : "", a]),
    );
    expect(by["pq"]).toMatchObject({ status: "pq", priority: 4 });
    expect(by["oid"]).toMatchObject({ algorithm: "RSA", status: "vulnerable" });
    expect(by["odd"]).toMatchObject({ algorithm: "unknown", status: "unknown" });
  });

  it("looks a policy up in the plugin's table, one asset per listed policy", () => {
    const assets = inventory([
      resource("lb", "balancer", { sslPolicies: "Policy-Classic, Policy-PQ,Policy-CNSA2" }),
    ]);
    expect(assets.map((a) => [a.detail.value, a.status, a.priority, a.usage])).toEqual([
      ["Policy-Classic", "vulnerable", 1, "key-exchange"],
      ["Policy-PQ", "hybrid", 4, "key-exchange"],
      ["Policy-CNSA2", "pq", 4, "key-exchange"],
    ]);
    expect(assets[0]!.detail.list).toBe("X25519,secp256r1");
    expect(new Set(assets.map(cryptoAssetKey)).size).toBe(3);
  });

  it("never drops a value: unmapped, missing, empty and unreadable are unknown", () => {
    const assets = inventory([
      resource("unmapped", "balancer", { sslPolicies: "Policy-From-Next-Year" }),
      resource("missing", "balancer", {}),
      resource("empty", "certificate", { keyAlgorithm: "  " }),
      resource("object", "balancer", { sslPolicies: { nested: true } }),
      resource("no-bag", "balancer", null as unknown as Record<string, unknown>),
    ]);
    expect(assets).toHaveLength(5);
    for (const asset of assets) {
      expect(asset).toMatchObject({ status: "unknown", algorithm: "unknown" });
      expect([1, 2]).toContain(asset.priority);
      expect(asset.confidence).toBe("possible");
      expect(typeof asset.detail.note).toBe("string");
    }
    const unmapped = assets.find(
      (a) => a.location.kind === "resource" && a.location.resourceId === "unmapped",
    );
    expect(unmapped!.detail.value).toBe("Policy-From-Next-Year");
  });

  it("makes nothing of a policy that is present and empty: the protocol is off", () => {
    expect(inventory([resource("lb", "balancer", { sslPolicies: "" })])).toEqual([]);
    expect(inventory([resource("lb", "balancer", { sslPolicies: [] })])).toEqual([]);
  });

  it("gives one asset per entry of a comma-separated key type list", () => {
    const assets = inventory([
      resource("srv", "server", {
        sshKey: "x",
        hostKey: "ssh-rsa, ecdsa-sha2-nistp256,ssh-ed25519",
      }),
    ]).filter((a) => a.location.kind === "resource" && a.location.field === "hostKey");
    expect(assets.map((a) => a.usage)).toEqual(["ssh-host-key", "ssh-host-key", "ssh-host-key"]);
    expect(new Set(assets.map((a) => a.algorithm)).size).toBe(3);
  });

  it("matches a table key whatever its case", () => {
    const [asset] = inventory([resource("lb", "balancer", { sslPolicies: "policy-pq" })]);
    expect(asset).toMatchObject({ status: "hybrid" });
  });

  it("reads an SSH key type word and a whole public key line", () => {
    const assets = inventory([
      resource("word", "server", { sshKey: "ssh-ed25519" }),
      resource("line", "server", { sshKey: keyText("ssh-rsa3072.pub") }),
      resource("host", "server", { hostKey: keyText("ssh-ecdsa-p256.pub") }),
    ]);
    // Each server also has flagged fields with no value, which are unknown assets.
    const by = Object.fromEntries(
      assets
        .filter((a) => a.status !== "unknown")
        .map((a) => [a.location.kind === "resource" ? a.location.resourceId : "", a]),
    );
    expect(by["word"]).toMatchObject({ usage: "ssh-user-key", status: "vulnerable", priority: 3 });
    expect(by["line"]).toMatchObject({ algorithm: "RSA", keySize: 3072, usage: "ssh-user-key" });
    expect(by["line"]!.detail.fingerprint).toMatch(/^SHA256:/);
    expect(by["host"]).toMatchObject({ usage: "ssh-host-key", priority: 2, curve: "P-256" });
    // The key itself is parsed and forgotten.
    expect(JSON.stringify(assets)).not.toContain("AAAA");
  });

  it("parses a PEM certificate and keeps no part of it", () => {
    const pem = keyText("rsa2048-ca.crt");
    const asset = inventory([resource("srv", "server", { pem })]).find(
      (a) => a.location.kind === "resource" && a.location.field === "pem",
    );
    expect(asset).toMatchObject({
      algorithm: "RSA",
      keySize: 2048,
      usage: "certificate",
      status: "vulnerable",
      ruleId: "infrastructure.certificate-key",
    });
    expect(asset!.detail.ca).toBe(true);
    expect(JSON.stringify(asset)).not.toContain("MII");
  });

  it("gives an unreadable PEM an unknown asset", () => {
    const asset = inventory([
      resource("srv", "server", { pem: "-----BEGIN CERTIFICATE-----\nnope\n" }),
    ]).find((a) => a.location.kind === "resource" && a.location.field === "pem");
    expect(asset).toMatchObject({ status: "unknown" });
  });

  it("makes no asset of an endpoint value or a sensitive output", () => {
    const assets = inventory([
      resource("lb", "balancer", { sslPolicies: "Policy-PQ" }, { dnsName: "lb.example.com" }),
    ]);
    expect(assets).toHaveLength(1);
  });

  it("skips resources of accounts that are not listed, and names the ones that are", () => {
    const resources = [
      resource("cert-1", "certificate", { keyAlgorithm: "RSA-2048" }),
      { ...resource("cert-2", "certificate", { keyAlgorithm: "RSA-2048" }), accountId: "gone" },
    ];
    const assets = computeCryptoInventory({
      plugins: [plugin],
      resources,
      accounts: [{ id: "acct-1", displayName: "Production" }],
    });
    expect(assets).toHaveLength(1);
    expect(assets[0]!.detail.accountName).toBe("Production");
  });

  it("sorts most urgent first and is the same for the same rows", () => {
    const resources = [
      resource("cert", "certificate", { keyAlgorithm: "ML-DSA-65" }),
      resource("lb", "balancer", { sslPolicies: "Policy-Classic" }),
      resource("srv", "server", { sshKey: "ssh-rsa" }),
    ];
    const first = inventory(resources);
    const priorities = first.map((a) => a.priority);
    expect(priorities).toEqual([...priorities].sort());
    expect(priorities[0]).toBe(1);
    expect(priorities[priorities.length - 1]).toBe(4);
    expect(inventory([...resources].reverse())).toEqual(first);
  });

  it("counts identical readings of one field once", () => {
    const assets = inventory([
      resource("lb", "balancer", { sslPolicies: "Policy-Classic,Policy-Classic" }),
    ]);
    // Same resource, field and algorithm: one asset, with the repeat counted.
    expect(assets).toHaveLength(1);
    expect(assets[0]!.detail.occurrences).toBe(2);
  });
});

describe("held keys", () => {
  it("classifies a key by its stored type word", () => {
    const asset = cryptoHeldKeyAsset({
      store: "ssh-keys",
      id: "k1",
      label: "deploy",
      usage: "ssh-user-key",
      keyType: "ssh-ed25519",
      fingerprint: "SHA256:abc",
    });
    expect(asset).toMatchObject({
      source: "held-key",
      status: "vulnerable",
      priority: 3,
      ruleId: "held-key.ssh-keys",
      location: { kind: "held-key", store: "ssh-keys", id: "k1", label: "deploy" },
    });
    expect(asset.detail.fingerprint).toBe("SHA256:abc");
  });

  it("is unknown, with the reason, when no type is stored", () => {
    const asset = cryptoHeldKeyAsset({
      store: "trusted-ssh-hosts",
      id: "h1",
      usage: "ssh-host-key",
      fingerprint: "SHA256:def",
      note: "Only the fingerprint is stored.",
    });
    expect(asset).toMatchObject({ status: "unknown", priority: 2, algorithm: "unknown" });
    expect(asset.detail.note).toBe("Only the fingerprint is stored.");
  });

  it("reads a public key line for its size", () => {
    const asset = cryptoHeldKeyAsset({
      store: "ssh-keys",
      id: "k2",
      usage: "ssh-user-key",
      keyType: "ssh-rsa",
      publicKey: keyText("ssh-rsa3072.pub"),
    });
    expect(asset).toMatchObject({ algorithm: "RSA", keySize: 3072 });
  });

  it("joins the inventory with the resource assets", () => {
    const assets = computeCryptoInventory({
      plugins: [plugin],
      resources: [resource("cert-1", "certificate", { keyAlgorithm: "RSA-2048" })],
      heldKeys: [{ store: "ssh-keys", id: "k1", usage: "ssh-user-key", keyType: "ssh-ed25519" }],
    });
    expect(assets.map((a) => a.source).sort()).toEqual(["held-key", "infrastructure"]);
  });
});

describe("parseCryptoEndpointValue", () => {
  it("reads a hostname, host:port and a URL", () => {
    expect(parseCryptoEndpointValue("API.Example.com.")).toEqual({
      host: "api.example.com",
      port: 443,
      protocol: "tls",
    });
    expect(parseCryptoEndpointValue("example.com:8443", { port: 6380 })).toEqual({
      host: "example.com",
      port: 8443,
      protocol: "tls",
    });
    expect(parseCryptoEndpointValue("redis.example.com", { port: 6380 })?.port).toBe(6380);
    expect(parseCryptoEndpointValue("https://user:pw@example.com:9443/a?b=c#d")).toEqual({
      host: "example.com",
      port: 9443,
      protocol: "tls",
    });
    expect(parseCryptoEndpointValue("wss://example.com/socket")?.port).toBe(443);
    expect(parseCryptoEndpointValue("ssh://git.example.com")).toEqual({
      host: "git.example.com",
      port: 22,
      protocol: "ssh",
    });
    expect(parseCryptoEndpointValue("203.0.113.9", { port: 22, protocol: "ssh" })).toEqual({
      host: "203.0.113.9",
      port: 22,
      protocol: "ssh",
    });
    expect(parseCryptoEndpointValue("[2001:db8::1]:8443")).toEqual({
      host: "2001:db8::1",
      port: 8443,
      protocol: "tls",
    });
  });

  it("refuses what cannot be probed", () => {
    for (const word of [
      "",
      "*",
      "*.example.com",
      "http://example.com",
      "ws://example.com",
      "not a host",
      "example.com:port",
      "example.com:0",
      "example.com:70000",
      "-bad.example.com",
      "999.1.1.1",
    ]) {
      expect(parseCryptoEndpointValue(word), word).toBeNull();
    }
  });

  it("normalises a host and refuses a path or a wildcard", () => {
    expect(normalizeCryptoEndpointHost(" Example.COM. ")).toBe("example.com");
    expect(normalizeCryptoEndpointHost("example.com/path")).toBeNull();
    expect(normalizeCryptoEndpointHost("*.example.com")).toBeNull();
  });
});

describe("cryptoEndpointTargets", () => {
  it("dedupes by host, port and protocol and keeps every resource that names one", () => {
    const targets = cryptoEndpointTargets({
      plugins: [plugin],
      resources: [
        resource(
          "lb-1",
          "balancer",
          {},
          {
            dnsName: "lb.example.com",
            aliases: "www.example.com, *.example.com, http://plain.example.com, *",
            secretHost: "secret.example.com",
          },
        ),
        resource("lb-2", "balancer", {}, { dnsName: "https://LB.example.com/", aliases: [] }),
        resource("srv", "server", { ip: "203.0.113.9" }),
        resource("srv-2", "server", { ip: "" }),
      ],
    });
    expect(targets.map((t) => `${t.host}:${t.port}/${t.protocol}`)).toEqual([
      "203.0.113.9:22/ssh",
      "lb.example.com:443/tls",
      "www.example.com:443/tls",
    ]);
    const lb = targets.find((t) => t.host === "lb.example.com")!;
    expect(lb.resources.map((r) => r.resourceId)).toEqual(["lb-1", "lb-2"]);
    expect(lb.resources[0]).toMatchObject({ pluginId: "cloud", field: "dnsName" });
  });

  it("skips resources of accounts that are not listed", () => {
    const targets = cryptoEndpointTargets({
      plugins: [plugin],
      resources: [resource("lb-1", "balancer", {}, { dnsName: "lb.example.com" })],
      accounts: [],
    });
    expect(targets).toEqual([]);
  });
});

describe("cryptoTerraformAttributes", () => {
  const terraformExport: TerraformExportCapability = {
    supportedResourceTypeIds: ["certificate"],
    mapResource: (instance: ResourceInstance) => ({
      resource: {
        type: "cloud_certificate",
        name: "x",
        attributes: {
          key_algorithm: { kind: "string", value: String(instance.fields["keyAlgorithm"]) },
          name: { kind: "string", value: String(instance.fields["name"]) },
          upper: {
            kind: "string",
            value: String(instance.fields["keyAlgorithm"]).toUpperCase(),
          },
        },
      },
      importId: "x",
    }),
  } as unknown as TerraformExportCapability;

  it("maps a Terraform attribute to the flag of the field it round-trips to", () => {
    const attributes = cryptoTerraformAttributes([{ ...plugin, terraformExport }]);
    expect([...attributes.keys()]).toEqual(["cloud_certificate"]);
    const certificate = attributes.get("cloud_certificate")!;
    expect([...certificate.keys()]).toEqual(["key_algorithm"]);
    expect(certificate.get("key_algorithm")).toEqual({ role: "certificate-key" });
  });

  it("is empty for a plugin with no Terraform export", () => {
    expect(cryptoTerraformAttributes([plugin]).size).toBe(0);
  });
});

describe("cryptoEndpointProbeAssets", () => {
  const tls = { host: "Example.com", port: 443, protocol: "tls" as const };
  const ssh = { host: "example.com", port: 22, protocol: "ssh" as const };

  it("gives a failed probe no assets and reads it as unreachable", () => {
    for (const errorClass of ["blocked-address", "refused", "timeout", "dns"]) {
      const observation = { hybridSupported: null, pqOnlySupported: null, errorClass };
      expect(cryptoEndpointProbeAssets(tls, observation)).toEqual([]);
      expect(cryptoEndpointStatus(tls, observation)).toBe("unreachable");
    }
    expect(cryptoEndpointStatus(tls, null)).toBe("not-probed");
  });

  it("reads a hybrid handshake and its certificate as two assets", () => {
    const assets = cryptoEndpointProbeAssets(tls, {
      checkedAt: "2026-12-03T10:00:00.000Z",
      tlsVersion: "TLSv1.3",
      negotiatedGroup: "X25519MLKEM768",
      hybridSupported: "yes",
      pqOnlySupported: false,
      certificate: { algorithm: "RSA", keySize: 2048 },
    });
    expect(assets.map((a) => [a.ruleId, a.usage, a.status, a.priority])).toEqual([
      ["endpoint.tls-key-exchange", "key-exchange", "hybrid", 4],
      ["endpoint.tls-certificate", "certificate", "vulnerable", 2],
    ]);
    expect(assets[0]).toMatchObject({
      source: "endpoint",
      confidence: "confirmed",
      location: { kind: "endpoint", host: "example.com", port: 443, protocol: "tls" },
    });
    expect(assets[0]!.detail).toMatchObject({
      tlsVersion: "TLSv1.3",
      checkedAt: "2026-12-03T10:00:00.000Z",
    });
    expect(assets[1]).toMatchObject({ algorithm: "RSA", keySize: 2048 });
  });

  it("takes hybrid support on the probe's word when the runtime could not name the group", () => {
    const [asset] = cryptoEndpointProbeAssets(tls, {
      tlsVersion: "TLSv1.3",
      hybridSupported: "yes",
    });
    expect(asset).toMatchObject({ status: "hybrid", algorithm: "X25519MLKEM768" });
  });

  it("is vulnerable when the server refuses a hybrid group", () => {
    const [named] = cryptoEndpointProbeAssets(tls, {
      tlsVersion: "TLSv1.3",
      negotiatedGroup: "X25519",
      hybridSupported: "no",
    });
    expect(named).toMatchObject({ status: "vulnerable", priority: 1, algorithm: "X25519" });
    const [unnamed] = cryptoEndpointProbeAssets(tls, {
      tlsVersion: "TLSv1.2",
      hybridSupported: "no",
    });
    expect(unnamed).toMatchObject({ status: "vulnerable", priority: 1, confidence: "likely" });
    expect(cryptoEndpointStatus(tls, { tlsVersion: "TLSv1.2", hybridSupported: "no" })).toBe(
      "vulnerable",
    );
  });

  it("is unknown, never vulnerable, when hybrid support is unconfirmed", () => {
    const observation = {
      tlsVersion: "TLSv1.3",
      negotiatedGroup: "X25519",
      hybridSupported: "unconfirmed" as const,
    };
    const [asset] = cryptoEndpointProbeAssets(tls, observation);
    expect(asset).toMatchObject({ status: "unknown", priority: 1 });
    expect(asset!.detail.negotiatedGroup).toBe("X25519");
    expect(cryptoEndpointStatus(tls, observation)).toBe("unknown");
  });

  it("reads SSH lists as offered anywhere", () => {
    const assets = cryptoEndpointProbeAssets(ssh, {
      hybridSupported: null,
      pqOnlySupported: null,
      ssh: {
        banner: "SSH-2.0-OpenSSH_10.0",
        kexAlgorithms: ["curve25519-sha256", "mlkem768x25519-sha256", "ext-info-s"],
        hostKeyAlgorithms: ["rsa-sha2-512", "ssh-ed25519"],
      },
    });
    expect(assets.map((a) => [a.ruleId, a.status])).toEqual([
      ["endpoint.ssh-key-exchange", "hybrid"],
      ["endpoint.ssh-host-key", "vulnerable"],
    ]);
    expect(assets[0]!.detail.sshBanner).toBe("SSH-2.0-OpenSSH_10.0");
    expect(
      cryptoEndpointStatus(ssh, {
        ssh: { kexAlgorithms: ["curve25519-sha256"], hostKeyAlgorithms: [] },
      }),
    ).toBe("vulnerable");
  });
});
