import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_AUTO_DEPLOY_CONFIG,
  DEFAULT_PREVIEWS_CONFIG,
  DEFAULT_SKEW_PROTECTION,
  type DeployConfig,
} from "@infrawrench/git-hosting";
import {
  PACK_SCRIPT,
  resolveDeploymentDurableObjects,
  wrapArtifactWithNativeRoutes,
  type BuiltHostingArtifact,
} from "../build";

function makeBaseConfig(overrides: Partial<DeployConfig> = {}): DeployConfig {
  return {
    version: 1,
    runtime: "worker",
    build: { command: "", output: "dist" },
    skewProtection: DEFAULT_SKEW_PROTECTION,
    previews: DEFAULT_PREVIEWS_CONFIG,
    autoDeploy: DEFAULT_AUTO_DEPLOY_CONFIG,
    ...overrides,
  };
}

describe("wrapArtifactWithNativeRoutes", () => {
  const base: BuiltHostingArtifact = {
    mainModule: "index.js",
    compatibilityDate: "2026-11-20",
    compatibilityFlags: ["nodejs_compat"],
    modules: [
      {
        name: "index.js",
        contentBase64: btoa(
          "export class ChatRoom {} export default { fetch() { return new Response('ok'); } };",
        ),
        contentType: "application/javascript+module",
      },
    ],
    summary: "1 Worker module(s) (main: index.js)",
  };

  it("leaves the artifact untouched when nativeRoutes is empty", () => {
    expect(wrapArtifactWithNativeRoutes(base, "abc123", [])).toBe(base);
  });

  it("prepends an entry wrapper that delegates non-native routes and re-exports Durable Object classes", () => {
    const wrapped = wrapArtifactWithNativeRoutes(base, "abc123", ["/api/pdf/*"]);
    expect(wrapped.mainModule).toBe("__ombud_entry.js");
    expect(wrapped.modules).toHaveLength(2);
    expect(wrapped.modules[0]!.name).toBe("__ombud_entry.js");
    const source = atob(wrapped.modules[0]!.contentBase64);
    expect(source).toContain('import app from "./index.js"');
    expect(source).toContain('export * from "./index.js"');
    expect(source).toContain('"/api/pdf/*"');
    expect(source).toContain("return app.fetch(request, env, ctx)");
  });
});

describe("resolveDeploymentDurableObjects", () => {
  it("merges wrangler artifact Durable Objects with deploy.yml overrides and detects local vs external", () => {
    const config = makeBaseConfig({
      edge: {
        durableObjects: [{ binding: "CHAT_ROOM", className: "ChatRoomV2", storage: "sqlite" }],
      },
    });
    const artifact = {
      durableObjects: [
        { name: "CHAT_ROOM", className: "ChatRoom" },
        { name: "PRESENCE", className: "Presence" },
      ],
      migrations: [{ tag: "v1", newSqliteClasses: ["ChatRoom", "Presence"] }],
    };

    const resolved = resolveDeploymentDurableObjects(config, artifact);
    expect(resolved.hasLocalDurableObjects).toBe(true);
    expect(resolved.durableObjectBindings).toEqual([
      { name: "CHAT_ROOM", className: "ChatRoomV2", storage: "sqlite" },
      { name: "PRESENCE", className: "Presence" },
    ]);
    expect(resolved.durableObjectMigrations).toEqual([
      { tag: "v1", newSqliteClasses: ["ChatRoom", "Presence"] },
    ]);

    const externalOnly = resolveDeploymentDurableObjects(
      makeBaseConfig({
        edge: {
          durableObjects: [
            { binding: "AUTH", className: "AuthSession", scriptName: "auth-service" },
          ],
        },
      }),
      null,
    );
    expect(externalOnly.hasLocalDurableObjects).toBe(false);
    expect(externalOnly.durableObjectBindings).toHaveLength(1);
  });
});

describe("PACK_SCRIPT Durable Objects discovery", () => {
  it("packs Durable Object bindings and migrations from redirected no_bundle wrangler.json", () => {
    const dir = mkdtempSync(join(tmpdir(), "ombud-pack-do-json-"));
    try {
      const serverDir = join(dir, "dist", "server");
      mkdirSync(serverDir, { recursive: true });
      writeFileSync(
        join(serverDir, "index.js"),
        'export class ChatRoom {} export default { fetch() { return new Response("hi"); } };',
      );
      writeFileSync(
        join(serverDir, "wrangler.json"),
        JSON.stringify({
          main: "index.js",
          no_bundle: true,
          compatibility_date: "2026-11-20",
          durable_objects: {
            bindings: [{ name: "CHAT_ROOM", class_name: "ChatRoom" }],
          },
          migrations: [{ tag: "v1", new_sqlite_classes: ["ChatRoom"] }],
        }),
      );
      const packPath = join(dir, "pack.mjs");
      const outPath = join(dir, "artifact.json");
      writeFileSync(packPath, PACK_SCRIPT);

      execFileSync(process.execPath, [packPath, outPath], {
        cwd: dir,
        env: { ...process.env, OMBUD_PACK_CONFIG: JSON.stringify(makeBaseConfig()) },
        stdio: "pipe",
      });

      const artifact = JSON.parse(readFileSync(outPath, "utf8")) as BuiltHostingArtifact;
      expect(artifact.mainModule).toBe("index.js");
      expect(artifact.durableObjects).toEqual([{ name: "CHAT_ROOM", className: "ChatRoom" }]);
      expect(artifact.migrations).toEqual([{ tag: "v1", newSqliteClasses: ["ChatRoom"] }]);
      expect(artifact.summary).toContain("1 Durable Object(s)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("falls back to root wrangler.toml Durable Objects when redirected wrangler omits them", () => {
    const dir = mkdtempSync(join(tmpdir(), "ombud-pack-do-toml-"));
    try {
      const serverDir = join(dir, "dist", "server");
      mkdirSync(serverDir, { recursive: true });
      writeFileSync(
        join(serverDir, "index.js"),
        'export class Counter {} export default { fetch() { return new Response("ok"); } };',
      );
      writeFileSync(
        join(serverDir, "wrangler.json"),
        JSON.stringify({
          main: "index.js",
          no_bundle: true,
          compatibility_date: "2026-11-20",
        }),
      );
      writeFileSync(
        join(dir, "wrangler.toml"),
        [
          'name = "counter-worker"',
          'main = "src/index.ts"',
          "",
          "[[durable_objects.bindings]]",
          'name = "COUNTER"',
          'class_name = "Counter"',
          "",
          "[[migrations]]",
          'tag = "v1"',
          'new_sqlite_classes = ["Counter"]',
          "",
        ].join("\n"),
      );
      const packPath = join(dir, "pack.mjs");
      const outPath = join(dir, "artifact.json");
      writeFileSync(packPath, PACK_SCRIPT);

      execFileSync(process.execPath, [packPath, outPath], {
        cwd: dir,
        env: { ...process.env, OMBUD_PACK_CONFIG: JSON.stringify(makeBaseConfig()) },
        stdio: "pipe",
      });

      const artifact = JSON.parse(readFileSync(outPath, "utf8")) as BuiltHostingArtifact;
      expect(artifact.durableObjects).toEqual([{ name: "COUNTER", className: "Counter" }]);
      expect(artifact.migrations).toEqual([{ tag: "v1", newSqliteClasses: ["Counter"] }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
