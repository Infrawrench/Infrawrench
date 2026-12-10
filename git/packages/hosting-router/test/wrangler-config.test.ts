import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { HostingRouterEnv } from "../src/worker";

const parseWranglerJsonc = (): Record<string, unknown> => {
  const text = readFileSync(fileURLToPath(new URL("../wrangler.jsonc", import.meta.url)), "utf8");
  const bare = text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n")
    .replace(/,(\s*[}\]])/g, "$1");
  return JSON.parse(bare) as Record<string, unknown>;
};

describe("hosting-router wrangler.jsonc", () => {
  const config = parseWranglerJsonc();

  it("declares HYPERDRIVE and DISPATCHER bindings required by worker.ts", () => {
    const hyperdrive = config["hyperdrive"] as Array<{ binding?: string; id?: string }> | undefined;
    const hd = hyperdrive?.find(
      (entry) => entry.binding === ("HYPERDRIVE" satisfies keyof HostingRouterEnv),
    );
    expect(hd).toBeDefined();
    expect(hd?.id).toMatch(/^[0-9a-f]{32}$/);

    const namespaces = config["dispatch_namespaces"] as
      Array<{ binding?: string; namespace?: string }> | undefined;
    const ns = namespaces?.find(
      (entry) => entry.binding === ("DISPATCHER" satisfies keyof HostingRouterEnv),
    );
    expect(ns?.namespace).toBe("ombud-hosting");
  });

  it("declares every required runtime secret so wrangler deploy fails when any is unset", () => {
    const secrets = config["secrets"] as { required?: string[] } | undefined;
    const required = new Set(secrets?.required ?? []);
    const expected: Array<keyof HostingRouterEnv> = [
      "HOSTING_PREVIEW_SIGNING_KEY",
      "GIT_JOB_TOKEN_KEY",
      "ENCRYPTION_MASTER_KEY",
      "HOSTING_AWS_ACCESS_KEY_ID",
      "HOSTING_AWS_SECRET_ACCESS_KEY",
    ];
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
