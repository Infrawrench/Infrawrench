/**
 * Local-mode quantum readiness over Effect RPC, end to end: the renderer's
 * client calls the main process's real server and handler, which runs the
 * real inventory over fixture rows (the database getter and the plugin loader
 * are the only fakes), so the answer is encoded and decoded against its
 * schema exactly as in the app.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  interface Dismissal {
    asset_key: string;
    reason: string | null;
    updated_at: string;
  }
  const state = {
    dbError: null as Error | null,
    dismissals: [] as Dismissal[],
    resources: [] as Record<string, string | null>[],
  };
  const db = {
    async select(sql: string, params: unknown[] = []) {
      if (state.dbError) throw state.dbError;
      if (sql.includes("FROM resources")) return state.resources;
      if (sql.includes("FROM accounts")) return [{ id: "acc-prod", display_name: "Production" }];
      if (sql.includes("FROM ssh_keys")) return [{ id: "k1", name: "deploy" }];
      if (sql.includes("FROM ssh_host_keys")) {
        return [{ id: "h1", host: "bastion.example.com", port: 22, fingerprint: "SHA256:abc" }];
      }
      if (sql.includes("FROM ssh_tunnel_configs")) return [];
      if (sql.startsWith("SELECT id FROM crypto_dismissals")) {
        return state.dismissals
          .filter((d) => d.asset_key === params[0])
          .map((d) => ({ id: d.asset_key }));
      }
      if (sql.includes("FROM crypto_dismissals")) return state.dismissals;
      throw new Error(`unexpected query: ${sql}`);
    },
    async execute(sql: string, params: unknown[] = []) {
      if (state.dbError) throw state.dbError;
      const assetKey = sql.trimStart().startsWith("INSERT") ? params[1] : params[0];
      state.dismissals = state.dismissals.filter((d) => d.asset_key !== assetKey);
      if (sql.trimStart().startsWith("INSERT")) {
        state.dismissals.push({
          asset_key: String(params[1]),
          reason: params[2] === null ? null : String(params[2]),
          updated_at: String(params[4]),
        });
      }
    },
  };
  const plugin = {
    manifest: { id: "fake", displayName: "Fake Cloud" },
    resourceTypes: [
      {
        id: "certificate",
        displayName: "Certificate",
        fields: [
          { key: "keyAlgorithm", label: "Key algorithm", crypto: { role: "certificate-key" } },
          { key: "name", label: "Name" },
        ],
        outputs: [{ key: "signedWith", label: "Signed with", crypto: { role: "certificate-key" } }],
      },
    ],
  };
  return { state, db, plugin };
});

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    ipcMain: new EventEmitter(),
    app: { getPath: () => "", isPackaged: false, getAppPath: () => "" },
  };
});
vi.mock("../main-utils", () => ({ getDb: async () => h.db }));
vi.mock("../../src/plugins/loader", () => ({
  loadPlugins: async () => [{ plugin: h.plugin }],
  getPlugin: async () => ({ plugin: h.plugin }),
}));

const { callDesktopRpc, failureOf } = await import("./rpc-harness");
const { DesktopRpcClient } = await import("../../src/lib/rpc/desktop-client");
const { LocalWorkspaceError } = await import("../../shared/rpc/errors");

const inventory = () => callDesktopRpc(DesktopRpcClient.use((rpc) => rpc.LocalCryptoInventory()));

beforeEach(() => {
  h.state.dbError = null;
  h.state.dismissals = [];
  h.state.resources = [
    {
      id: "cert-1",
      plugin_id: "fake",
      resource_type_id: "certificate",
      account_id: "acc-prod",
      display_name: "api.example.com",
      fields_json: JSON.stringify({ keyAlgorithm: "RSA-2048", name: "RSA-4096" }),
      outputs_json: JSON.stringify({ signedWith: "ECDSA" }),
    },
    {
      // A soft-deleted account's resource has no account row and is skipped.
      id: "cert-gone",
      plugin_id: "fake",
      resource_type_id: "certificate",
      account_id: "acc-gone",
      display_name: "old.example.com",
      fields_json: JSON.stringify({ keyAlgorithm: "RSA-2048" }),
      outputs_json: "{}",
    },
  ];
});

describe("LocalCrypto", () => {
  it("reads flagged fields and outputs, and lists held keys as unknown", async () => {
    const { assets } = await inventory();
    const flagged = assets.filter((asset) => asset.source === "infrastructure");
    expect(flagged.map((asset) => asset.label).sort()).toEqual(["ECDSA", "RSA-2048"]);
    const rsa = flagged.find((asset) => asset.algorithm === "RSA");
    expect(rsa).toMatchObject({
      status: "vulnerable",
      usage: "certificate",
      location: { kind: "resource", resourceId: "cert-1", accountId: "acc-prod" },
      detail: { accountName: "Production", pluginName: "Fake Cloud" },
    });
    expect(rsa?.key).toMatch(/^ca1_[0-9a-f]{40}$/);

    const held = assets.filter((asset) => asset.source === "held-key");
    expect(held).toHaveLength(2);
    // Nothing is decrypted to classify a key, so each is unknown, not fine.
    expect(held.every((asset) => asset.status === "unknown")).toBe(true);
    expect(held.map((asset) => asset.location)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "held-key", store: "ssh-keys", label: "deploy" }),
        expect.objectContaining({ kind: "held-key", store: "trusted-ssh-hosts" }),
      ]),
    );
    // No endpoints in local mode.
    expect(assets.some((asset) => asset.source === "endpoint")).toBe(false);
  });

  it("a dismissal marks the asset until it is restored", async () => {
    const before = await inventory();
    const key = before.assets.find((asset) => asset.algorithm === "RSA")!.key;

    const stored = await callDesktopRpc(
      DesktopRpcClient.use((rpc) =>
        rpc.LocalCryptoDismiss({ assetKey: key, reason: "  retired in March  " }),
      ),
    );
    expect(stored).toBe("retired in March");
    const dismissed = (await inventory()).assets.find((asset) => asset.key === key);
    expect(dismissed?.dismissal).toMatchObject({
      assetKey: key,
      reason: "retired in March",
      dismissedBy: null,
    });

    expect(
      await callDesktopRpc(
        DesktopRpcClient.use((rpc) => rpc.LocalCryptoDismiss({ assetKey: key, reason: " " })),
      ),
    ).toBeNull();

    expect(
      await callDesktopRpc(
        DesktopRpcClient.use((rpc) => rpc.LocalCryptoRestore({ assetKey: key })),
      ),
    ).toBe(true);
    expect(
      await callDesktopRpc(
        DesktopRpcClient.use((rpc) => rpc.LocalCryptoRestore({ assetKey: key })),
      ),
    ).toBe(false);
    expect(
      (await inventory()).assets.find((asset) => asset.key === key)?.dismissal,
    ).toBeUndefined();
  });

  it("fails with the database's reason when the workspace cannot be read", async () => {
    h.state.dbError = new Error("database is locked");
    const error = await failureOf(DesktopRpcClient.use((rpc) => rpc.LocalCryptoInventory()));
    expect(error).toBeInstanceOf(LocalWorkspaceError);
    expect(error).toMatchObject({ message: "database is locked" });
  });
});
