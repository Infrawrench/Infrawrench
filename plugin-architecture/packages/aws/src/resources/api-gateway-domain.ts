import { f, o, rt } from "@infrawrench/plugin-base";
import { API_GATEWAY_SECURITY_POLICY_GROUPS } from "../crypto-values.js";

export const APIGatewayDomainResourceType = rt({
  name: "API Gateway Custom Domain",
  id: "api-gateway-domain",
  description: "A custom domain name for Amazon API Gateway APIs",
  fields: [
    f("domainName", "Domain Name", { editable: false }),
    f("endpointType", "Endpoint Type", {
      showcase: true,
      editable: false,
      kind: "enum",
      required: false,
      enumValues: ["EDGE", "REGIONAL", "PRIVATE"],
    }),
    f("securityPolicy", "Security Policy", {
      showcase: true,
      kind: "enum",
      required: false,
      enumValues: Object.keys(API_GATEWAY_SECURITY_POLICY_GROUPS),
      description:
        "The TLS versions and cipher suites the domain accepts. Policies with PQ in the name offer hybrid post-quantum key exchange; Regional and private domains take the SecurityPolicy_TLS13_* names, edge-optimized ones the *_EDGE names.",
      crypto: { role: "tls-policy", values: API_GATEWAY_SECURITY_POLICY_GROUPS },
    }),
    f("endpointAccessMode", "Endpoint Access Mode", {
      editable: false,
      kind: "enum",
      required: false,
      enumValues: ["BASIC", "STRICT"],
    }),
    f("status", "Status", {
      editable: false,
      kind: "enum",
      required: false,
      enumValues: [
        "AVAILABLE",
        "UPDATING",
        "PENDING",
        "PENDING_CERTIFICATE_REIMPORT",
        "PENDING_OWNERSHIP_VERIFICATION",
        "FAILED",
      ],
    }),
    f("certificateArn", "Certificate ARN", { required: false, editable: false }),
    f("targetDomainName", "Target Domain Name", {
      required: false,
      editable: false,
      description: "The API Gateway or CloudFront hostname a DNS record points this domain at",
    }),
    f("domainNameId", "Domain Name ID", { required: false, editable: false }),
    f("region", "Region", { required: false, editable: false }),
  ],
  outputs: [
    o("domainNameArn", "Domain Name ARN"),
    // A private domain is only reachable from inside a VPC, so it has no endpoint to probe.
    o("endpoint", "Endpoint", { crypto: { role: "endpoint" } }),
  ],
  dependsOn: [
    {
      fieldKey: "certificateArn",
      targetTypeId: "acm-certificate",
      targetKey: "certificateArn",
      label: "uses",
    },
  ],
  iconKey: "api",
  supportsDelete: false,
  supportsUpdate: true,
});
