import { f, o, rt } from "@infrawrench/plugin-base";
import { EC2_KEY_PAIR_TYPES } from "../crypto-values.js";

export const EC2KeyPairResourceType = rt({
  name: "EC2 Key Pair",
  id: "ec2-key-pair",
  description: "An SSH key pair registered with Amazon EC2",
  fields: [
    f("keyName", "Name"),
    f("keyPairId", "Key Pair ID"),
    f("keyType", "Key Type", {
      showcase: true,
      kind: "enum",
      enumValues: Object.keys(EC2_KEY_PAIR_TYPES),
      crypto: { role: "ssh-key", values: EC2_KEY_PAIR_TYPES },
    }),
    f("keyFingerprint", "Fingerprint", { required: false }),
    f("createTime", "Created", { required: false }),
    f("region", "Region", { required: false }),
  ],
  outputs: [o("keyName", "Key Name")],
  iconKey: "key",
});
