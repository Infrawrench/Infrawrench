/**
 * The hybrid post-quantum key exchange `mlkem768x25519-sha256` (RFC 10042)
 * that `patches/ssh2@1.17.0.patch` adds to ssh2: ssh2's client against
 * OpenSSH's `sshd`, OpenSSH's `ssh` against ssh2's server, ssh2 against
 * itself, and the fall back to curve25519-sha256 on a runtime without
 * ML-KEM in node:crypto (the Node 22 Lambda image).
 *
 * Every connection here would fail its host key signature if either side got
 * the exchange hash wrong (K is a string here, not an mpint), so a working
 * command is the proof that the bytes agree.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as net from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import ssh2 from "ssh2";
import type { ConnectConfig } from "ssh2";
import { generateOpenSshKey } from "./openssh-test-keys.js";

const { Client, Server } = ssh2;
const require = createRequire(import.meta.url);

const MLKEM = "mlkem768x25519-sha256";
/** ssh2's protocol constants, as patched. */
const SSH2_CONSTANTS = require(join(require.resolve("ssh2"), "../protocol/constants.js")) as {
  DEFAULT_KEX: string[];
  DEFAULT_CIPHER: string[];
  mlkem768x25519Supported?: unknown;
};
/**
 * The patch's own answer, from one real ML-KEM round at load. Having
 * `crypto.encapsulate` is not enough: a runtime can have the function and
 * still refuse the algorithm (CI's isolated Node does).
 */
const NODE_HAS_MLKEM = SSH2_CONSTANTS.mlkem768x25519Supported === true;

/** OpenSSH 9.9 or later on this machine: `sshd` and an `ssh` that offers the method. */
function openSsh(): { sshd: string; ssh: string } | null {
  for (const sshd of ["/usr/sbin/sshd", "/usr/local/sbin/sshd", "/opt/homebrew/sbin/sshd"]) {
    try {
      const kex = execFileSync("ssh", ["-Q", "kex"], { encoding: "utf8" });
      if (!kex.split("\n").includes(MLKEM)) return null;
      execFileSync(sshd, ["-V"], { stdio: "ignore" });
      return { sshd, ssh: "ssh" };
    } catch {
      // Next candidate.
    }
  }
  return null;
}
const OPENSSH = openSsh();

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

/** Connects, runs `command`, and reports the negotiated kex and cipher with the output. */
function run(
  config: ConnectConfig,
  command: string,
): Promise<{ kex: string; cipher: string; output: string; handshakes: number }> {
  return new Promise((resolve, reject) => {
    const client = new Client();
    let kex = "";
    let cipher = "";
    let handshakes = 0;
    client.on("handshake", (negotiated) => {
      kex = negotiated.kex;
      cipher = negotiated.cs.cipher;
      handshakes += 1;
    });
    client.on("error", reject);
    client.on("ready", () => {
      client.exec(command, (err, stream) => {
        if (err) {
          client.end();
          reject(err);
          return;
        }
        let output = "";
        stream.on("data", (d: Buffer) => (output += d.toString()));
        stream.stderr.on("data", () => {});
        stream.on("close", () => {
          client.end();
          resolve({ kex, cipher, output, handshakes });
        });
      });
    });
    client.connect({ host: "127.0.0.1", readyTimeout: 10_000, ...config });
  });
}

const workspace = mkdtempSync(join(tmpdir(), "iw-pq-kex-"));
const hostKey = generateOpenSshKey("ed25519");
const clientKey = generateOpenSshKey("ed25519");
writeFileSync(join(workspace, "host"), hostKey.priv, { mode: 0o600 });
writeFileSync(join(workspace, "client"), clientKey.priv, { mode: 0o600 });
writeFileSync(join(workspace, "authorized_keys"), clientKey.pub, { mode: 0o600 });

/**
 * ssh2's server: runs nothing, answers every exec with the negotiated kex and
 * the command. `rekey` re-keys the connection first.
 */
let ssh2Port = 0;
const ssh2Server = new Server({ hostKeys: [hostKey.priv] }, (conn) => {
  let kex = "";
  conn.on("handshake", (negotiated) => (kex = negotiated.kex));
  conn.on("error", () => {});
  conn.on("authentication", (ctx) => ctx.accept());
  conn.on("ready", () => {
    conn.on("session", (accept) => {
      accept().on("exec", (acceptExec, _reject, info) => {
        const stream = acceptExec();
        const answer = () => {
          stream.write(`${kex} ${info.command}\n`);
          stream.exit(0);
          stream.end();
        };
        if (info.command === "rekey") conn.rekey(answer);
        else answer();
      });
    });
  });
});

beforeAll(async () => {
  await new Promise<void>((resolve) => ssh2Server.listen(0, "127.0.0.1", resolve));
  ssh2Port = (ssh2Server.address() as net.AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => ssh2Server.close(() => resolve()));
  rmSync(workspace, { recursive: true, force: true });
});

describe("the ssh2 patch", () => {
  it("is applied: it probes for ML-KEM and puts aes256-gcm before aes128-gcm", () => {
    expect(typeof SSH2_CONSTANTS.mlkem768x25519Supported).toBe("boolean");
    expect(SSH2_CONSTANTS.DEFAULT_CIPHER.indexOf("aes256-gcm@openssh.com")).toBeLessThan(
      SSH2_CONSTANTS.DEFAULT_CIPHER.indexOf("aes128-gcm@openssh.com"),
    );
  });

  it("offers mlkem768x25519-sha256 first exactly when this runtime can do it", () => {
    expect(SSH2_CONSTANTS.DEFAULT_KEX[0] === MLKEM).toBe(NODE_HAS_MLKEM);
    expect(SSH2_CONSTANTS.DEFAULT_KEX.includes(MLKEM)).toBe(NODE_HAS_MLKEM);
  });
});

describe.skipIf(!NODE_HAS_MLKEM)("ssh2 with ML-KEM in node:crypto", () => {
  it("negotiates it between ssh2's client and ssh2's server", async () => {
    const result = await run({ port: ssh2Port, username: "test", password: "x" }, "hello");
    expect(result.kex).toBe(MLKEM);
    expect(result.output).toBe(`${MLKEM} hello\n`);
  });

  it("re-keys under it and keeps the channel working", async () => {
    const result = await run({ port: ssh2Port, username: "test", password: "x" }, "rekey");
    expect(result.handshakes).toBe(2);
    expect(result.kex).toBe(MLKEM);
    expect(result.output).toBe(`${MLKEM} rekey\n`);
  });

  it("falls back to curve25519-sha256 with a server that does not offer it", async () => {
    // A host on OpenSSH before 9.9, say.
    const classical = new Server(
      {
        hostKeys: [hostKey.priv],
        algorithms: { kex: ["curve25519-sha256", "ecdh-sha2-nistp256"] },
      },
      (conn) => {
        let kex = "";
        conn.on("handshake", (negotiated) => (kex = negotiated.kex));
        conn.on("error", () => {});
        conn.on("authentication", (ctx) => ctx.accept());
        conn.on("ready", () => {
          conn.on("session", (accept) => {
            accept().on("exec", (acceptExec, _reject, info) => {
              const stream = acceptExec();
              stream.write(`${kex} ${info.command}\n`);
              stream.exit(0);
              stream.end();
            });
          });
        });
      },
    );
    await new Promise<void>((resolve) => classical.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = classical.address() as net.AddressInfo;
      const result = await run({ port, username: "test", password: "x" }, "classical");
      expect(result.kex).toBe("curve25519-sha256");
      expect(result.output).toBe("curve25519-sha256 classical\n");
    } finally {
      await new Promise<void>((resolve) => classical.close(() => resolve()));
    }
  });

  describe.skipIf(!OPENSSH)("against OpenSSH", () => {
    let sshd: ReturnType<typeof spawn> | undefined;
    let sshdPort = 0;
    let sshdLog = "";

    beforeAll(async () => {
      sshdPort = await freePort();
      const config = join(workspace, "sshd_config");
      writeFileSync(
        config,
        [
          "ListenAddress 127.0.0.1",
          `Port ${sshdPort}`,
          `HostKey ${join(workspace, "host")}`,
          `PidFile ${join(workspace, "sshd.pid")}`,
          `AuthorizedKeysFile ${join(workspace, "authorized_keys")}`,
          // Only the hybrid method, so a fallback cannot pass for it.
          `KexAlgorithms ${MLKEM}`,
          "StrictModes no",
          "UsePAM no",
          "PasswordAuthentication no",
          "KbdInteractiveAuthentication no",
          "LogLevel DEBUG1",
          "",
        ].join("\n"),
      );
      sshd = spawn(OPENSSH!.sshd, ["-D", "-e", "-f", config], {
        stdio: ["ignore", "ignore", "pipe"],
      });
      sshd.stderr!.on("data", (d: Buffer) => (sshdLog += d.toString()));
      // Up once it says so; a non-root sshd serves only the user running it.
      const deadline = Date.now() + 10_000;
      while (!sshdLog.includes("Server listening")) {
        if (Date.now() > deadline || sshd.exitCode !== null) {
          throw new Error(`sshd did not start:\n${sshdLog}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    });

    afterAll(() => {
      sshd?.kill();
    });

    it("ssh2's client runs a command on OpenSSH's sshd over it", async () => {
      // Several times: K written as an mpint instead of a string differs only
      // when the digest's top bit is set, so one success could be luck.
      for (let i = 0; i < 8; i++) {
        const result = await run(
          { port: sshdPort, username: userInfo().username, privateKey: clientKey.priv },
          "echo post-quantum",
        );
        expect(result.kex).toBe(MLKEM);
        expect(result.cipher).toBe("aes256-gcm@openssh.com");
        expect(result.output).toBe("post-quantum\n");
      }
      expect(sshdLog).toContain(`kex: algorithm: ${MLKEM}`);
    });

    it("OpenSSH's ssh runs a command on ssh2's server over it", async () => {
      // Asynchronously: ssh2's server answers from this process's event loop.
      const output = await new Promise<string>((resolve, reject) => {
        const child = spawn(
          OPENSSH!.ssh,
          [
            "-F",
            "/dev/null",
            "-i",
            join(workspace, "client"),
            "-o",
            `KexAlgorithms=${MLKEM}`,
            "-o",
            "StrictHostKeyChecking=no",
            "-o",
            "UserKnownHostsFile=/dev/null",
            "-o",
            "BatchMode=yes",
            "-o",
            "LogLevel=ERROR",
            "-p",
            String(ssh2Port),
            "test@127.0.0.1",
            "from-openssh",
          ],
          { stdio: ["ignore", "pipe", "pipe"], timeout: 10_000 },
        );
        let out = "";
        let err = "";
        child.stdout.on("data", (d: Buffer) => (out += d.toString()));
        child.stderr.on("data", (d: Buffer) => (err += d.toString()));
        child.on("error", reject);
        child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(err))));
      });
      expect(output).toBe(`${MLKEM} from-openssh\n`);
    });
  });
});

describe("ssh2 without ML-KEM in node:crypto", () => {
  it("leaves the method out and negotiates curve25519-sha256 with a server that offers it", async () => {
    // A runtime like Node 22: the same ssh2, loaded in a process whose
    // node:crypto has no `encapsulate`.
    const script = `
      const crypto = require("node:crypto");
      delete crypto.encapsulate;
      delete crypto.decapsulate;
      const path = require("node:path");
      const ssh2 = require(process.argv[1]);
      const constants = require(path.join(process.argv[1], "../protocol/constants.js"));
      const client = new ssh2.Client();
      let kex = "";
      client.on("handshake", (negotiated) => (kex = negotiated.kex));
      client.on("error", (err) => { console.error(err); process.exit(1); });
      client.on("ready", () => {
        client.exec("fallback", (err, stream) => {
          if (err) { console.error(err); process.exit(1); }
          let output = "";
          stream.on("data", (d) => (output += d));
          stream.on("close", () => {
            client.end();
            console.log(JSON.stringify({
              supported: constants.mlkem768x25519Supported,
              first: constants.DEFAULT_KEX[0],
              kex,
              output,
            }));
          });
        });
      });
      client.connect({ host: "127.0.0.1", port: Number(process.argv[2]), username: "t", password: "x" });
    `;
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, [
        "-e",
        script,
        require.resolve("ssh2"),
        String(ssh2Port),
      ]);
      let out = "";
      let err = "";
      child.stdout.on("data", (d: Buffer) => (out += d.toString()));
      child.stderr.on("data", (d: Buffer) => (err += d.toString()));
      child.on("error", reject);
      child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(err))));
    });
    const result = JSON.parse(stdout) as {
      supported: boolean;
      first: string;
      kex: string;
      output: string;
    };
    expect(result.supported).toBe(false);
    expect(result.first).toBe("curve25519-sha256@libssh.org");
    expect(result.kex).toBe("curve25519-sha256@libssh.org");
    // The server offered the hybrid method first; the client chose without it.
    expect(result.output).toBe("curve25519-sha256@libssh.org fallback\n");
  });
});
