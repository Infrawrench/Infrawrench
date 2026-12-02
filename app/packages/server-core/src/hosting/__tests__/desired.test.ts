/**
 * What a release deploys from the commit's `app.yml`: the migration commands
 * the parser reads (`migrate:`, `contract:`) reach the engine's services, and
 * from there the migration pipeline.
 */
import { describe, expect, it, vi } from "vitest";
import type { HostingLocation } from "@infrawrench/client-core";

vi.mock("../../db/client.js", () => ({ db: {} }));

const { desiredConfig } = await import("../desired.js");
const { migrationPipeline } = await import("../migrations.js");

const LONDON: HostingLocation = { kind: "metro", metro: "london", jurisdiction: null };

const APP_YML = `
services:
  web:
    build: apps/web
    migrate: pnpm db:migrate
    contract: pnpm db:contract
  worker:
    shape: worker
`;

describe("desiredConfig", () => {
  it("carries each service's migrations from app.yml", async () => {
    const desired = await desiredConfig({
      environmentId: "env-1",
      environmentLocation: LONDON,
      services: [],
      routes: [],
      appYml: APP_YML,
      resolvePlacement: async () => ({ kind: "infrawrench" }),
    });
    expect(desired.problems).toEqual([]);
    const web = desired.services.find((s) => s.name === "web");
    const worker = desired.services.find((s) => s.name === "worker");
    expect(web).toMatchObject({ migrate: "pnpm db:migrate", contract: "pnpm db:contract" });
    expect(worker).toMatchObject({ migrate: null, contract: null });

    const pipeline = migrationPipeline({
      phase: "expand",
      releaseNumber: 4,
      migrations: [
        {
          migration: {
            serviceId: web!.id,
            name: "web:abc",
            command: web!.migrate!,
            phase: "expand",
          },
          service: web!,
          variables: ["DATABASE_URL"],
        },
      ],
    });
    expect(pipeline.problems).toEqual([]);
    expect(pipeline.yaml).toContain('IW_COMMAND: "pnpm db:migrate"');
    expect(pipeline.yaml).toContain('IW_PATH: "apps/web"');
    expect(pipeline.yaml).toContain('DATABASE_URL: "${{ secrets.DATABASE_URL }}"');
  });

  it("refuses the plan when a migration command is one the pipeline cannot carry", async () => {
    const desired = await desiredConfig({
      environmentId: "env-1",
      environmentLocation: LONDON,
      services: [],
      routes: [],
      appYml: "services:\n  web:\n    migrate: 'echo ${{ secrets.X }}'\n",
      resolvePlacement: async () => ({ kind: "infrawrench" }),
    });
    expect(desired.problems).toEqual([
      "app.yml services.web.migrate: A migration command may not contain ${{; read variables as $NAME.",
    ]);
  });
});
