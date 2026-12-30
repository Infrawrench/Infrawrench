import { fileURLToPath } from "node:url";
import { experimental_readRawConfig } from "wrangler";
import { expect, it } from "vitest";
import { campaign, prefix, products } from "../src/campaign";
import type { Env } from "../src/worker";

const path = new URL("../wrangler.jsonc", import.meta.url);
const { rawConfig: config } = experimental_readRawConfig({ config: fileURLToPath(path) });

it("binds the entry database, assets and both services without copying product credentials", () => {
  // Every new Env member must be accounted for here before we can ship.
  const expected = {
    DB: "infrawrench-newyears2026",
    ASSETS: "./dist",
    INFRAWRENCH: "infrawrench-pog-web",
    OMBUD: "infrawrench-git",
  } satisfies Record<keyof Env, string>;
  expect(config.d1_databases).toMatchObject([
    {
      binding: "DB",
      database_name: expected.DB,
      database_id: expect.stringMatching(/^[a-f0-9-]{36}$/),
    },
  ]);
  expect(config.assets).toMatchObject({
    binding: "ASSETS",
    directory: expected.ASSETS,
    run_worker_first: true,
  });
  expect(config.services).toEqual(
    expect.arrayContaining([
      { binding: "INFRAWRENCH", service: expected.INFRAWRENCH },
      { binding: "OMBUD", service: expected.OMBUD },
    ]),
  );
  expect(config.secrets?.required ?? []).toEqual([]);
});

it("limits product traffic to the two opted-in campaign paths", () => {
  expect(config.routes).toHaveLength(3);
  expect(config.routes).toEqual(
    expect.arrayContaining([
      { pattern: new URL(campaign.origin).host, custom_domain: true },
      { pattern: new URL(products.infrawrench).host + prefix + "*", zone_name: "infrawrench.com" },
      { pattern: new URL(products.ombud).host + prefix + "*", zone_name: "ombud.io" },
    ]),
  );
  expect(config.workers_dev).toBe(false);
  expect(config.preview_urls).toBe(false);
});
