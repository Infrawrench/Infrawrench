import { f, o, rt } from "@infrawrench/plugin-base";
import { ELB_SSL_POLICY_GROUPS } from "../crypto-values.js";

export const ALBResourceType = rt({
  name: "Load Balancer",
  id: "alb",
  description: "An AWS Elastic Load Balancer (ALB/NLB/GLB)",
  equivalence: "load-balancer",
  fields: [
    f("name", "Name"),
    f("region", "Region", { required: false, editable: false, sizing: "region" }),
    f("type", "Type", {
      showcase: true,
      kind: "enum",
      enumValues: ["application", "network", "gateway"],
    }),
    f("state", "State", {
      showcase: true,
      kind: "enum",
      enumValues: ["active", "provisioning", "active_impaired", "failed"],
    }),
    f("scheme", "Scheme", {
      kind: "enum",
      required: false,
      enumValues: ["internet-facing", "internal"],
    }),
    f("vpcId", "VPC ID", { required: false }),
    f("availabilityZones", "Availability Zones", { required: false }),
    f("ipAddressType", "IP Address Type", { required: false }),
    f("subnetIds", "Subnets", {
      required: false,
      description: "Comma-separated subnet IDs the load balancer has interfaces in",
    }),
    f("securityGroupIds", "Security Groups", {
      required: false,
      description: "Comma-separated security group IDs (application load balancers only)",
    }),
    f("sslPolicies", "TLS Policies", {
      required: false,
      editable: false,
      description: "Security policies of the HTTPS and TLS listeners, comma-separated",
      crypto: { role: "tls-policy", values: ELB_SSL_POLICY_GROUPS },
    }),
  ],
  outputs: [
    o("dnsName", "DNS Name", { dnsValue: "hostname", crypto: { role: "endpoint" } }),
    o("loadBalancerArn", "Load Balancer ARN"),
    o("canonicalHostedZoneId", "Hosted Zone ID"),
  ],
  dependsOn: [
    { fieldKey: "vpcId", targetTypeId: "vpc", label: "in VPC" },
    { fieldKey: "subnetIds", targetTypeId: "subnet", label: "in subnet" },
    { fieldKey: "securityGroupIds", targetTypeId: "security-group", label: "guarded by" },
  ],
  iconKey: "load-balancer",
  supportsCreate: true,
  supportsMetrics: true,
});
