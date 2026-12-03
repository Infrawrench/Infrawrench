import { describe, expect, it } from "vitest";
import type { ResourceInstance } from "@infrawrench/plugin-base";
import { awsTerraformExport } from "../terraform.js";

function resource(
  resourceTypeId: string,
  fields: Record<string, string | number | boolean>,
): ResourceInstance {
  return {
    id: `account:${resourceTypeId}:example`,
    pluginId: "aws",
    resourceTypeId,
    accountId: "account",
    displayName: "example",
    fields,
    resolvedOutputs: {},
    secretStates: [],
    externalId: "example-id",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

describe("awsTerraformExport", () => {
  it("maps an S3 bucket", () => {
    expect(
      awsTerraformExport.mapResource(resource("s3-bucket", { name: "logs-example" })),
    ).toMatchObject({
      resource: { type: "aws_s3_bucket", attributes: { bucket: { value: "logs-example" } } },
    });
  });

  it("maps a KMS key with its spec and rotation", () => {
    expect(
      awsTerraformExport.mapResource(
        resource("kms-key", {
          keyId: "1234abcd",
          alias: "app",
          keySpec: "RSA_4096",
          keyUsage: "SIGN_VERIFY",
          rotationEnabled: false,
        }),
      ),
    ).toMatchObject({
      resource: {
        type: "aws_kms_key",
        importId: "1234abcd",
        attributes: {
          customer_master_key_spec: { value: "RSA_4096" },
          key_usage: { value: "SIGN_VERIFY" },
        },
      },
    });
  });

  it("maps a Transfer Family server with its security policy", () => {
    expect(
      awsTerraformExport.mapResource(
        resource("transfer-server", {
          serverId: "s-01234567890abcdef",
          protocols: "SFTP, FTPS",
          securityPolicy: "TransferSecurityPolicy-2025-03",
        }),
      ),
    ).toMatchObject({
      resource: {
        type: "aws_transfer_server",
        attributes: {
          security_policy_name: { value: "TransferSecurityPolicy-2025-03" },
          protocols: { items: [{ value: "SFTP" }, { value: "FTPS" }] },
        },
      },
    });
  });

  it("maps an API Gateway custom domain, private ones by name and id", () => {
    expect(
      awsTerraformExport.mapResource(
        resource("api-gateway-domain", {
          domainName: "api.example.com",
          endpointType: "REGIONAL",
          certificateArn: "arn:aws:acm:us-east-1:123456789012:certificate/abc",
          securityPolicy: "SecurityPolicy_TLS13_1_2_PQ_2025_09",
        }),
      ),
    ).toMatchObject({
      resource: {
        type: "aws_api_gateway_domain_name",
        importId: "api.example.com",
        attributes: {
          security_policy: { value: "SecurityPolicy_TLS13_1_2_PQ_2025_09" },
          regional_certificate_arn: {
            value: "arn:aws:acm:us-east-1:123456789012:certificate/abc",
          },
        },
      },
    });
    expect(
      awsTerraformExport.mapResource(
        resource("api-gateway-domain", {
          domainName: "internal.example.com",
          endpointType: "PRIVATE",
          domainNameId: "a1b2c3",
        }),
      )?.resource.importId,
    ).toBe("internal.example.com/a1b2c3");
  });

  it("maps a VPC with its CIDR", () => {
    expect(
      awsTerraformExport.mapResource(resource("vpc", { name: "main", cidrBlock: "10.0.0.0/16" })),
    ).toMatchObject({
      resource: { type: "aws_vpc", attributes: { cidr_block: { value: "10.0.0.0/16" } } },
    });
  });

  it("maps EC2 security groups as a structured list", () => {
    expect(
      awsTerraformExport.mapResource(
        resource("ec2-instance", {
          name: "web",
          instanceType: "t3.micro",
          imageId: "ami-123",
          securityGroupIds: "sg-1, sg-2",
        }),
      ),
    ).toMatchObject({
      resource: {
        attributes: { vpc_security_group_ids: { items: [{ value: "sg-1" }, { value: "sg-2" }] } },
      },
    });
  });
});
