import net from "node:net";
import tls from "node:tls";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SSH_PROBE_IDENTIFICATION } from "@infrawrench/client-core";
import { resetEgressPolicyForTests } from "../../../egress-guard";
import { classifyProbeError, type NodeProbeSockets } from "../driver";
import { createCryptoEndpointProbe, probeCryptoEndpoint } from "../index";
import { selfSignedEc, selfSignedRsa } from "./self-signed";

/** ML-KEM groups need OpenSSL 3.5: Node 22.20+, 24.5+. Older runtimes skip the hybrid servers. */
const HAS_MLKEM = (() => {
  try {
    tls.createSecureContext({ ecdhCurve: "X25519MLKEM768:MLKEM1024" });
    return true;
  } catch {
    return false;
  }
})();

const servers: net.Server[] = [];
const openSockets = new Set<net.Socket>();

function listen(server: net.Server): Promise<number> {
  servers.push(server);
  server.on("connection", (socket) => {
    openSockets.add(socket);
    socket.on("close", () => openSockets.delete(socket));
    socket.on("error", () => {});
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );
}

function tlsServer(options: tls.TlsOptions): Promise<number> {
  const server = tls.createServer(options);
  server.on("tlsClientError", () => {});
  return listen(server);
}

afterEach(async () => {
  for (const socket of openSockets) socket.destroy();
  await Promise.all(servers.splice(0).map((s) => new Promise((done) => s.close(() => done(null)))));
});

/** What tests change: loopback is reachable. Everything else is production's. */
const LOOPBACK: Partial<NodeProbeSockets> = {
  resolveAddress: async (host) => ({
    ok: true,
    address: host === "probe.test" ? "127.0.0.1" : host,
  }),
  checkAddress: () => true,
};
const probe = createCryptoEndpointProbe(LOOPBACK);
/** The same probe on a runtime whose TLS library has no ML-KEM group. */
const probeWithoutMlkem = createCryptoEndpointProbe({
  ...LOOPBACK,
  createSecureContext: ({ ecdhCurve }) => {
    if (/MLKEM/i.test(ecdhCurve)) {
      throw Object.assign(new Error("unknown group"), { code: "ERR_CRYPTO_OPERATION_FAILED" });
    }
    return tls.createSecureContext({ ecdhCurve });
  },
});

let ec: { key: string; cert: string };
let rsa: { key: string; cert: string };
beforeAll(() => {
  ec = selfSignedEc();
  rsa = selfSignedRsa();
});

describe("probeCryptoEndpoint over TLS, against local servers", () => {
  it.skipIf(!HAS_MLKEM)("finds hybrid key exchange and reads the certificate's key", async () => {
    const names: (string | false)[] = [];
    const port = await tlsServer({
      ...ec,
      ecdhCurve: "X25519MLKEM768:X25519",
      SNICallback: (name, done) => {
        names.push(name);
        done(null);
      },
    });
    const result = await probe({ host: "probe.test", port, protocol: "tls" });
    expect(result).toEqual({
      protocol: "tls",
      checkedAt: expect.any(Date),
      tlsVersion: "TLSv1.3",
      negotiatedGroup: "X25519MLKEM768",
      hybridSupported: "yes",
      pqOnlySupported: false,
      certificate: { algorithm: "ECDSA", keySize: 256, curve: "P-256" },
    });
    // The name went out as SNI on every handshake while the socket dialled the resolved address.
    expect(names.length).toBeGreaterThanOrEqual(2);
    expect(new Set(names)).toEqual(new Set(["probe.test"]));
  });

  it.skipIf(!HAS_MLKEM)("reports no for a classical-only TLS 1.3 server", async () => {
    const port = await tlsServer({ ...rsa, ecdhCurve: "X25519:P-256" });
    expect(await probe({ host: "127.0.0.1", port, protocol: "tls" })).toEqual({
      protocol: "tls",
      checkedAt: expect.any(Date),
      tlsVersion: "TLSv1.3",
      negotiatedGroup: "x25519",
      hybridSupported: "no",
      pqOnlySupported: false,
      certificate: { algorithm: "RSA", keySize: 2048 },
    });
  });

  it.skipIf(!HAS_MLKEM)(
    "finds a sibling hybrid when the recommended one is not offered",
    async () => {
      const port = await tlsServer({ ...ec, ecdhCurve: "SecP384r1MLKEM1024:P-384" });
      expect(await probe({ host: "127.0.0.1", port, protocol: "tls" })).toMatchObject({
        tlsVersion: "TLSv1.3",
        hybridSupported: "yes",
        pqOnlySupported: false,
      });
    },
  );

  it.skipIf(!HAS_MLKEM)("finds pure ML-KEM", async () => {
    const port = await tlsServer({ ...ec, ecdhCurve: "MLKEM1024:X25519" });
    expect(await probe({ host: "127.0.0.1", port, protocol: "tls" })).toMatchObject({
      tlsVersion: "TLSv1.3",
      hybridSupported: "no",
      pqOnlySupported: true,
    });
  });

  it("answers no for a TLS 1.2 server without asking again", async () => {
    let connections = 0;
    const port = await tlsServer({ ...ec, maxVersion: "TLSv1.2", ecdhCurve: "P-256" });
    servers.at(-1)!.on("connection", () => connections++);
    expect(await probe({ host: "127.0.0.1", port, protocol: "tls" })).toEqual({
      protocol: "tls",
      checkedAt: expect.any(Date),
      tlsVersion: "TLSv1.2",
      negotiatedGroup: "secp256r1",
      hybridSupported: "no",
      pqOnlySupported: false,
      certificate: { algorithm: "ECDSA", keySize: 256, curve: "P-256" },
    });
    expect(connections).toBe(1);
  });

  it.skipIf(!HAS_MLKEM)(
    "by hand, on a runtime without ML-KEM: a retry request is a yes",
    async () => {
      const port = await tlsServer({ ...ec, ecdhCurve: "X25519MLKEM768:X25519" });
      const result = await probeWithoutMlkem({ host: "probe.test", port, protocol: "tls" });
      expect(result).toMatchObject({
        tlsVersion: "TLSv1.3",
        hybridSupported: "yes",
        pqOnlySupported: false,
      });
      expect(result.errorClass).toBeUndefined();
    },
  );

  it("by hand, on a runtime without ML-KEM: a refusal from a server that retries is a no", async () => {
    const port = await tlsServer({ ...ec, ecdhCurve: "X25519:P-256" });
    const result = await probeWithoutMlkem({ host: "probe.test", port, protocol: "tls" });
    expect(result).toEqual({
      protocol: "tls",
      checkedAt: expect.any(Date),
      tlsVersion: "TLSv1.3",
      negotiatedGroup: "x25519",
      hybridSupported: "no",
      pqOnlySupported: false,
      certificate: { algorithm: "ECDSA", keySize: 256, curve: "P-256" },
    });
  });

  it("classes a server that is not TLS, a closed port and a silent one", async () => {
    const http = await listen(
      net.createServer((socket) => {
        socket.once("data", () => socket.end("HTTP/1.1 400 Bad Request\r\n\r\n"));
      }),
    );
    expect(await probe({ host: "127.0.0.1", port: http, protocol: "tls" })).toEqual({
      protocol: "tls",
      checkedAt: expect.any(Date),
      hybridSupported: null,
      pqOnlySupported: null,
      errorClass: "not-tls",
    });

    const closed = await listen(net.createServer());
    await new Promise((done) => servers.pop()!.close(done));
    expect(await probe({ host: "127.0.0.1", port: closed, protocol: "tls" })).toMatchObject({
      errorClass: "refused",
    });

    const silent = await listen(net.createServer(() => {}));
    const started = Date.now();
    expect(
      await probe({ host: "127.0.0.1", port: silent, protocol: "tls" }, { timeoutMs: 300 }),
    ).toMatchObject({ errorClass: "timeout", hybridSupported: null });
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it("reports an alert on the first handshake", async () => {
    // A server that takes no cipher suite the probe's TLS library offers.
    const port = await tlsServer({
      ...ec,
      maxVersion: "TLSv1.2",
      ciphers: "ECDHE-RSA-AES128-GCM-SHA256",
    });
    expect(await probe({ host: "127.0.0.1", port, protocol: "tls" })).toMatchObject({
      errorClass: "tls-alert",
      hybridSupported: null,
    });
  });

  it("sends nothing over a connection once its handshake is done", async () => {
    let received = 0;
    const server = tls.createServer(
      { ...ec, maxVersion: "TLSv1.2", ecdhCurve: "P-256" },
      (socket) => {
        socket.on("data", (chunk) => (received += chunk.length));
        socket.on("error", () => {});
      },
    );
    const port = await listen(server);
    await probe({ host: "127.0.0.1", port, protocol: "tls" });
    await new Promise((done) => setTimeout(done, 50));
    expect(received).toBe(0);
    expect(openSockets.size).toBe(0);
  });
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

describe("probeCryptoEndpoint over SSH, against a local server", () => {
  it("reads the banner and the KEXINIT, and sends only its own identification", async () => {
    const received: Buffer[] = [];
    let closedByClient = false;
    const port = await listen(
      net.createServer((socket) => {
        socket.on("data", (chunk) => received.push(chunk));
        socket.on("close", () => (closedByClient = true));
        socket.write("SSH-2.0-OpenSSH_10.2\r\n");
        // In two pieces, as a slow server would.
        const packet = kexInit(
          ["mlkem768x25519-sha256", "curve25519-sha256", "ext-info-s"],
          ["ssh-ed25519", "rsa-sha2-512"],
        );
        socket.write(packet.subarray(0, 40));
        setTimeout(() => socket.write(packet.subarray(40)), 30);
      }),
    );
    expect(await probe({ host: "127.0.0.1", port, protocol: "ssh" })).toEqual({
      protocol: "ssh",
      checkedAt: expect.any(Date),
      hybridSupported: "yes",
      pqOnlySupported: false,
      ssh: {
        banner: "SSH-2.0-OpenSSH_10.2",
        kexAlgorithms: ["mlkem768x25519-sha256", "curve25519-sha256", "ext-info-s"],
        hostKeyAlgorithms: ["ssh-ed25519", "rsa-sha2-512"],
      },
    });
    await vi.waitFor(() => expect(closedByClient).toBe(true));
    // No KEXINIT of its own, no key exchange, no authentication.
    expect(Buffer.concat(received).toString("latin1")).toBe(SSH_PROBE_IDENTIFICATION);
  });

  it("reports no for a classical-only server", async () => {
    const port = await listen(
      net.createServer((socket) => {
        socket.write("SSH-2.0-dropbear_2022.83\r\n");
        socket.write(kexInit(["curve25519-sha256", "diffie-hellman-group14-sha256"], ["ssh-rsa"]));
      }),
    );
    expect(await probe({ host: "127.0.0.1", port, protocol: "ssh" })).toMatchObject({
      hybridSupported: "no",
      pqOnlySupported: false,
      ssh: { banner: "SSH-2.0-dropbear_2022.83", hostKeyAlgorithms: ["ssh-rsa"] },
    });
  });

  it("classes what is not SSH, a banner with nothing after it, and a flood", async () => {
    const http = await listen(
      net.createServer((socket) => socket.end("HTTP/1.1 400 Bad Request\r\n\r\n")),
    );
    const notSsh = await probe({ host: "127.0.0.1", port: http, protocol: "ssh" });
    expect(notSsh).toMatchObject({ errorClass: "not-ssh", hybridSupported: null });
    expect(notSsh.ssh).toBeUndefined();

    const bannerOnly = await listen(
      net.createServer((socket) => socket.write("SSH-2.0-Quiet\r\n")),
    );
    expect(
      await probe({ host: "127.0.0.1", port: bannerOnly, protocol: "ssh" }, { timeoutMs: 300 }),
    ).toMatchObject({
      errorClass: "timeout",
      ssh: { banner: "SSH-2.0-Quiet", kexAlgorithms: [], hostKeyAlgorithms: [] },
    });

    // A megabyte of preamble: the probe stops reading at its cap and hangs up.
    const flood = await listen(
      net.createServer((socket) => {
        socket.on("error", () => {});
        socket.write(Buffer.alloc(1_000_000, "a\n"));
      }),
    );
    expect(await probe({ host: "127.0.0.1", port: flood, protocol: "ssh" })).toMatchObject({
      errorClass: "not-ssh",
    });
  });
});

describe("the egress guard", () => {
  afterAll(() => resetEgressPolicyForTests());

  it("production refuses loopback, private, link-local and metadata addresses before connecting", async () => {
    vi.stubEnv("EGRESS_ALLOW_PRIVATE_NETWORKS", "");
    vi.stubEnv("EGRESS_BLOCKED_CIDRS", "");
    resetEgressPolicyForTests();
    // A real listener on loopback: production must not reach it.
    let connections = 0;
    const port = await listen(net.createServer(() => connections++));
    const hosts = [
      "127.0.0.1",
      "localhost",
      "[::1]",
      "::ffff:127.0.0.1",
      "0.0.0.0",
      "10.0.0.5",
      "172.16.3.4",
      "192.168.1.1",
      "100.64.0.1",
      "169.254.169.254",
      "fd00:ec2::254",
      "fe80::1",
    ];
    for (const host of hosts) {
      for (const protocol of ["tls", "ssh"] as const) {
        const result = await probeCryptoEndpoint({ host, port, protocol }, { timeoutMs: 2_000 });
        expect([host, protocol, result]).toEqual([
          host,
          protocol,
          {
            protocol,
            checkedAt: expect.any(Date),
            hybridSupported: null,
            pqOnlySupported: null,
            errorClass: "blocked-address",
          },
        ]);
      }
    }
    expect(connections).toBe(0);
    vi.unstubAllEnvs();
  });

  it("checks the address a socket actually reached, and writes nothing if it is refused", async () => {
    let received = 0;
    const port = await listen(
      net.createServer((socket) => socket.on("data", (chunk) => (received += chunk.length))),
    );
    const reached: string[] = [];
    // The resolver was fooled (or the name moved); the connected address is what counts.
    const fooled = createCryptoEndpointProbe({
      resolveAddress: async () => ({ ok: true, address: "127.0.0.1" }),
      checkAddress: (address) => {
        reached.push(address);
        return false;
      },
    });
    for (const protocol of ["tls", "ssh"] as const) {
      expect(await fooled({ host: "rebind.test", port, protocol })).toMatchObject({
        errorClass: "blocked-address",
      });
    }
    await new Promise((done) => setTimeout(done, 50));
    expect(reached).toEqual(["127.0.0.1", "127.0.0.1"]);
    expect(received).toBe(0);
  });

  it("dials the address the guard cleared, not the name", async () => {
    const dialled: string[] = [];
    const port = await listen(net.createServer((socket) => socket.end("SSH-1.5-old\r\n")));
    const pinned = createCryptoEndpointProbe({
      ...LOOPBACK,
      connectTcp: (options) => {
        dialled.push(options.host);
        return net.connect(options);
      },
    });
    await pinned({ host: "probe.test", port, protocol: "ssh" });
    expect(dialled).toEqual(["127.0.0.1"]);
  });

  it("gives an unresolvable name the class dns and no message", async () => {
    const result = await probeCryptoEndpoint({
      host: "does-not-exist.invalid",
      port: 443,
      protocol: "tls",
    });
    expect(result.errorClass).toBe("dns");
    expect(JSON.stringify(result)).not.toContain("invalid");
  });
});

describe("classifyProbeError", () => {
  it("reads the code and never the message", () => {
    const coded = (code: string) => Object.assign(new Error("connect 10.1.2.3:443"), { code });
    expect(classifyProbeError(coded("ECONNREFUSED"))).toBe("refused");
    expect(classifyProbeError(coded("ETIMEDOUT"))).toBe("timeout");
    expect(classifyProbeError(coded("ENOTFOUND"))).toBe("dns");
    expect(classifyProbeError(coded("ERR_CRYPTO_OPERATION_FAILED"))).toBe("unsupported");
    expect(classifyProbeError(coded("ERR_SSL_SSL/TLS_ALERT_HANDSHAKE_FAILURE"))).toBe("tls-alert");
    expect(classifyProbeError(coded("ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE"))).toBe("tls-alert");
    expect(classifyProbeError(coded("ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION"))).toBe("tls-alert");
    expect(classifyProbeError(coded("ERR_SSL_WRONG_VERSION_NUMBER"))).toBe("not-tls");
    expect(classifyProbeError(coded("ERR_SSL_PACKET_LENGTH_TOO_LONG"))).toBe("not-tls");
    expect(classifyProbeError(coded("ERR_SSL_UNSUPPORTED_PROTOCOL"))).toBe("other");
    expect(classifyProbeError(coded("ECONNRESET"))).toBe("other");
    expect(classifyProbeError(new Error("ECONNREFUSED in the message only"))).toBe("other");
    expect(classifyProbeError("ECONNREFUSED")).toBe("other");
    expect(classifyProbeError(null)).toBe("other");
  });
});
