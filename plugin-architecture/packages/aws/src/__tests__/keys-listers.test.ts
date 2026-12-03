import { describe, it, expect, vi } from "vitest";
import type { ListerContext } from "../resource-listers.js";
import {
  listAPIGatewayDomains,
  listEC2KeyPairs,
  listIAMServerCertificates,
  listKMSKeys,
  listTransferServers,
} from "../resource-listers-extended.js";
import { parseXml } from "../xml.js";
import {
  API_GATEWAY_SECURITY_POLICY_GROUPS,
  EC2_KEY_PAIR_TYPES,
  KMS_KEY_SPECS,
  TRANSFER_SECURITY_POLICY_KEXS,
  TRANSFER_SECURITY_POLICY_TLS,
} from "../crypto-values.js";
import { buildApiGatewayDomainPatch, buildKmsKeyUpdate } from "../update-handlers.js";

interface MockResponses {
  ec2?: (action: string) => unknown;
  json?: (service: string, target: string, body: Record<string, unknown>) => unknown;
  jsonGet?: (service: string, path: string) => unknown;
  ec2Query?: (service: string, action: string, params: Record<string, string>) => unknown;
}

function makeCtx(r: MockResponses): ListerContext {
  return {
    ec2: vi.fn(async (action) => r.ec2?.(action) ?? {}) as never,
    json: vi.fn(async (service, target, body) => r.json?.(service, target, body) ?? {}) as never,
    jsonGet: vi.fn(async (service, path) => r.jsonGet?.(service, path) ?? {}) as never,
    restJson: vi.fn(async () => ({})) as never,
    ec2Query: vi.fn(
      async (service, action, _version, params) =>
        r.ec2Query?.(service, action, params ?? {}) ?? {},
    ) as never,
    xmlGet: vi.fn(async () => ({})) as never,
    id: (a, t, e) => `${a}:${t}:${e}`,
    now: () => "2020-01-01T00:00:00Z",
    region: "eu-west-1",
    creds: { accessKeyId: "AKIA", secretAccessKey: "s", region: "eu-west-1" },
  };
}

// A public test certificate with a P-256 key. No private key exists in this file.
const P256_CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBajCCARCgAwIBAgIUcVwYjjbPbRs2F/3UgpDmYGMjskUwCgYIKoZIzj0EAwIw
GzEZMBcGA1UEAwwQbGVhZi5jb3JwdXMudGVzdDAeFw0yNjEyMDMxNDM0NTRaFw0y
OTAzMDcxNDM0NTRaMBsxGTAXBgNVBAMMEGxlYWYuY29ycHVzLnRlc3QwWTATBgcq
hkjOPQIBBggqhkjOPQMBBwNCAATAFaMQlA2EcKfcfOnzdoySHv4VMRq4nPseD5iX
skRnoB6yu4e83vZg8gHNEL/mFB7PKjLDOOg+CYlb6u78gJ+YozIwMDAdBgNVHQ4E
FgQUWtV0PdFSCfaWhYlyph7Mb2hEwcUwDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjO
PQQDAgNIADBFAiBip6frVwVRsXHIvetose4EdCkvvD1wjl5bOd7LfysREAIhAKru
o3cyoVyF4b8COQ7gp/Jr1FWsdN0aMaHbTgFnbdnu
-----END CERTIFICATE-----`;

describe("listKMSKeys", () => {
  const metadata: Record<string, Record<string, unknown>> = {
    "key-rsa": {
      KeyId: "key-rsa",
      Arn: "arn:aws:kms:eu-west-1:1:key/key-rsa",
      KeySpec: "RSA_4096",
      KeyUsage: "SIGN_VERIFY",
      KeyState: "Enabled",
      KeyManager: "CUSTOMER",
      Origin: "AWS_KMS",
      CreationDate: 1700000000,
    },
    "key-sym": {
      KeyId: "key-sym",
      KeySpec: "SYMMETRIC_DEFAULT",
      KeyUsage: "ENCRYPT_DECRYPT",
      KeyState: "Enabled",
      KeyManager: "CUSTOMER",
      MultiRegion: true,
    },
    "key-pq": {
      KeyId: "key-pq",
      KeySpec: "ML_DSA_65",
      KeyState: "Enabled",
      KeyManager: "CUSTOMER",
    },
    "key-aws-no-alias": { KeyId: "key-aws-no-alias", KeyManager: "AWS" },
  };

  it("describes customer keys, skips AWS managed ones and asks rotation of symmetric keys only", async () => {
    const targets: string[] = [];
    const ctx = makeCtx({
      json: (service, target, body) => {
        expect(service).toBe("kms");
        targets.push(`${target} ${String(body["KeyId"] ?? "")}`.trim());
        if (target === "TrentService.ListKeys") {
          if (!body["Marker"]) {
            return {
              Keys: [{ KeyId: "key-rsa" }, { KeyId: "key-aws" }],
              Truncated: true,
              NextMarker: "m",
            };
          }
          return {
            Keys: [{ KeyId: "key-sym" }, { KeyId: "key-pq" }, { KeyId: "key-aws-no-alias" }],
            Truncated: false,
          };
        }
        if (target === "TrentService.ListAliases") {
          return {
            Aliases: [
              { AliasName: "alias/aws/ebs", TargetKeyId: "key-aws" },
              { AliasName: "alias/aws/unused" },
              { AliasName: "alias/signing", TargetKeyId: "key-rsa" },
            ],
          };
        }
        if (target === "TrentService.DescribeKey") {
          return { KeyMetadata: metadata[String(body["KeyId"])] };
        }
        if (target === "TrentService.GetKeyRotationStatus") {
          return {
            KeyRotationEnabled: true,
            RotationPeriodInDays: 365,
            NextRotationDate: 1800000000,
          };
        }
        return {};
      },
    });
    const out = await listKMSKeys(ctx, "acct");
    expect(out.map((r) => r.externalId)).toEqual(["key-rsa", "key-sym", "key-pq"]);
    expect(out[0]!.displayName).toBe("signing");
    expect(out[0]!.fields).toMatchObject({
      keySpec: "RSA_4096",
      keyUsage: "SIGN_VERIFY",
      keyState: "Enabled",
      creationDate: "2023-11-14T22:13:20.000Z",
      region: "eu-west-1",
    });
    expect(out[0]!.fields["rotationEnabled"]).toBeUndefined();
    expect(out[0]!.resolvedOutputs["keyArn"]).toBe("arn:aws:kms:eu-west-1:1:key/key-rsa");
    expect(out[1]!.fields).toMatchObject({
      rotationEnabled: true,
      rotationPeriodInDays: 365,
      multiRegion: true,
    });
    expect(out[2]!.fields["keySpec"]).toBe("ML_DSA_65");
    // The aliased AWS managed key is never described.
    expect(targets).not.toContain("TrentService.DescribeKey key-aws");
    expect(targets.filter((t) => t.startsWith("TrentService.GetKeyRotationStatus"))).toEqual([
      "TrentService.GetKeyRotationStatus key-sym",
    ]);
  });

  it("lists by id without aliases, leaves out a key it may not describe, and fails on a throttle", async () => {
    const ctx = makeCtx({
      json: (_s, target, body) => {
        if (target === "TrentService.ListKeys") return { Keys: [{ KeyId: "a" }, { KeyId: "b" }] };
        if (target === "TrentService.ListAliases") throw new Error("AccessDeniedException: no");
        if (target === "TrentService.DescribeKey") {
          if (body["KeyId"] === "a") throw new Error("AccessDeniedException: key policy");
          return { KeyMetadata: { KeyId: "b", KeySpec: "ECC_NIST_P256", KeyManager: "CUSTOMER" } };
        }
        return {};
      },
    });
    const out = await listKMSKeys(ctx, "acct");
    expect(out.map((r) => r.displayName)).toEqual(["b"]);

    const throttled = makeCtx({
      json: (_s, target) => {
        if (target === "TrentService.ListKeys") return { Keys: [{ KeyId: "a" }] };
        if (target === "TrentService.DescribeKey")
          throw new Error("ThrottlingException: slow down");
        return {};
      },
    });
    await expect(listKMSKeys(throttled, "acct")).rejects.toThrow(/Throttling/);
  });

  it("reads a key in a custom key store as having no rotation", async () => {
    const ctx = makeCtx({
      json: (_s, target) => {
        if (target === "TrentService.ListKeys") return { Keys: [{ KeyId: "a" }] };
        if (target === "TrentService.DescribeKey") {
          return { KeyMetadata: { KeyId: "a", KeySpec: "SYMMETRIC_DEFAULT", KeyState: "Enabled" } };
        }
        if (target === "TrentService.GetKeyRotationStatus") {
          throw new Error("UnsupportedOperationException: custom key store");
        }
        return {};
      },
    });
    const out = await listKMSKeys(ctx, "acct");
    expect(out).toHaveLength(1);
    expect(out[0]!.fields["rotationEnabled"]).toBeUndefined();
  });
});

describe("listEC2KeyPairs", () => {
  it("reads the documented DescribeKeyPairs answer", async () => {
    const xml = `<DescribeKeyPairsResponse xmlns="http://ec2.amazonaws.com/doc/2016-11-15/">
  <requestId>r</requestId>
  <keySet>
    <item>
      <keyPairId>key-0123456789abcdef0</keyPairId>
      <keyFingerprint>1f:51:ae:28</keyFingerprint>
      <keyName>deploy</keyName>
      <keyType>rsa</keyType>
      <createTime>2022-04-28T11:39:16.000Z</createTime>
    </item>
    <item>
      <keyPairId>key-0fedcba9876543210</keyPairId>
      <keyName>laptop</keyName>
      <keyType>ed25519</keyType>
    </item>
  </keySet>
</DescribeKeyPairsResponse>`;
    const ctx = makeCtx({ ec2: () => parseXml(xml) });
    const out = await listEC2KeyPairs(ctx, "acct");
    expect(out.map((r) => [r.displayName, r.fields["keyType"], r.externalId])).toEqual([
      ["deploy", "rsa", "key-0123456789abcdef0"],
      ["laptop", "ed25519", "key-0fedcba9876543210"],
    ]);
    // Never the key itself.
    expect(JSON.stringify(out)).not.toMatch(/publicKey|PRIVATE/);
  });
});

describe("listIAMServerCertificates", () => {
  const listXml = `<ListServerCertificatesResponse xmlns="https://iam.amazonaws.com/doc/2010-05-08/">
  <ListServerCertificatesResult>
    <IsTruncated>false</IsTruncated>
    <ServerCertificateMetadataList>
      <member>
        <ServerCertificateName>ProdServerCert</ServerCertificateName>
        <Path>/company/servercerts/</Path>
        <Arn>arn:aws:iam::123456789012:server-certificate/company/servercerts/ProdServerCert</Arn>
        <UploadDate>2010-05-08T01:02:03.004Z</UploadDate>
        <ServerCertificateId>ASCACKCEVSQ6C2EXAMPLE1</ServerCertificateId>
        <Expiration>2012-05-08T01:02:03.004Z</Expiration>
      </member>
      <member>
        <ServerCertificateName>Locked</ServerCertificateName>
        <Arn>arn:aws:iam::123456789012:server-certificate/Locked</Arn>
        <ServerCertificateId>ASCACKCEVSQ6C2EXAMPLE2</ServerCertificateId>
      </member>
    </ServerCertificateMetadataList>
  </ListServerCertificatesResult>
</ListServerCertificatesResponse>`;
  const getXml = `<GetServerCertificateResponse xmlns="https://iam.amazonaws.com/doc/2010-05-08/">
<GetServerCertificateResult>
  <ServerCertificate>
    <ServerCertificateMetadata>
      <ServerCertificateName>ProdServerCert</ServerCertificateName>
    </ServerCertificateMetadata>
    <CertificateBody>
${P256_CERTIFICATE}
    </CertificateBody>
  </ServerCertificate>
</GetServerCertificateResult>
</GetServerCertificateResponse>`;

  it("stores the key algorithm of the certificate and not the certificate", async () => {
    const ctx = makeCtx({
      ec2Query: (service, action, params) => {
        expect(service).toBe("iam");
        if (action === "ListServerCertificates") return parseXml(listXml);
        if (params["ServerCertificateName"] === "Locked") {
          throw new Error("AccessDenied: not authorized to perform iam:GetServerCertificate");
        }
        return parseXml(getXml);
      },
    });
    const out = await listIAMServerCertificates(ctx, "acct");
    expect(out).toHaveLength(2);
    expect(out[0]!.fields).toMatchObject({
      name: "ProdServerCert",
      keyAlgorithm: "ECDSA-P256",
      expiration: "2012-05-08T01:02:03.004Z",
      path: "/company/servercerts/",
    });
    expect(out[0]!.resolvedOutputs["certificateArn"]).toContain("ProdServerCert");
    // A refused read keeps the row, with the algorithm unknown.
    expect(out[1]!.fields["keyAlgorithm"]).toBe("");
    expect(JSON.stringify(out)).not.toContain("BEGIN CERTIFICATE");
  });
});

describe("listTransferServers", () => {
  it("splits the policy by protocol and probes only a public SFTP server", async () => {
    const servers: Record<string, Record<string, unknown>> = {
      "s-public": {
        ServerId: "s-public",
        Arn: "arn:aws:transfer:eu-west-1:1:server/s-public",
        EndpointType: "PUBLIC",
        Protocols: ["SFTP"],
        SecurityPolicyName: "TransferSecurityPolicy-2025-03",
        HostKeyFingerprint: "SHA256:abc",
        State: "ONLINE",
      },
      "s-vpc": {
        ServerId: "s-vpc",
        EndpointType: "VPC",
        Protocols: ["FTPS", "SFTP"],
        SecurityPolicyName: "TransferSecurityPolicy-2018-11",
        Certificate: "arn:aws:acm:eu-west-1:1:certificate/c",
      },
      "s-ftps": {
        ServerId: "s-ftps",
        EndpointType: "VPC",
        Protocols: ["FTPS"],
        SecurityPolicyName: "TransferSecurityPolicy-2024-01",
      },
    };
    const hostKeyCalls: string[] = [];
    const ctx = makeCtx({
      json: (service, target, body) => {
        expect(service).toBe("transfer");
        if (target === "TransferService.ListServers") {
          return {
            Servers: Object.keys(servers).map((ServerId) => ({ ServerId, UserCount: 2 })),
          };
        }
        if (target === "TransferService.DescribeServer") {
          return { Server: servers[String(body["ServerId"])] };
        }
        if (target === "TransferService.ListHostKeys") {
          hostKeyCalls.push(String(body["ServerId"]));
          return {
            HostKeys: [{ Type: "ssh-rsa" }, { Type: "ssh-ed25519" }, { Type: "ssh-rsa" }],
          };
        }
        return {};
      },
    });
    const out = await listTransferServers(ctx, "acct");
    const [pub, vpc, ftps] = out;
    expect(pub!.fields).toMatchObject({
      securityPolicy: "TransferSecurityPolicy-2025-03",
      sshKexPolicy: "TransferSecurityPolicy-2025-03",
      ftpsTlsPolicy: "",
      hostKeyTypes: "ssh-rsa, ssh-ed25519",
      protocols: "SFTP",
      userCount: 2,
    });
    expect(pub!.resolvedOutputs["endpoint"]).toBe(
      "s-public.server.transfer.eu-west-1.amazonaws.com",
    );
    expect(vpc!.fields).toMatchObject({
      sshKexPolicy: "TransferSecurityPolicy-2018-11",
      ftpsTlsPolicy: "TransferSecurityPolicy-2018-11",
      certificateArn: "arn:aws:acm:eu-west-1:1:certificate/c",
    });
    expect(vpc!.resolvedOutputs["endpoint"]).toBeUndefined();
    expect(ftps!.fields).toMatchObject({
      sshKexPolicy: "",
      ftpsTlsPolicy: "TransferSecurityPolicy-2024-01",
      hostKeyTypes: "",
    });
    expect(hostKeyCalls).toEqual(["s-public", "s-vpc"]);
  });

  it("keeps a server it may not describe, with no policy", async () => {
    const ctx = makeCtx({
      json: (_s, target) => {
        if (target === "TransferService.ListServers") {
          return { Servers: [{ ServerId: "s-1", EndpointType: "PUBLIC", State: "ONLINE" }] };
        }
        throw new Error("AccessDeniedException: no");
      },
    });
    const out = await listTransferServers(ctx, "acct");
    expect(out).toHaveLength(1);
    expect(out[0]!.fields).toMatchObject({ state: "ONLINE", securityPolicy: "", sshKexPolicy: "" });
    expect(out[0]!.resolvedOutputs["endpoint"]).toBeUndefined();
  });
});

describe("listAPIGatewayDomains", () => {
  it("reads the plain JSON answer across pages", async () => {
    const paths: string[] = [];
    const ctx = makeCtx({
      jsonGet: (service, path) => {
        expect(service).toBe("apigateway");
        paths.push(path);
        if (!path.includes("position=")) {
          return {
            item: [
              {
                domainName: "api.example.com",
                domainNameArn: "arn:aws:apigateway:eu-west-1::/domainnames/api.example.com",
                domainNameStatus: "AVAILABLE",
                endpointConfiguration: { types: ["REGIONAL"] },
                regionalCertificateArn: "arn:aws:acm:eu-west-1:1:certificate/r",
                regionalDomainName: "d-abc.execute-api.eu-west-1.amazonaws.com",
                securityPolicy: "SecurityPolicy_TLS13_1_2_PQ_2025_09",
                endpointAccessMode: "BASIC",
              },
            ],
            position: "p2",
          };
        }
        return {
          item: [
            {
              domainName: "edge.example.com",
              endpointConfiguration: { types: ["EDGE"] },
              certificateArn: "arn:aws:acm:us-east-1:1:certificate/e",
              distributionDomainName: "d123.cloudfront.net",
              securityPolicy: "TLS_1_2",
            },
          ],
        };
      },
    });
    const out = await listAPIGatewayDomains(ctx, "acct");
    expect(paths).toEqual(["/domainnames?limit=500", "/domainnames?limit=500&position=p2"]);
    expect(out[0]!.fields).toMatchObject({
      endpointType: "REGIONAL",
      securityPolicy: "SecurityPolicy_TLS13_1_2_PQ_2025_09",
      certificateArn: "arn:aws:acm:eu-west-1:1:certificate/r",
      targetDomainName: "d-abc.execute-api.eu-west-1.amazonaws.com",
    });
    expect(out[0]!.resolvedOutputs["endpoint"]).toBe("api.example.com");
    expect(out[1]!.fields).toMatchObject({
      endpointType: "EDGE",
      securityPolicy: "TLS_1_2",
      targetDomainName: "d123.cloudfront.net",
    });
  });

  it("reads the HAL answer, where one item is an object and a private domain has an id", async () => {
    const ctx = makeCtx({
      jsonGet: (_s, path) => {
        if (path.includes("position=")) return { _embedded: {} };
        return {
          _links: { next: { href: "/domainnames?limit=500&position=next%2Fpage" } },
          _embedded: {
            item: {
              domainName: "private.example.com",
              domainNameId: "a1b2c3",
              endpointConfiguration: { types: "PRIVATE" },
              securityPolicy: "TLS_1_2",
            },
          },
        };
      },
    });
    const out = await listAPIGatewayDomains(ctx, "acct");
    expect(out).toHaveLength(1);
    expect(out[0]!.externalId).toBe("private.example.com+a1b2c3");
    expect(out[0]!.fields["endpointType"]).toBe("PRIVATE");
    // Nothing outside the VPC can reach a private domain.
    expect(out[0]!.resolvedOutputs["endpoint"]).toBeUndefined();
    expect(vi.mocked(ctx.jsonGet).mock.calls[1]![1]).toBe(
      "/domainnames?limit=500&position=next%2Fpage",
    );
  });
});

describe("crypto value tables", () => {
  it("names every KMS key spec, post-quantum ones included", () => {
    expect(Object.keys(KMS_KEY_SPECS)).toHaveLength(20);
    expect(KMS_KEY_SPECS["ML_DSA_87"]).toBe("ML-DSA-87");
    expect(KMS_KEY_SPECS["ML_KEM_768"]).toBe("ML-KEM-768");
    expect(KMS_KEY_SPECS["ECC_NIST_P384"]).toBe("EC-P384");
    expect(KMS_KEY_SPECS["SYMMETRIC_DEFAULT"]).toBe("AES-256");
    expect(EC2_KEY_PAIR_TYPES).toEqual({ rsa: "RSA", ed25519: "Ed25519" });
  });

  it("puts hybrid key exchange first in the 2025 Transfer policies and nowhere else", () => {
    const hybrid = (name: string) =>
      [...TRANSFER_SECURITY_POLICY_KEXS[name]!].filter((kex) => kex.startsWith("mlkem"));
    for (const name of Object.keys(TRANSFER_SECURITY_POLICY_KEXS)) {
      const offersHybrid = /-(2025-03|AS2Restricted-2025-07)$/.test(name);
      expect([name, hybrid(name).length]).toEqual([name, offersHybrid ? 3 : 0]);
      if (offersHybrid) {
        expect(TRANSFER_SECURITY_POLICY_KEXS[name]![0]).toBe("mlkem768x25519-sha256");
        // Offered next to the classical exchanges, not instead of them.
        expect(TRANSFER_SECURITY_POLICY_KEXS[name]).toContain("ecdh-sha2-nistp256");
      }
    }
    expect(TRANSFER_SECURITY_POLICY_KEXS["TransferSecurityPolicy-FIPS-2023-05"]).toEqual([
      "diffie-hellman-group16-sha512",
      "diffie-hellman-group18-sha512",
      "diffie-hellman-group-exchange-sha256",
    ]);
    // FTPS takes the policy's TLS suites, none of which is hybrid.
    expect(Object.keys(TRANSFER_SECURITY_POLICY_TLS)).toEqual(
      Object.keys(TRANSFER_SECURITY_POLICY_KEXS),
    );
    expect(TRANSFER_SECURITY_POLICY_TLS["TransferSecurityPolicy-2025-03"]).toEqual(["ECDHE"]);
    expect(TRANSFER_SECURITY_POLICY_TLS["TransferSecurityPolicy-2018-11"]).toEqual([
      "ECDHE",
      "RSA",
    ]);
  });

  it("gives an API Gateway policy a hybrid group exactly when AWS names it PQ", () => {
    for (const [policy, groups] of Object.entries(API_GATEWAY_SECURITY_POLICY_GROUPS)) {
      expect([policy, [...groups].some((g) => /MLKEM/.test(g))]).toEqual([
        policy,
        policy.includes("_PQ_"),
      ]);
      expect(groups).toContain("ECDHE");
    }
    expect(Object.keys(API_GATEWAY_SECURITY_POLICY_GROUPS)).toHaveLength(14);
  });
});

describe("update builders", () => {
  it("turns a KMS edit into the calls it needs", () => {
    expect(buildKmsKeyUpdate("k", {})).toEqual([]);
    expect(buildKmsKeyUpdate("k", { description: "", rotationEnabled: "true" })).toEqual([
      { target: "TrentService.UpdateKeyDescription", body: { KeyId: "k", Description: "" } },
      { target: "TrentService.EnableKeyRotation", body: { KeyId: "k" } },
    ]);
    expect(buildKmsKeyUpdate("k", { rotationEnabled: "false" })).toEqual([
      { target: "TrentService.DisableKeyRotation", body: { KeyId: "k" } },
    ]);
  });

  it("adds an endpoint access mode when a domain moves to an enhanced policy", () => {
    expect(buildApiGatewayDomainPatch({}, {})).toEqual([]);
    expect(
      buildApiGatewayDomainPatch({ securityPolicy: "SecurityPolicy_TLS13_1_2_PQ_2025_09" }, {}),
    ).toEqual([
      { op: "replace", path: "/securityPolicy", value: "SecurityPolicy_TLS13_1_2_PQ_2025_09" },
      { op: "replace", path: "/endpointAccessMode", value: "BASIC" },
    ]);
    expect(
      buildApiGatewayDomainPatch(
        { securityPolicy: "SecurityPolicy_TLS13_1_3_2025_09" },
        { endpointAccessMode: "STRICT" },
      ),
    ).toEqual([
      { op: "replace", path: "/securityPolicy", value: "SecurityPolicy_TLS13_1_3_2025_09" },
    ]);
    expect(buildApiGatewayDomainPatch({ securityPolicy: "TLS_1_2" }, {})).toHaveLength(1);
  });
});
