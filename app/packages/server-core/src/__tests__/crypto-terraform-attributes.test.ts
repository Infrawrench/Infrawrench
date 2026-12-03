import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type TerraformCryptoAttribute,
  type TerraformCryptoAttributes,
  cryptoTerraformAttributes,
  scanCryptoFile,
} from "@infrawrench/client-core";
import { describe, expect, it } from "vitest";
import {
  TERRAFORM_CRYPTO_ATTRIBUTES,
  TERRAFORM_CRYPTO_ATTRIBUTES_DIGEST,
  serializeTerraformCryptoAttributes,
} from "../crypto/terraform-attributes";
import { BUNDLED_PLUGINS } from "../plugin-registry";

const GEN = fileURLToPath(new URL("../crypto/terraform-attributes.gen.json", import.meta.url));

const derived = () =>
  cryptoTerraformAttributes(
    BUNDLED_PLUGINS.map((plugin) => ({
      id: plugin.manifest.id,
      resourceTypes: plugin.resourceTypes,
      terraformExport: plugin.terraformExport,
    })),
  );

describe("the scanner's generated Terraform attribute map", () => {
  it("is up to date with the bundled plugins' crypto flags", () => {
    // Stale means a Worker scans Terraform by an old map. Fix:
    //   pnpm --filter @infrawrench/server-core generate:edge-plugins
    const committed = JSON.parse(readFileSync(GEN, "utf8"));
    expect(committed).toEqual(
      JSON.parse(JSON.stringify(serializeTerraformCryptoAttributes(derived()))),
    );
  });

  it("reads back as the map the plugins derive, with a digest of its own", () => {
    const fromPlugins = derived();
    expect(TERRAFORM_CRYPTO_ATTRIBUTES.size).toBe(fromPlugins.size);
    expect(TERRAFORM_CRYPTO_ATTRIBUTES.size).toBeGreaterThan(0);
    for (const [type, attributes] of fromPlugins) {
      const generated = TERRAFORM_CRYPTO_ATTRIBUTES.get(type);
      expect(generated, type).toBeDefined();
      expect(Object.fromEntries(generated!)).toEqual(
        JSON.parse(JSON.stringify(Object.fromEntries(attributes))),
      );
    }
    expect(TERRAFORM_CRYPTO_ATTRIBUTES_DIGEST).toMatch(/^[0-9a-f]{12}$/);
    expect(TERRAFORM_CRYPTO_ATTRIBUTES_DIGEST).toBe(
      serializeTerraformCryptoAttributes(fromPlugins).digest,
    );
  });

  it("changes its digest when the map does, and not when only the order does", () => {
    const key: TerraformCryptoAttribute = { role: "stored-key" };
    const policy = (values: Record<string, string>): TerraformCryptoAttribute => ({
      role: "tls-policy",
      values,
    });
    const map = (
      entries: ReadonlyArray<readonly [string, string, TerraformCryptoAttribute]>,
    ): TerraformCryptoAttributes =>
      new Map(entries.map(([type, attribute, flag]) => [type, new Map([[attribute, flag]])]));
    const one = map([["a_type", "key", key]]);
    const two = map([
      ["a_type", "key", key],
      ["b_type", "policy", policy({ b: "RSA", a: "ECDH" })],
    ]);
    const reordered = map([
      ["b_type", "policy", policy({ a: "ECDH", b: "RSA" })],
      ["a_type", "key", key],
    ]);
    expect(serializeTerraformCryptoAttributes(one).digest).not.toBe(
      serializeTerraformCryptoAttributes(two).digest,
    );
    expect(JSON.stringify(serializeTerraformCryptoAttributes(two))).toBe(
      JSON.stringify(serializeTerraformCryptoAttributes(reordered)),
    );
  });

  it("makes the scanner read a flagged attribute of a .tf file", () => {
    const [type, attributes] = [...TERRAFORM_CRYPTO_ATTRIBUTES].find(([, byAttribute]) =>
      [...byAttribute.values()].some((flag) => flag.role !== "endpoint" && flag.values),
    )!;
    const [attribute, flag] = [...attributes].find(
      ([, each]) => each.role !== "endpoint" && each.values,
    )!;
    const literal = Object.keys(flag.values!)[0]!;
    const content = `resource "${type}" "example" {\n  ${attribute} = "${literal}"\n}\n`;
    const without = scanCryptoFile({ path: "main.tf", content }).assets;
    const withMap = scanCryptoFile(
      { path: "main.tf", content },
      { terraformCryptoAttributes: TERRAFORM_CRYPTO_ATTRIBUTES },
    ).assets;
    expect(without).toEqual([]);
    expect(withMap.length).toBeGreaterThan(0);
    expect(withMap[0]!.ruleId).toBe("terraform.crypto-attribute");
  });
});
