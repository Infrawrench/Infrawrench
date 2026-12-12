import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";

const parseWranglerJsonc = (): Record<string, unknown> => {
  const text = readFileSync(fileURLToPath(new URL("../wrangler.jsonc", import.meta.url)), "utf8");
  const bare = text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n")
    .replace(/,(\s*[}\]])/g, "$1");
  return JSON.parse(bare) as Record<string, unknown>;
};

describe("waitbox wrangler.jsonc", () => {
  const config = parseWranglerJsonc();

  it("declares worker name, HYPERDRIVE, R2 waitbox-state, AgentContainerDO, and all 3 queues", () => {
    expect(config["name"]).toBe("waitbox");

    const hyperdrive = config["hyperdrive"] as Array<{ binding?: string; id?: string }> | undefined;
    const hd = hyperdrive?.find((entry) => entry.binding === ("HYPERDRIVE" satisfies keyof Env));
    expect(hd?.id).toBe("0cd6725dd92e4ea4966237ee1f503780");

    const r2 = config["r2_buckets"] as
      Array<{ binding?: string; bucket_name?: string }> | undefined;
    expect(r2?.find((b) => b.binding === ("STATE_BUCKET" satisfies keyof Env))?.bucket_name).toBe(
      "waitbox-state",
    );

    const dos = (
      config["durable_objects"] as
        { bindings?: Array<{ name?: string; class_name?: string }> } | undefined
    )?.bindings;
    expect(dos?.find((d) => d.name === ("AGENT_CONTAINER" satisfies keyof Env))?.class_name).toBe(
      "AgentContainerDO",
    );

    const containers = config["containers"] as
      Array<{ name?: string; class_name?: string; scheduling_policy?: string }> | undefined;
    expect(containers?.find((c) => c.class_name === "AgentContainerDO")).toMatchObject({
      name: "waitbox-agent",
      class_name: "AgentContainerDO",
      scheduling_policy: "durable_object",
    });

    const vars = config["vars"] as Record<string, unknown> | undefined;
    expect(vars?.["AGENT_CONTAINER_IMAGE"]).toBe("registry.infrawrench.com/waitbox-agent:latest");

    const producers = (
      config["queues"] as { producers?: Array<{ binding?: string; queue?: string }> } | undefined
    )?.producers;
    expect(producers?.find((q) => q.binding === ("STRIPE_METERS" satisfies keyof Env))?.queue).toBe(
      "waitbox-stripe-meters",
    );
    expect(producers?.find((q) => q.binding === ("ALERTS" satisfies keyof Env))?.queue).toBe(
      "waitbox-alerts",
    );
    expect(producers?.find((q) => q.binding === ("WEBHOOKS" satisfies keyof Env))?.queue).toBe(
      "waitbox-webhooks",
    );
  });

  it("declares every required runtime secret so wrangler deploy fails if any is missing", () => {
    const secrets = config["secrets"] as { required?: string[] } | undefined;
    const required = new Set(secrets?.required ?? []);
    const expected: Array<keyof Env> = [
      "WORKOS_API_KEY",
      "WORKOS_CLIENT_ID",
      "WORKOS_COOKIE_PASSWORD",
      "ENCRYPTION_MASTER_KEY",
      "WAITBOX_PROXY_SIGNING_KEY",
    ];
    for (const key of expected) {
      expect(required.has(key), `missing secrets.required entry: ${key}`).toBe(true);
    }
  });

  it("enables redacted observability, us-east-2 placement, and disables workers.dev/preview URLs", () => {
    expect(config["observability"]).toMatchObject({ enabled: true, redact_query_string: true });
    expect(config["placement"]).toMatchObject({ region: "aws:us-east-2" });
    expect(config["workers_dev"]).toBe(false);
    expect(config["preview_urls"]).toBe(false);
  });
});
