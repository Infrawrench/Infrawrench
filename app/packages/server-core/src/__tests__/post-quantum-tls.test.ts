import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { afterAll, describe, expect, it } from "vitest";
import {
  POST_QUANTUM_TLS_GROUPS,
  preferPostQuantumTls,
  tlsSupportsGroups,
} from "../runtime/post-quantum-tls";

const supported = tlsSupportsGroups(POST_QUANTUM_TLS_GROUPS);

/** A throwaway self-signed certificate, or null where there is no `openssl` to make one. */
function selfSigned(): { key: string; cert: string; cleanup: () => void } | null {
  const dir = mkdtempSync(join(tmpdir(), "pq-tls-"));
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-keyout",
        join(dir, "key.pem"),
        "-out",
        join(dir, "cert.pem"),
      ],
      { stdio: "ignore" },
    );
    return {
      key: readFileSync(join(dir, "key.pem"), "utf8"),
      cert: readFileSync(join(dir, "cert.pem"), "utf8"),
      cleanup,
    };
  } catch {
    cleanup();
    return null;
  }
}

const pair = supported ? selfSigned() : null;
afterAll(() => pair?.cleanup());

/** The group a default-configured client agrees with a server offering only `serverGroups`. */
async function negotiated(serverGroups: string): Promise<string | undefined> {
  if (!pair) throw new Error("no certificate");
  const server = tls.createServer({ key: pair.key, cert: pair.cert, ecdhCurve: serverGroups });
  server.on("secureConnection", (socket) => socket.end());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("no address");
  try {
    return await new Promise<string | undefined>((resolve, reject) => {
      const socket = tls.connect(
        { host: "127.0.0.1", port: address.port, ca: pair.cert, servername: "localhost" },
        () => {
          const info = socket.getEphemeralKeyInfo();
          resolve(info && "name" in info ? info.name : undefined);
          socket.end();
        },
      );
      socket.on("error", reject);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("post-quantum TLS", () => {
  it.skipIf(!supported)("makes the hybrid group the process default", () => {
    expect(preferPostQuantumTls()).toBe(true);
    expect(tls.DEFAULT_ECDH_CURVE).toBe(POST_QUANTUM_TLS_GROUPS);
  });

  it("leaves groups something else chose alone", () => {
    const before = tls.DEFAULT_ECDH_CURVE;
    try {
      tls.DEFAULT_ECDH_CURVE = "X25519:P-256";
      expect(preferPostQuantumTls()).toBe(false);
      expect(tls.DEFAULT_ECDH_CURVE).toBe("X25519:P-256");
    } finally {
      tls.DEFAULT_ECDH_CURVE = before;
    }
  });

  it("refuses a group list this OpenSSL does not have", () => {
    expect(tlsSupportsGroups("NOT-A-GROUP")).toBe(false);
  });

  it.skipIf(!pair)("agrees X25519MLKEM768 with a server that has it", async () => {
    preferPostQuantumTls();
    expect(await negotiated("X25519MLKEM768:X25519")).toBe("X25519MLKEM768");
  });

  it.skipIf(!pair)("still connects to a server without ML-KEM", async () => {
    preferPostQuantumTls();
    expect(await negotiated("X25519")).toBe("X25519");
  });
});
