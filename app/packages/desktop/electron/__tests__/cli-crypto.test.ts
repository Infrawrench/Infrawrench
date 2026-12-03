import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// `crypto` on effect/cli. The cloud half against fixtures; `scan` against a
// real directory on disk and `probe` against a server on loopback, since
// both exist to run on this machine. Nothing reaches a network beyond it.
vi.mock("electron", () => ({
  app: { getPath: () => "/tmp", getVersion: () => "9.9.9" },
  shell: { openExternal: vi.fn() },
  ipcMain: { handle: () => {} },
  safeStorage: { isEncryptionAvailable: () => false },
}));

vi.mock("../cloud-tokens", () => ({
  getAccessToken: vi.fn(async () => "tok"),
  forceRefreshAccessToken: vi.fn(async () => null),
  fetchCloudOrgs: vi.fn(async () => [{ id: "org_1", displayName: "Acme", role: "admin" }]),
  getAuthStatus: vi.fn(async () => ({ authenticated: true, email: "ada@example.com" })),
  clearStoredTokens: vi.fn(),
  createPkceChallenge: vi.fn(),
  buildAuthorizeUrl: vi.fn(),
  exchangeAuthorizationCode: vi.fn(),
  setTokenStoreReadOnly: vi.fn(),
}));

import { RawResponse, run, serveRoutes, useCliCapture } from "./cli-harness";

const out = useCliCapture();

const KEY = (n: number) => `ca1_${String(n).padStart(40, "0")}`;

const counts = {
  total: 3,
  byStatus: { vulnerable: 2, hybrid: 0, pq: 0, "not-affected": 0, unknown: 1 },
  byPriority: { "1": 1, "2": 2, "3": 0, "4": 0 },
  bySource: { infrastructure: 1, endpoint: 1, "held-key": 1 },
};

const SUMMARY = {
  counts,
  dismissedCount: 1,
  endpoints: {
    total: 2,
    byStatus: { vulnerable: 1, unknown: 0, hybrid: 1, pq: 0, unreachable: 0, "not-probed": 0 },
    discoveredOmitted: 0,
  },
  probingEnabled: true,
  timeline: {
    nist: {
      source: {
        name: "NIST IR 8547",
        title: "Transition to Post-Quantum Cryptography Standards",
        published: "2026-10-27",
        url: "https://example.test/ir8547",
        doi: "https://doi.org/10.6028/NIST.IR.8547",
      },
      deprecatedAfter: 2030,
      disallowedAfter: 2035,
      milestones: [],
    },
    usFederal: { source: {}, scope: "", milestones: [] },
    cnsa: { source: {}, scope: "", milestones: [] },
  },
  generatedAt: "2026-12-01T00:00:00.000Z",
};

const asset = (n: number, over: Record<string, unknown>) => ({
  key: KEY(n),
  label: "RSA-2048",
  source: "infrastructure",
  location: {
    kind: "resource",
    pluginId: "aws",
    accountId: "a1",
    resourceTypeId: "kms-key",
    resourceId: `r${n}`,
    field: "keySpec",
    displayName: "billing-signing",
  },
  algorithm: "RSA",
  keySize: 2048,
  usage: "stored-key",
  status: "vulnerable",
  priority: 2,
  confidence: "confirmed",
  ruleId: "infrastructure.stored-key",
  detail: {},
  ...over,
});

const ASSETS = {
  assets: [
    asset(1, {
      label: "X25519",
      source: "endpoint",
      usage: "key-exchange",
      priority: 1,
      location: { kind: "endpoint", host: "api.example.com", port: 443, protocol: "tls" },
    }),
    asset(2, {}),
    asset(3, {
      source: "held-key",
      status: "unknown",
      location: { kind: "held-key", store: "trusted-ssh-hosts", id: "h1", label: "bastion" },
    }),
    // A status and a location kind a newer server added render rather than fail.
    asset(4, { status: "retired", location: { kind: "hsm-slot", slot: 3 } }),
  ],
  totalCount: 4,
  counts,
  generatedAt: "2026-12-01T00:00:00.000Z",
};

const endpoint = (over: Record<string, unknown>) => ({
  id: "e1",
  host: "api.example.com",
  port: 443,
  protocol: "tls",
  origin: "discovered",
  enabled: true,
  resource: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  createdBy: null,
  status: "hybrid",
  latestProbe: {
    checkedAt: "2026-12-01T00:00:00.000Z",
    tlsVersion: "TLSv1.3",
    negotiatedGroup: "X25519MLKEM768",
    hybridSupported: "yes",
    pqOnlySupported: false,
    certificate: null,
    ssh: null,
    errorClass: null,
  },
  ...over,
});

const ENDPOINTS = {
  endpoints: [
    endpoint({}),
    endpoint({
      id: "e2",
      host: "git.example.com",
      port: 22,
      protocol: "ssh",
      origin: "manual",
      status: "unreachable",
      latestProbe: {
        checkedAt: "2026-12-01T00:00:00.000Z",
        tlsVersion: null,
        negotiatedGroup: null,
        hybridSupported: null,
        pqOnlySupported: null,
        certificate: null,
        ssh: null,
        errorClass: "blocked-address",
      },
    }),
    endpoint({ id: "e3", host: "git.example.com", port: 2222, protocol: "ssh", origin: "manual" }),
  ],
  probingEnabled: false,
  discoveredOmitted: 4,
  limits: {
    manualPerOrganization: 100,
    discoveredPerOrganization: 500,
    probeIntervalHours: 24,
    probeNowCooldownSeconds: 60,
  },
};

describe("the probe driver", () => {
  it("is server-core's, byte for byte", () => {
    // The desktop cannot depend on server-core, so the CLI carries a copy of
    // the Node sockets of an endpoint probe. A fix to one is a fix to both.
    const copy = readFileSync(path.join(__dirname, "../cli/crypto/probe-driver.ts"));
    const original = readFileSync(
      path.join(__dirname, "../../../server-core/src/crypto/probe/driver.ts"),
    );
    expect(copy.equals(original)).toBe(true);
  });
});

describe("crypto (the cloud inventory)", () => {
  it("lists assets most urgent first under the summary", async () => {
    serveRoutes(out, { "GET /crypto": SUMMARY, "GET /crypto/assets?limit=100": ASSETS });
    expect(await run("crypto")).toBe(0);
    expect(out.stdout).toContain("Acme · 3 assets  2 vulnerable · 1 unknown");
    expect(out.stdout).toContain("NIST IR 8547");
    expect(out.stdout).toContain("deprecated after 2030 and disallowed after 2035");
    expect(out.stdout).toContain("api.example.com:443 tls");
    expect(out.stdout).toContain("billing-signing aws kms-key · keySpec");
    expect(out.stdout).toContain("bastion trusted-ssh-hosts");
    expect(out.stdout).toContain(KEY(2));
    // Unknown enum values from a newer server.
    expect(out.stdout).toContain("retired");
    expect(out.stdout).toContain("hsm-slot");
    expect(out.stdout).toContain("1 asset dismissed as accepted");
  });

  it("sends the filters to the server as typed", async () => {
    const path =
      "GET /crypto/assets?status=vulnerable&priority=1&source=endpoint&dismissed=true&limit=5";
    serveRoutes(out, { "GET /crypto": SUMMARY, [path]: { ...ASSETS, assets: [], totalCount: 0 } });
    expect(
      await run(
        "crypto",
        "--status",
        "vulnerable",
        "--priority",
        "1",
        "--source",
        "endpoint",
        "--dismissed",
        "--limit",
        "5",
      ),
    ).toBe(0);
    expect(out.requests).toContain(path);
    expect(out.stdout).toContain("No dismissed assets match.");
  });

  it("refuses a priority outside 1 to 4", async () => {
    serveRoutes(out, {});
    expect(await run("crypto", "--priority", "7")).toBe(2);
    expect(out.stderr).toContain("--priority must be a whole number from 1 to 4");
    expect(out.requests).toEqual([]);
  });

  it("prints the raw bodies under --json", async () => {
    serveRoutes(out, { "GET /crypto": SUMMARY, "GET /crypto/assets?limit=100": ASSETS });
    expect(await run("crypto", "--json")).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({ org: "org_1", summary: SUMMARY, ...ASSETS });
  });

  it("says the inventory is the cloud's under --local", async () => {
    serveRoutes(out, {});
    expect(await run("crypto", "--local")).toBe(1);
    expect(out.stderr).toContain("lives in Infrawrench Cloud");
    expect(out.requests).toEqual([]);
  });

  it("summarises the counts and the endpoints", async () => {
    serveRoutes(out, { "GET /crypto": SUMMARY });
    expect(await run("crypto", "summary")).toBe(0);
    expect(out.stdout).toContain("2 vulnerable · 1 unknown");
    expect(out.stdout).toContain("1 P1 · 2 P2");
    expect(out.stdout).toContain("1 infrastructure · 1 endpoint · 1 held-key");
    expect(out.stdout).toMatch(/endpoints\s+2 {2}1 vulnerable/);
    expect(out.stdout).toMatch(/probing\s+on/);

    out.stdout = "";
    expect(await run("crypto", "summary", "--json")).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({ org: "org_1", ...SUMMARY });
  });

  it("passes the CBOM through to stdout, or writes it to --out", async () => {
    const document = '{"bomFormat":"CycloneDX","specVersion":"1.7","components":[]}\n';
    serveRoutes(out, {
      "GET /crypto/cbom": new RawResponse(200, document, {
        "content-type": "application/vnd.cyclonedx+json",
      }),
    });
    expect(await run("crypto", "cbom")).toBe(0);
    expect(out.stdout).toBe(document);

    const dir = mkdtempSync(path.join(os.tmpdir(), "iw-cbom-"));
    try {
      const file = path.join(dir, "org.cdx.json");
      out.stdout = "";
      expect(await run("crypto", "cbom", "--out", file)).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(document);
      expect(out.stdout).toContain(`Wrote ${file}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("dismisses an asset with its reason, and restores it", async () => {
    const dismissal = {
      assetKey: KEY(2),
      dismissedAt: "2026-12-01T00:00:00.000Z",
      dismissedBy: "Ada",
      reason: "retiring",
    };
    const fetchMock = vi.fn(async (_input: string, init?: RequestInit) => {
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      return new Response(JSON.stringify(dismissal), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    expect(await run("crypto", "dismiss", KEY(2), "--reason", "retiring")).toBe(0);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toMatch(/\/api\/org\/org_1\/crypto\/dismissals$/);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ assetKey: KEY(2), reason: "retiring" });
    expect(out.stdout).toContain(`Dismissed ${KEY(2)}`);

    out.stdout = "";
    expect(await run("crypto", "restore", KEY(2), "--json")).toBe(0);
    const [restoreUrl, restoreInit] = fetchMock.mock.calls[1]!;
    expect(restoreUrl).toMatch(new RegExp(`/crypto/dismissals\\?assetKey=${KEY(2)}$`));
    expect(restoreInit?.method).toBe("DELETE");
    expect(JSON.parse(out.stdout)).toEqual({ org: "org_1", restored: { assetKey: KEY(2) } });
  });

  it("prints the server's refusal of a key that is not one", async () => {
    serveRoutes(out, {
      "POST /crypto/dismissals": new RawResponse(400, '{"error":"assetKey is not an asset key"}'),
    });
    expect(await run("crypto", "dismiss", "nope")).toBe(1);
    expect(out.stderr).toContain("assetKey is not an asset key");
  });
});

describe("crypto endpoints", () => {
  it("lists what is probed and what each last negotiated", async () => {
    serveRoutes(out, { "GET /crypto/endpoints": ENDPOINTS });
    expect(await run("crypto", "endpoints")).toBe(0);
    expect(out.stdout).toContain("Acme · 3 endpoints  probing is off");
    expect(out.stdout).toContain("api.example.com:443");
    expect(out.stdout).toContain("TLSv1.3 · X25519MLKEM768 · hybrid: yes");
    expect(out.stdout).toContain("blocked-address");
    expect(out.stdout).toContain("4 more discovered endpoints are past the cap");

    out.stdout = "";
    expect(await run("crypto", "endpoints", "--json")).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({ org: "org_1", ...ENDPOINTS });
  });

  it("adds an endpoint", async () => {
    const created = endpoint({ id: "e9", host: "db.internal", port: 2222, protocol: "ssh" });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(created), { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await run("crypto", "endpoints", "add", "db.internal", "--ssh", "--port", "2222")).toBe(
      0,
    );
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      host: "db.internal",
      port: 2222,
      protocol: "ssh",
    });
    expect(out.stdout).toContain("Added db.internal:2222");
  });

  it("removes one by host:port, and asks which when a host is ambiguous", async () => {
    serveRoutes(out, {
      "GET /crypto/endpoints": ENDPOINTS,
      "DELETE /crypto/endpoints/e3": new RawResponse(204, ""),
    });
    expect(await run("crypto", "endpoints", "remove", "git.example.com")).toBe(1);
    expect(out.stderr).toContain("matches several endpoints");
    expect(out.stderr).toContain("e2  git.example.com:22 ssh");
    expect(out.requests).not.toContain("DELETE /crypto/endpoints/e3");

    expect(await run("crypto", "endpoints", "remove", "git.example.com:2222", "--json")).toBe(0);
    expect(out.requests).toContain("DELETE /crypto/endpoints/e3");
    expect(JSON.parse(out.stdout)).toEqual({
      org: "org_1",
      removed: { id: "e3", host: "git.example.com", port: 2222, protocol: "ssh" },
    });

    expect(await run("crypto", "endpoints", "remove", "nothing.example.com")).toBe(1);
    expect(out.stderr).toContain('No endpoint matches "nothing.example.com"');
  });
});

describe("crypto scan", () => {
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(path.join(os.tmpdir(), "iw-crypto-scan-"));
    mkdirSync(path.join(root, "src"));
    mkdirSync(path.join(root, "server"));
    mkdirSync(path.join(root, "node_modules", "left-pad"), { recursive: true });
    writeFileSync(
      path.join(root, "src", "keys.ts"),
      'import { createECDH } from "node:crypto";\nconst ecdh = createECDH("prime256v1");\n',
    );
    writeFileSync(
      path.join(root, "server", "kem.go"),
      'package main\nimport "crypto/mlkem"\nvar dk, _ = mlkem.GenerateKey768()\n',
    );
    // A dependency's code is not the repository's.
    writeFileSync(
      path.join(root, "node_modules", "left-pad", "index.js"),
      'const { createECDH } = require("node:crypto");\ncreateECDH("prime256v1");\n',
    );
    // Over the 1 MiB file cap: reported, never read.
    writeFileSync(path.join(root, "src", "bundle.ts"), "x".repeat(1_100_000));
    writeFileSync(path.join(root, "logo.png"), "not really a picture");
    symlinkSync(path.join(root, "src", "keys.ts"), path.join(root, "link.ts"));
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("prints findings grouped by status with path:line, and what it did not read", async () => {
    expect(await run("crypto", "scan", root)).toBe(0);
    expect(out.stdout).toContain("2 files scanned");
    expect(out.stdout).toMatch(/vulnerable · 1\n/);
    expect(out.stdout).toContain("src/keys.ts:2");
    expect(out.stdout).toContain("server/kem.go:3");
    // The vulnerable group comes before the post-quantum one.
    expect(out.stdout.indexOf("src/keys.ts:2")).toBeLessThan(out.stdout.indexOf("server/kem.go:3"));
    expect(out.stdout).not.toContain("left-pad");
    expect(out.stdout).toContain("1 too-large");
    expect(out.stdout).toContain("1 unsupported");
    expect(out.stdout).toContain("1 dependency or build directory");
    expect(out.stdout).toContain("1 symbolic link");
    expect(out.stdout).toContain("Caps hit: file-size");
    expect(out.stdout).toContain("nothing was uploaded");
  });

  it("prints the scan result under --json", async () => {
    expect(await run("crypto", "scan", root, "--json")).toBe(0);
    const json = JSON.parse(out.stdout);
    expect(json.root).toBe(root);
    expect(json.filesScanned).toBe(2);
    expect(
      json.assets.map((a: { location: { path: string; line: number }; status: string }) => [
        a.location.path,
        a.location.line,
        a.status,
      ]),
    ).toEqual([
      ["server/kem.go", 3, "pq"],
      ["src/keys.ts", 2, "vulnerable"],
    ]);
    expect(json.skipped).toEqual([{ path: "src/bundle.ts", reason: "too-large" }]);
    expect(json.skippedCounts).toMatchObject({ "too-large": 1, unsupported: 1 });
    expect(json.capsHit).toEqual(["file-size"]);
    expect(json.walk).toEqual({
      directoriesSkipped: 1,
      symlinksSkipped: 1,
      unreadable: 0,
      entryCapHit: false,
    });
    expect(json.counts.byStatus).toMatchObject({ vulnerable: 1, pq: 1 });
    expect(typeof json.scannerVersion).toBe("string");
  });

  it("scans one file when given one", async () => {
    expect(await run("crypto", "scan", path.join(root, "src", "keys.ts"), "--json")).toBe(0);
    const json = JSON.parse(out.stdout);
    expect(json.assets).toHaveLength(1);
    expect(json.assets[0].location.path).toBe("keys.ts");
  });

  it("writes a CycloneDX CBOM with --cbom", async () => {
    const file = path.join(root, "cbom.cdx.json");
    expect(await run("crypto", "scan", path.join(root, "src"), "--cbom", file)).toBe(0);
    const bom = JSON.parse(readFileSync(file, "utf8"));
    rmSync(file);
    expect(bom.bomFormat).toBe("CycloneDX");
    expect(bom.specVersion).toBe("1.7");
    expect(bom.metadata.component.name).toBe("src");
    expect(bom.components.length).toBeGreaterThan(0);
    expect(out.stdout).toContain(`Wrote ${file}`);
  });

  it("exits 1 with --fail-on when a finding has that status, and 0 when none does", async () => {
    expect(await run("crypto", "scan", root, "--fail-on", "vulnerable")).toBe(1);
    expect(out.stderr).toContain("1 asset with status vulnerable (--fail-on).");
    // The findings are still printed: the exit code is what CI reads.
    expect(out.stdout).toContain("src/keys.ts:2");

    out.stderr = "";
    expect(await run("crypto", "scan", path.join(root, "server"), "--fail-on", "vulnerable")).toBe(
      0,
    );
    expect(out.stderr).toBe("");
    expect(await run("crypto", "scan", root, "--fail-on", "unknown,hybrid")).toBe(0);
  });

  it("refuses a --fail-on that names no status, and a path that is not there", async () => {
    expect(await run("crypto", "scan", root, "--fail-on", "bad")).toBe(2);
    expect(out.stderr).toContain("--fail-on takes one or more of vulnerable, unknown");

    out.stderr = "";
    expect(await run("crypto", "scan", path.join(root, "missing"))).toBe(1);
    expect(out.stderr).toContain("Cannot scan");
  });
});

describe("crypto probe", () => {
  const servers: net.Server[] = [];
  const sockets = new Set<net.Socket>();

  function listen(server: net.Server): Promise<number> {
    servers.push(server);
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      socket.on("error", () => {});
    });
    return new Promise((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
    );
  }

  afterEach(async () => {
    for (const socket of sockets) socket.destroy();
    await Promise.all(
      servers.splice(0).map((s) => new Promise((done) => s.close(() => done(null)))),
    );
  });

  /** uint32 length + names, as a KEXINIT name-list. */
  function nameList(names: string[]): Buffer {
    const body = Buffer.from(names.join(","));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    return Buffer.concat([length, body]);
  }

  function kexInit(kex: string[], hostKeys: string[]): Buffer {
    const payload = Buffer.concat([
      Buffer.from([20]),
      Buffer.alloc(16, 0x5a),
      nameList(kex),
      nameList(hostKeys),
      ...Array.from({ length: 6 }, () => nameList(["none"])),
      nameList([]),
      nameList([]),
      Buffer.from([0, 0, 0, 0, 0]),
    ]);
    const padding = 16 - ((payload.length + 5) % 8);
    const header = Buffer.alloc(5);
    header.writeUInt32BE(payload.length + padding + 1);
    header[4] = padding;
    return Buffer.concat([header, payload, Buffer.alloc(padding)]);
  }

  const sshServer = (kex: string[], hostKeys: string[]) =>
    listen(
      net.createServer((socket) => {
        socket.write("SSH-2.0-OpenSSH_10.2\r\n");
        socket.write(kexInit(kex, hostKeys));
      }),
    );

  it("probes an SSH server on loopback, which the cloud prober refuses", async () => {
    const port = await sshServer(
      ["mlkem768x25519-sha256", "curve25519-sha256"],
      ["ssh-ed25519", "rsa-sha2-512"],
    );
    expect(await run("crypto", "probe", `127.0.0.1:${port}`, "--ssh")).toBe(0);
    expect(out.stdout).toContain(`127.0.0.1:${port} ssh  hybrid`);
    expect(out.stdout).toContain("SSH-2.0-OpenSSH_10.2");
    expect(out.stdout).toContain("mlkem768x25519-sha256, curve25519-sha256");
    expect(out.stdout).toMatch(/hybrid key exchange\s+yes/);
    expect(out.stdout).toContain("Probed from this machine");
  });

  it("prints the result, its status and its assets under --json", async () => {
    const port = await sshServer(["curve25519-sha256"], ["ssh-rsa"]);
    expect(await run("crypto", "probe", `ssh://127.0.0.1:${port}`, "--json")).toBe(0);
    const json = JSON.parse(out.stdout);
    expect(json.target).toEqual({ host: "127.0.0.1", port, protocol: "ssh" });
    expect(json.status).toBe("vulnerable");
    expect(json.result).toMatchObject({
      protocol: "ssh",
      hybridSupported: "no",
      ssh: { kexAlgorithms: ["curve25519-sha256"], hostKeyAlgorithms: ["ssh-rsa"] },
    });
    expect(typeof json.result.checkedAt).toBe("string");
    expect(json.assets.length).toBeGreaterThan(0);
    expect(json.assets.every((a: { source: string }) => a.source === "endpoint")).toBe(true);
  });

  it("exits 1 when nothing answers, and says that is not an answer", async () => {
    // A port that was just closed: the connection is refused.
    const port = await listen(net.createServer());
    await new Promise((done) => servers.pop()!.close(() => done(null)));
    expect(await run("crypto", "probe", `127.0.0.1:${port}`, "--timeout", "2")).toBe(1);
    expect(out.stdout).toContain("unreachable");
    expect(out.stdout).toContain("nothing accepted the connection");
    expect(out.stdout).toContain("says nothing about its cryptography");
  });

  it("says what is not TLS when asked for TLS", async () => {
    const port = await sshServer(["curve25519-sha256"], ["ssh-ed25519"]);
    expect(await run("crypto", "probe", `127.0.0.1:${port}`, "--timeout", "2", "--json")).toBe(1);
    const json = JSON.parse(out.stdout);
    expect(json.status).toBe("unreachable");
    expect(json.result.errorClass).toBe("not-tls");
    expect(json.assets).toEqual([]);
  });

  it("refuses a target that is not an endpoint", async () => {
    expect(await run("crypto", "probe", "http://example.com")).toBe(2);
    expect(out.stderr).toContain("is not an endpoint to probe");
    expect(await run("crypto", "probe", "*.example.com")).toBe(2);
  });
});
