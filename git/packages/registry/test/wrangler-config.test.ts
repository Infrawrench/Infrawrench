import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { RegistryEnv } from "../src/worker";

const parseWranglerJsonc = (): Record<string, unknown> => {
  const text = readFileSync(fileURLToPath(new URL("../wrangler.jsonc", import.meta.url)), "utf8");
  const bare = text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n")
    .replace(/,(\s*[}\]])/g, "$1");
  return JSON.parse(bare) as Record<string, unknown>;
};

describe("registry wrangler.jsonc", () => {
  const config = parseWranglerJsonc();

  it("declares HYPERDRIVE and REGISTRY bindings required by worker.ts", () => {
    const hyperdrive = config["hyperdrive"] as Array<{ binding?: string; id?: string }> | undefined;
    const hd = hyperdrive?.find(
      (entry) => entry.binding === ("HYPERDRIVE" satisfies keyof RegistryEnv),
    );
    expect(hd).toBeDefined();
    expect(hd?.id).toMatch(/^[0-9a-f]{32}$/);

    const buckets = config["r2_buckets"] as
      Array<{ binding?: string; bucket_name?: string }> | undefined;
    const reg = buckets?.find(
      (entry) => entry.binding === ("REGISTRY" satisfies keyof RegistryEnv),
    );
    expect(reg?.bucket_name).toBe("infrawrench-git-registry");
  });

  it("declares every required runtime secret so wrangler deploy fails when any is unset", () => {
    const secrets = config["secrets"] as { required?: string[] } | undefined;
    const required = new Set(secrets?.required ?? []);
    const expected: Array<keyof RegistryEnv> = ["GIT_JOB_TOKEN_KEY", "ENCRYPTION_MASTER_KEY"];
    for (const key of expected) {
      expect(required.has(key), `missing secrets.required entry: ${key}`).toBe(true);
    }
  });

  it("enables redacted observability, regional placement, and disables workers.dev/preview URLs", () => {
    expect(config["observability"]).toMatchObject({ enabled: true, redact_query_string: true });
    expect(config["placement"]).toMatchObject({ region: "aws:us-east-2" });
    expect(config["workers_dev"]).toBe(false);
    expect(config["preview_urls"]).toBe(false);
  });
});
