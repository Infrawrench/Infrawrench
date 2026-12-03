import { f, o, rt } from "@infrawrench/plugin-base";
import {
  TRANSFER_SECURITY_POLICY_KEXS,
  TRANSFER_SECURITY_POLICY_NAMES,
  TRANSFER_SECURITY_POLICY_TLS,
} from "../crypto-values.js";

export const TransferServerResourceType = rt({
  name: "Transfer Family Server",
  id: "transfer-server",
  description: "An AWS Transfer Family SFTP, FTPS, FTP or AS2 server",
  fields: [
    f("serverId", "Server ID", { editable: false }),
    f("state", "State", {
      showcase: true,
      editable: false,
      kind: "enum",
      required: false,
      enumValues: ["ONLINE", "OFFLINE", "STARTING", "STOPPING", "START_FAILED", "STOP_FAILED"],
    }),
    f("protocols", "Protocols", { showcase: true, required: false, editable: false }),
    f("endpointType", "Endpoint Type", {
      editable: false,
      kind: "enum",
      required: false,
      enumValues: ["PUBLIC", "VPC", "VPC_ENDPOINT"],
    }),
    f("securityPolicy", "Security Policy", {
      showcase: true,
      kind: "enum",
      required: false,
      enumValues: [...TRANSFER_SECURITY_POLICY_NAMES],
      description:
        "The set of key exchanges, ciphers and MACs the server accepts. The policies from 2025 offer hybrid post-quantum key exchange for SFTP.",
    }),
    // The same policy name, stored once per protocol that uses it: an SFTP
    // listener takes the policy's SSH key exchanges and an FTPS listener its
    // TLS suites, and a server without that protocol has neither.
    f("sshKexPolicy", "SSH Key Exchange Policy", {
      required: false,
      editable: false,
      description: "The security policy as it applies to SFTP. Empty when SFTP is off.",
      crypto: { role: "kex-setting", values: TRANSFER_SECURITY_POLICY_KEXS },
    }),
    f("ftpsTlsPolicy", "FTPS TLS Policy", {
      required: false,
      editable: false,
      description: "The security policy as it applies to FTPS. Empty when FTPS is off.",
      crypto: { role: "tls-policy", values: TRANSFER_SECURITY_POLICY_TLS },
    }),
    f("hostKeyTypes", "Host Key Types", {
      required: false,
      editable: false,
      description: "Comma-separated SSH host key types the server presents",
      crypto: { role: "ssh-host-key" },
    }),
    f("hostKeyFingerprint", "Host Key Fingerprint", { required: false, editable: false }),
    f("domain", "Storage", {
      editable: false,
      kind: "enum",
      required: false,
      enumValues: ["S3", "EFS"],
    }),
    f("identityProviderType", "Identity Provider", {
      editable: false,
      kind: "enum",
      required: false,
      enumValues: ["SERVICE_MANAGED", "API_GATEWAY", "AWS_DIRECTORY_SERVICE", "AWS_LAMBDA"],
    }),
    f("userCount", "Users", { kind: "number", required: false, editable: false }),
    f("certificateArn", "FTPS Certificate ARN", { required: false, editable: false }),
    f("region", "Region", { required: false, editable: false }),
  ],
  outputs: [
    o("serverArn", "Server ARN"),
    // Only a public SFTP server has a hostname of its own to probe.
    o("endpoint", "Endpoint", { crypto: { role: "endpoint", protocol: "ssh", port: 22 } }),
  ],
  dependsOn: [
    {
      fieldKey: "certificateArn",
      targetTypeId: "acm-certificate",
      targetKey: "certificateArn",
      label: "uses",
    },
  ],
  iconKey: "server",
  supportsUpdate: true,
  supportsMetrics: true,
});
