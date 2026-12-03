import { describe, expect, it, vi } from "vitest";
import type { CryptoEndpointTarget } from "@infrawrench/client-core";

// The module's database half is not under test here: the plan is pure.
vi.mock("../db/client", () => ({ db: {} }));
vi.mock("../plugin-loader", () => ({ loadPlugins: async () => [] }));

const { collectCryptoEndpointTargets, planCryptoEndpointDiscovery } =
  await import("../crypto/discovery");
const { describeCryptoHeldKeys } = await import("../crypto/held-keys");
type Row = import("../crypto/endpoints").CryptoEndpointRow;

const ref = (resourceId: string) => ({
  pluginId: "cloud",
  accountId: "acct-1",
  resourceTypeId: "balancer",
  resourceId,
  field: "dnsName",
  displayName: resourceId,
});

const target = (
  host: string,
  resources: string[] = ["lb-1"],
  port = 443,
  protocol: "tls" | "ssh" = "tls",
): CryptoEndpointTarget => ({ host, port, protocol, resources: resources.map(ref) });

const row = (
  id: string,
  host: string,
  origin: "manual" | "discovered",
  overrides: Partial<Row> = {},
): Row => ({
  id,
  organizationId: "org-1",
  host,
  port: 443,
  protocol: "tls",
  origin,
  enabled: true,
  resourcePluginId: origin === "discovered" ? "cloud" : null,
  resourceAccountId: origin === "discovered" ? "acct-1" : null,
  resourceTypeId: origin === "discovered" ? "balancer" : null,
  resourceId: origin === "discovered" ? "lb-1" : null,
  resourceField: origin === "discovered" ? "dnsName" : null,
  resourceName: origin === "discovered" ? "lb-1" : null,
  resourceCount: origin === "discovered" ? 1 : 0,
  createdBy: null,
  lastProbeStartedAt: null,
  createdAt: new Date("2026-12-01T00:00:00Z"),
  updatedAt: new Date("2026-12-01T00:00:00Z"),
  ...overrides,
});

describe("planCryptoEndpointDiscovery", () => {
  it("adds what is new and leaves what is unchanged alone", () => {
    const plan = planCryptoEndpointDiscovery(
      [row("e1", "a.example.com", "discovered")],
      [target("a.example.com"), target("b.example.com")],
    );
    expect(plan.insert.map((t) => t.host)).toEqual(["b.example.com"]);
    expect(plan.insert[0]).toMatchObject({ resourceId: "lb-1", resourceCount: 1 });
    expect(plan.update).toEqual([]);
    expect(plan.remove).toEqual([]);
    expect(plan.omitted).toBe(0);
  });

  it("removes a discovered endpoint nothing names any more", () => {
    const plan = planCryptoEndpointDiscovery([row("e1", "gone.example.com", "discovered")], []);
    expect(plan.remove).toEqual(["e1"]);
  });

  it("never removes, updates or duplicates a manual endpoint", () => {
    const plan = planCryptoEndpointDiscovery(
      [row("m1", "manual.example.com", "manual"), row("m2", "both.example.com", "manual")],
      [target("both.example.com", ["lb-9"])],
    );
    expect(plan).toEqual({ insert: [], update: [], remove: [], omitted: 0 });
  });

  it("refreshes the resource a discovered endpoint points at", () => {
    const plan = planCryptoEndpointDiscovery(
      [row("e1", "a.example.com", "discovered")],
      [target("a.example.com", ["lb-2", "lb-3"])],
    );
    expect(plan.update).toEqual([
      expect.objectContaining({ id: "e1", resourceId: "lb-2", resourceCount: 2 }),
    ]);
  });

  it("tells the same host on another port or protocol apart", () => {
    const plan = planCryptoEndpointDiscovery(
      [row("e1", "a.example.com", "discovered")],
      [target("a.example.com"), target("a.example.com", ["vm"], 22, "ssh")],
    );
    expect(plan.insert).toHaveLength(1);
    expect(plan.insert[0]).toMatchObject({ port: 22, protocol: "ssh" });
  });

  it("keeps what it has at the cap and counts what it leaves out", () => {
    const plan = planCryptoEndpointDiscovery(
      [row("e1", "kept.example.com", "discovered"), row("m1", "manual.example.com", "manual")],
      [target("kept.example.com"), target("new-1.example.com"), target("new-2.example.com")],
      2,
    );
    expect(plan.insert.map((t) => t.host)).toEqual(["new-1.example.com"]);
    expect(plan.omitted).toBe(1);
    expect(plan.remove).toEqual([]);
  });
});

describe("collectCryptoEndpointTargets", () => {
  it("adds the SSH hosts the organisation connects to, once each", () => {
    const targets = collectCryptoEndpointTargets({ plugins: [], accounts: [], resources: [] }, [
      { host: "Bastion.Example.com", port: 22 },
      { host: "bastion.example.com", port: 22 },
      { host: "not a host", port: 22 },
      { host: "tunnel.example.com", port: 2222 },
      { host: "bad-port.example.com", port: 0 },
    ]);
    expect(targets.map((t) => `${t.host}:${t.port}/${t.protocol}`)).toEqual([
      "bastion.example.com:22/ssh",
      "tunnel.example.com:2222/ssh",
    ]);
    expect(targets[0]!.resources).toEqual([]);
  });
});

describe("describeCryptoHeldKeys", () => {
  const held = describeCryptoHeldKeys({
    sshKeys: [
      { id: "k1", name: "deploy", keyType: "ssh-ed25519", fingerprint: "SHA256:aaa" },
      { id: "k2", name: "old", keyType: null, fingerprint: null },
    ],
    hostKeys: [{ id: "h1", host: "vm.example.com", port: 22, fingerprint: "SHA256:bbb" }],
    tunnels: [{ id: "t1", sshHost: "jump.example.com", sshPort: 2222 }],
  });

  it("describes each key by what is stored in the clear, and nothing else", () => {
    expect(held.keys.map((k) => [k.store, k.id, k.usage, k.keyType ?? null])).toEqual([
      ["ssh-keys", "k1", "ssh-user-key", "ssh-ed25519"],
      ["ssh-keys", "k2", "ssh-user-key", null],
      ["trusted-ssh-hosts", "h1", "ssh-host-key", null],
      ["ssh-tunnels", "t1", "ssh-user-key", null],
    ]);
    for (const key of held.keys) expect(key.publicKey).toBeUndefined();
  });

  it("names the hosts the organisation connects to over SSH", () => {
    expect(held.sshHosts).toEqual([
      { host: "vm.example.com", port: 22 },
      { host: "jump.example.com", port: 2222 },
    ]);
  });
});
