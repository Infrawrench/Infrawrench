import { describe, expect, it } from "vitest";

import { certificateRequestedKeyAlgorithm as key } from "../cert-manager.js";
import { createResource } from "../create-resource.js";
import { getCreateConfig } from "../create-config.js";
import { renderCertificateDetail } from "../detail-renderers.js";
import { buildResourcePath, isApiNotServed, k8sApiForKind, type K8sFetch } from "../shared.js";

describe("certificateRequestedKeyAlgorithm", () => {
  it("applies cert-manager's defaults", () => {
    expect(key(undefined)).toBe("RSA-2048");
    expect(key({})).toBe("RSA-2048");
    expect(key({ size: 4096 })).toBe("RSA-4096");
    expect(key({ algorithm: "RSA" })).toBe("RSA-2048");
    expect(key({ algorithm: "ECDSA" })).toBe("ECDSA-P256");
    expect(key({ algorithm: "MLDSA" })).toBe("ML-DSA-44");
  });

  it("reads size as bits, a curve or a parameter set", () => {
    expect(key({ algorithm: "RSA", size: 8192 })).toBe("RSA-8192");
    expect(key({ algorithm: "ECDSA", size: 384 })).toBe("ECDSA-P384");
    expect(key({ algorithm: "ECDSA", size: 521 })).toBe("ECDSA-P521");
    expect(key({ algorithm: "Ed25519", size: 256 })).toBe("Ed25519");
    expect(key({ algorithm: "MLDSA", size: 65 })).toBe("ML-DSA-65");
    expect(key({ algorithm: "MLDSA", size: 87 })).toBe("ML-DSA-87");
  });

  it("keeps what it does not know as written", () => {
    expect(key({ algorithm: "SLHDSA" })).toBe("SLHDSA");
    expect(key({ algorithm: "Falcon", size: 512 })).toBe("Falcon-512");
    expect(key({ algorithm: "ECDSA", size: 224 })).toBe("ECDSA-224");
    expect(key({ algorithm: "MLDSA", size: 2 })).toBe("MLDSA-2");
  });
});

describe("cert-manager paths", () => {
  it("builds the Certificate path and knows the kinds for YAML import", () => {
    expect(buildResourcePath("acct:k8s-certificate:ns:web")).toBe(
      "/apis/cert-manager.io/v1/namespaces/ns/certificates/web",
    );
    expect(k8sApiForKind("Certificate")).toEqual({ plural: "certificates", namespaced: true });
    expect(k8sApiForKind("ClusterIssuer")).toEqual({ plural: "clusterissuers", namespaced: false });
  });

  it("tells a missing API from a refused one", () => {
    expect(isApiNotServed(new Error("K8s API error 404 at https://c/apis/x: not found"))).toBe(
      true,
    );
    expect(isApiNotServed(new Error('{"reason":"NotFound"}'))).toBe(true);
    expect(isApiNotServed(new Error("K8s API error 403 at https://c/apis/x: forbidden"))).toBe(
      false,
    );
  });
});

describe("creating a Certificate", () => {
  const issuers: K8sFetch = (async (path: string) => {
    if (path === "/api/v1/namespaces") return { items: [{ metadata: { name: "prod" } }] };
    if (path === "/apis/cert-manager.io/v1/clusterissuers") {
      return { items: [{ metadata: { name: "letsencrypt" } }] };
    }
    if (path === "/apis/cert-manager.io/v1/issuers") {
      return { items: [{ metadata: { name: "ca", namespace: "prod" } }] };
    }
    if (path === "/apis/cert-manager.io/v1/namespaces/prod/issuers") {
      return { items: [{ metadata: { name: "ca", namespace: "prod" } }] };
    }
    throw new Error(`K8s API error 404 at ${path}`);
  }) as K8sFetch;

  it("offers the cluster's issuers as a picker", async () => {
    const cfg = await getCreateConfig("k8s-certificate", undefined, issuers);
    expect(cfg.fields.map((f) => f.key)).toEqual([
      "name",
      "namespace",
      "issuer",
      "dnsNames",
      "secretName",
      "keyAlgorithm",
    ]);
    const issuer = cfg.fields.find((f) => f.key === "issuer") as { options?: { id: string }[] };
    expect(issuer.options?.map((o) => o.id)).toEqual([
      "ClusterIssuer:letsencrypt",
      "Issuer:prod:ca",
    ]);
  });

  it("scopes Issuers to the namespace the form was opened under", async () => {
    const cfg = await getCreateConfig("k8s-certificate", "a:k8s-namespace:prod", issuers);
    expect(cfg.fields.map((f) => f.key)).not.toContain("namespace");
    const issuer = cfg.fields.find((f) => f.key === "issuer") as { options?: { id: string }[] };
    expect(issuer.options?.map((o) => o.id)).toContain("Issuer:prod:ca");
  });

  it("still renders the form without cert-manager", async () => {
    const none: K8sFetch = (async (path: string) => {
      throw new Error(`K8s API error 404 at ${path}`);
    }) as K8sFetch;
    const cfg = await getCreateConfig("k8s-certificate", undefined, none);
    const issuer = cfg.fields.find((f) => f.key === "issuer") as { options?: unknown[] };
    expect(issuer.options).toEqual([]);
  });

  it("posts the manifest with the chosen issuer and key", async () => {
    const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
    const fetch: K8sFetch = (async (path: string, options?: RequestInit) => {
      calls.push({ path, body: JSON.parse(String(options?.body)) as Record<string, unknown> });
      return {};
    }) as K8sFetch;
    const created = await createResource(
      "k8s-certificate",
      "a",
      {
        name: "web",
        namespace: "prod",
        issuer: "ClusterIssuer:letsencrypt",
        dnsNames: "a.example.com, b.example.com",
        keyAlgorithm: "ECDSA-P384",
      },
      undefined,
      fetch,
    );
    expect(calls[0]!.path).toBe("/apis/cert-manager.io/v1/namespaces/prod/certificates");
    expect(calls[0]!.body["spec"]).toEqual({
      secretName: "web-tls",
      dnsNames: ["a.example.com", "b.example.com"],
      issuerRef: { name: "letsencrypt", kind: "ClusterIssuer", group: "cert-manager.io" },
      privateKey: { algorithm: "ECDSA", size: 384 },
    });
    expect(created.id).toBe("a:k8s-certificate:prod:web");
    expect(created.fields).toMatchObject({ keyAlgorithm: "ECDSA-P384", secret: "prod/web-tls" });
  });

  it("refuses an Issuer from another namespace before calling the cluster", async () => {
    const fetch: K8sFetch = (async () => {
      throw new Error("should not be called");
    }) as K8sFetch;
    await expect(
      createResource(
        "k8s-certificate",
        "a",
        { name: "web", namespace: "staging", issuer: "Issuer:prod:ca", dnsNames: "a.example.com" },
        undefined,
        fetch,
      ),
    ).rejects.toThrow(/namespace prod/);
  });
});

describe("renderCertificateDetail", () => {
  it("shows readiness and offers the manifest editor", () => {
    const view = renderCertificateDetail({
      id: "a:k8s-certificate:prod:web",
      pluginId: "kubernetes",
      resourceTypeId: "k8s-certificate",
      accountId: "a",
      displayName: "web",
      fields: { namespace: "prod", ready: "False", keyAlgorithm: "RSA-2048" },
      resolvedOutputs: {},
      secretStates: [],
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    });
    expect(view.subtitle).toBe("Certificate in prod");
    expect(view.status).toEqual({ kind: "status-dot", status: "error" });
    expect(view.manifestEditor?.resourceKind).toBe("Certificate");
  });
});
