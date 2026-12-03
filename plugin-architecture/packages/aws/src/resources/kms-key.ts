import { f, o, rt } from "@infrawrench/plugin-base";
import { KMS_KEY_SPECS } from "../crypto-values.js";

export const KMSKeyResourceType = rt({
  name: "KMS Key",
  id: "kms-key",
  description: "A customer managed AWS Key Management Service key",
  fields: [
    f("alias", "Alias", { required: false, editable: false }),
    f("keyId", "Key ID", { editable: false }),
    f("description", "Description", { required: false }),
    f("keySpec", "Key Spec", {
      showcase: true,
      editable: false,
      kind: "enum",
      enumValues: Object.keys(KMS_KEY_SPECS),
      crypto: { role: "stored-key", values: KMS_KEY_SPECS },
    }),
    f("keyUsage", "Key Usage", {
      showcase: true,
      editable: false,
      kind: "enum",
      required: false,
      enumValues: [
        "ENCRYPT_DECRYPT",
        "SIGN_VERIFY",
        "GENERATE_VERIFY_MAC",
        "KEY_AGREEMENT",
        "ENCAPSULATE_DECAPSULATE",
      ],
    }),
    f("keyState", "State", {
      showcase: true,
      editable: false,
      kind: "enum",
      required: false,
      enumValues: [
        "Creating",
        "Enabled",
        "Disabled",
        "PendingDeletion",
        "PendingImport",
        "PendingReplicaDeletion",
        "Unavailable",
        "Updating",
      ],
    }),
    f("origin", "Key Material Origin", {
      editable: false,
      kind: "enum",
      required: false,
      enumValues: ["AWS_KMS", "EXTERNAL", "AWS_CLOUDHSM", "EXTERNAL_KEY_STORE"],
    }),
    f("multiRegion", "Multi-Region", { kind: "boolean", required: false, editable: false }),
    f("rotationEnabled", "Automatic Rotation", {
      kind: "boolean",
      required: false,
      description:
        "Yearly rotation of the key material. Only symmetric encryption keys with AWS-generated key material rotate.",
    }),
    f("rotationPeriodInDays", "Rotation Period (days)", {
      kind: "number",
      required: false,
      editable: false,
    }),
    f("nextRotationDate", "Next Rotation", { required: false, editable: false }),
    f("deletionDate", "Deletion Date", { required: false, editable: false }),
    f("creationDate", "Created", { required: false, editable: false }),
    f("region", "Region", { required: false, editable: false }),
  ],
  outputs: [o("keyArn", "Key ARN")],
  iconKey: "key",
  supportsUpdate: true,
});
