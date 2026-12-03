import { describe, expect, it } from "vitest";
import {
  SSH_PROBE_IDENTIFICATION,
  TLS_NAMED_GROUPS,
  interpretSshProbe,
  interpretTlsProbe,
  parseSshServerHello,
  probeCertificateKey,
  runCryptoEndpointProbe,
  type CryptoProbeErrorClass,
  type CryptoProbeExchange,
  type CryptoProbeFailure,
  type CryptoProbeTlsHandshake,
  type CryptoProbeTransport,
} from "../..";
import { keyDer as der } from "../../__tests__/corpus-files";
import {
  ALERT_HANDSHAKE_FAILURE,
  HRR_X25519,
  HRR_X25519MLKEM768,
  SERVER_HELLO_X25519,
  SSH_GITHUB,
  ascii,
  concat,
  sshKexInitPacket,
} from "./fixtures";

describe("interpretTlsProbe", () => {
  it("names the certificate's key the way the classifier does and keeps nothing else", () => {
    expect(probeCertificateKey(der("ec-p256-leaf.crt"))).toEqual({
      algorithm: "ECDSA",
      keySize: 256,
      curve: "P-256",
    });
    expect(probeCertificateKey(der("rsa2048-ca.crt"))).toEqual({ algorithm: "RSA", keySize: 2048 });
    expect(probeCertificateKey(der("mldsa65.crt"))).toMatchObject({ algorithm: "ML-DSA-65" });
    expect(probeCertificateKey(Uint8Array.of(1, 2, 3))).toBeUndefined();
  });

  it("takes a reported hybrid group as support", () => {
    expect(
      interpretTlsProbe({
        version: "TLSv1.3",
        reportedGroup: "X25519MLKEM768",
        certificateDer: der("ec-p256-leaf.crt"),
        hybridGroups: { X25519MLKEM768: true },
        pqOnly: false,
      }),
    ).toEqual({
      tlsVersion: "TLSv1.3",
      negotiatedGroup: "X25519MLKEM768",
      hybridSupported: "yes",
      pqOnlySupported: false,
      certificate: { algorithm: "ECDSA", keySize: 256, curve: "P-256" },
    });
  });

  it("fills in the group a stack would not name when the server takes the hybrid alone", () => {
    // Node 22: getEphemeralKeyInfo() is {} for a hybrid group.
    expect(
      interpretTlsProbe({ version: "TLSv1.3", hybridGroups: { X25519MLKEM768: true } }),
    ).toMatchObject({ negotiatedGroup: "X25519MLKEM768", hybridSupported: "yes" });
    // No hybrid accepted: the unnamed group stays unnamed.
    const refused = interpretTlsProbe({
      version: "TLSv1.3",
      hybridGroups: { X25519MLKEM768: false, SecP256r1MLKEM768: false, SecP384r1MLKEM1024: false },
      pqOnly: false,
    });
    expect(refused).toEqual({
      tlsVersion: "TLSv1.3",
      hybridSupported: "no",
      pqOnlySupported: false,
    });
  });

  it("spells a classical group the registry's way", () => {
    for (const [reported, name] of [
      ["X25519", "x25519"],
      ["prime256v1", "secp256r1"],
      ["secp384r1", "secp384r1"],
    ] as const) {
      expect(
        interpretTlsProbe({
          version: "TLSv1.3",
          reportedGroup: reported,
          hybridGroups: { X25519MLKEM768: false },
        }),
      ).toMatchObject({ negotiatedGroup: name, hybridSupported: "no", pqOnlySupported: null });
    }
  });

  it("says no only when every group asked was refused", () => {
    const answer = (hybridGroups: Record<string, boolean | null>, hybridUnconfirmed = false) =>
      interpretTlsProbe({
        version: "TLSv1.3",
        reportedGroup: "X25519",
        hybridGroups,
        hybridUnconfirmed,
      }).hybridSupported;
    expect(answer({})).toBeNull();
    expect(answer({ X25519MLKEM768: null })).toBeNull();
    expect(answer({ X25519MLKEM768: false, SecP256r1MLKEM768: null })).toBeNull();
    expect(answer({ X25519MLKEM768: false, SecP256r1MLKEM768: false })).toBe("no");
    expect(answer({ X25519MLKEM768: false, SecP256r1MLKEM768: true })).toBe("yes");
    expect(answer({ X25519MLKEM768: null }, true)).toBe("unconfirmed");
    expect(answer({ X25519MLKEM768: true }, true)).toBe("yes");
  });

  it("answers no for an endpoint older than TLS 1.3 without asking", () => {
    expect(
      interpretTlsProbe({ version: "TLSv1.2", reportedGroup: "prime256v1", hybridGroups: {} }),
    ).toEqual({
      tlsVersion: "TLSv1.2",
      negotiatedGroup: "secp256r1",
      hybridSupported: "no",
      pqOnlySupported: false,
    });
    expect(interpretTlsProbe({ version: null, hybridGroups: {} })).toEqual({
      hybridSupported: null,
      pqOnlySupported: null,
    });
  });

  it("reports a pure ML-KEM group", () => {
    expect(
      interpretTlsProbe({ version: "TLSv1.3", reportedGroup: "MLKEM1024", hybridGroups: {} }),
    ).toMatchObject({ negotiatedGroup: "MLKEM1024", pqOnlySupported: true, hybridSupported: null });
    expect(
      interpretTlsProbe({
        version: "TLSv1.3",
        reportedGroup: "X25519",
        hybridGroups: {},
        pqOnly: true,
      }).pqOnlySupported,
    ).toBe(true);
  });
});

describe("interpretSshProbe", () => {
  const kexInit = (kex: string[], hostKeys: string[] = ["ssh-ed25519"]) => {
    const hello = parseSshServerHello(
      concat(ascii("SSH-2.0-t\r\n"), sshKexInitPacket(kex, hostKeys)),
    );
    if (hello.kind !== "hello") throw new Error("fixture");
    return hello;
  };

  it("reads a real server that offers hybrid key exchange", () => {
    const hello = parseSshServerHello(SSH_GITHUB);
    if (hello.kind !== "hello") throw new Error("fixture");
    expect(interpretSshProbe(hello)).toEqual({
      hybridSupported: "yes",
      pqOnlySupported: false,
      ssh: {
        banner: "SSH-2.0-eb0202c0",
        kexAlgorithms: hello.kexInit.kexAlgorithms,
        hostKeyAlgorithms: [
          "ssh-ed25519",
          "ecdsa-sha2-nistp256",
          "rsa-sha2-512",
          "rsa-sha2-256",
          "ssh-rsa",
        ],
      },
    });
  });

  it("counts a hybrid method wherever it sits, and a classical-only list as no", () => {
    expect(
      interpretSshProbe(kexInit(["curve25519-sha256", "sntrup761x25519-sha512@openssh.com"])),
    ).toMatchObject({ hybridSupported: "yes", pqOnlySupported: false });
    expect(
      interpretSshProbe(
        kexInit([
          "curve25519-sha256",
          "ecdh-sha2-nistp256",
          "diffie-hellman-group14-sha256",
          "ext-info-s",
        ]),
      ),
    ).toMatchObject({ hybridSupported: "no", pqOnlySupported: false });
    expect(interpretSshProbe(kexInit(["mlkem768-sha256", "curve25519-sha256"]))).toMatchObject({
      hybridSupported: "yes",
      pqOnlySupported: true,
    });
  });

  it("has no answer for a list of nothing it knows", () => {
    expect(
      interpretSshProbe(kexInit(["made-up@example.com", "kex-strict-s-v00@openssh.com"])),
    ).toMatchObject({
      hybridSupported: null,
      pqOnlySupported: null,
    });
    expect(interpretSshProbe(kexInit([]))).toMatchObject({ hybridSupported: null });
  });

  it("keeps a banner with no KEXINIT and strips what is not printable", () => {
    expect(
      interpretSshProbe({ banner: "SSH-2.0-a\u0007bé" + "x".repeat(400), kexInit: null }),
    ).toEqual({
      hybridSupported: null,
      pqOnlySupported: null,
      ssh: {
        banner: ("SSH-2.0-ab" + "x".repeat(400)).slice(0, 255),
        kexAlgorithms: [],
        hostKeyAlgorithms: [],
      },
    });
  });
});

/** A scripted endpoint: what its TLS stack and its raw replies do for each offer. */
interface Script {
  resolve?: { ok: true; address: string } | CryptoProbeFailure;
  /** The runtime's TLS stack knows these groups. */
  stackGroups?: string[];
  handshake?: (
    groups: readonly string[] | undefined,
  ) => CryptoProbeTlsHandshake | CryptoProbeFailure | Promise<never>;
  exchange?: (send: Uint8Array) => CryptoProbeExchange | Promise<never>;
}

function transport(script: Script) {
  const calls: string[] = [];
  const hellos: Uint8Array[] = [];
  const impl: CryptoProbeTransport = {
    resolve: async (host) => {
      calls.push(`resolve ${host}`);
      return script.resolve ?? { ok: true, address: "198.51.100.7" };
    },
    supportsTlsGroups: (groups) => groups.every((g) => (script.stackGroups ?? []).includes(g)),
    tlsHandshake: async (request) => {
      calls.push(
        `tls ${request.address} ${request.serverName} ${request.groups?.join(":") ?? "default"}`,
      );
      if (!script.handshake) throw new Error("no handshake scripted");
      return script.handshake(request.groups);
    },
    exchange: async (request) => {
      calls.push(`raw ${request.address}:${request.port}`);
      hellos.push(request.send);
      if (!script.exchange) throw new Error("no exchange scripted");
      return script.exchange(request.send);
    },
    randomBytes: (length) => new Uint8Array(length).fill(7),
  };
  return { impl, calls, hellos };
}

/** The groups a hand-written hello offered, and whether it carried a key share. */
function offered(hello: Uint8Array): { groups: number[]; share: boolean } {
  let hex = "";
  for (const b of hello) hex += b.toString(16).padStart(2, "0");
  const at = hex.indexOf("000a00");
  const length = parseInt(hex.slice(at + 8, at + 12), 16);
  const groups: number[] = [];
  for (let i = 0; i < length; i += 2)
    groups.push(parseInt(hex.slice(at + 12 + i * 2, at + 16 + i * 2), 16));
  return { groups, share: !hex.endsWith("003300020000") };
}

const G = TLS_NAMED_GROUPS;
const fail = (errorClass: CryptoProbeErrorClass): CryptoProbeFailure => ({ ok: false, errorClass });
const target = { host: "shop.example", port: 443, protocol: "tls" } as const;
const ALL = ["X25519MLKEM768", "SecP256r1MLKEM768", "SecP384r1MLKEM1024", "MLKEM1024", "MLKEM768"];

describe("runCryptoEndpointProbe over TLS", () => {
  it("asks the stack one group at a time and stops at the first hybrid yes", async () => {
    const t = transport({
      stackGroups: ALL,
      handshake: (groups) => {
        if (!groups)
          return { ok: true, version: "TLSv1.3", certificateDer: der("ec-p256-leaf.crt") };
        return groups[0] === "X25519MLKEM768"
          ? { ok: true, version: "TLSv1.3" }
          : fail("tls-alert");
      },
    });
    const result = await runCryptoEndpointProbe(target, t.impl);
    expect(result).toEqual({
      protocol: "tls",
      checkedAt: expect.any(Date),
      tlsVersion: "TLSv1.3",
      negotiatedGroup: "X25519MLKEM768",
      hybridSupported: "yes",
      pqOnlySupported: false,
      certificate: { algorithm: "ECDSA", keySize: 256, curve: "P-256" },
    });
    expect(t.calls).toEqual([
      "resolve shop.example",
      "tls 198.51.100.7 shop.example default",
      "tls 198.51.100.7 shop.example X25519MLKEM768",
      "tls 198.51.100.7 shop.example MLKEM1024:MLKEM768",
    ]);
  });

  it("asks for the sibling hybrids when the recommended one is refused", async () => {
    const t = transport({
      stackGroups: ALL,
      handshake: (groups) =>
        !groups
          ? { ok: true, version: "TLSv1.3", group: "prime256v1" }
          : groups[0] === "SecP384r1MLKEM1024"
            ? { ok: true, version: "TLSv1.3" }
            : fail("tls-alert"),
    });
    const result = await runCryptoEndpointProbe(target, t.impl);
    expect(result).toMatchObject({
      negotiatedGroup: "secp256r1",
      hybridSupported: "yes",
      pqOnlySupported: false,
    });
    expect(t.calls.filter((c) => c.startsWith("tls")).length).toBe(5);
    expect(t.calls.some((c) => c.startsWith("raw"))).toBe(false);
  });

  it("reports no when the stack is refused every hybrid", async () => {
    const t = transport({
      stackGroups: ALL,
      handshake: (groups) =>
        !groups ? { ok: true, version: "TLSv1.3", group: "X25519" } : fail("tls-alert"),
    });
    expect(await runCryptoEndpointProbe(target, t.impl)).toMatchObject({
      tlsVersion: "TLSv1.3",
      negotiatedGroup: "x25519",
      hybridSupported: "no",
      pqOnlySupported: false,
    });
    expect((await runCryptoEndpointProbe(target, t.impl)).errorClass).toBeUndefined();
  });

  it("does not ask a TLS 1.2 endpoint anything more", async () => {
    const t = transport({
      stackGroups: ALL,
      handshake: () => ({
        ok: true,
        version: "TLSv1.2",
        group: "prime256v1",
        certificateDer: der("rsa2048-ca.crt"),
      }),
    });
    expect(await runCryptoEndpointProbe(target, t.impl)).toMatchObject({
      tlsVersion: "TLSv1.2",
      negotiatedGroup: "secp256r1",
      hybridSupported: "no",
      pqOnlySupported: false,
      certificate: { algorithm: "RSA", keySize: 2048 },
    });
    expect(t.calls.length).toBe(2);
  });

  it("falls back to hand-written hellos on a runtime without ML-KEM: yes by retry request", async () => {
    const t = transport({
      stackGroups: [],
      handshake: () => ({ ok: true, version: "TLSv1.3", group: "X25519" }),
      exchange: (send) => {
        const { groups } = offered(send);
        if (groups.includes(G.X25519MLKEM768)) return { bytes: HRR_X25519MLKEM768 };
        if (groups[0] === G.x25519) return { bytes: HRR_X25519 };
        return { bytes: ALERT_HANDSHAKE_FAILURE };
      },
    });
    const result = await runCryptoEndpointProbe(target, t.impl);
    expect(result).toMatchObject({
      negotiatedGroup: "x25519",
      hybridSupported: "yes",
      pqOnlySupported: false,
    });
    // Every hand-written hello that asks a yes-or-no question carries no key share.
    expect(t.hellos.map(offered)).toEqual([
      { groups: [G.X25519MLKEM768], share: false },
      { groups: [G.MLKEM1024, G.MLKEM768], share: false },
      { groups: [G.x25519], share: false },
    ]);
  });

  it("believes a raw refusal only from a server that selects by retry request", async () => {
    const refusing = (control: Uint8Array) =>
      transport({
        stackGroups: [],
        handshake: () => ({ ok: true, version: "TLSv1.3", group: "X25519" }),
        exchange: (send) => {
          const { groups, share } = offered(send);
          if (share) return { bytes: SERVER_HELLO_X25519 };
          return { bytes: groups[0] === G.x25519 ? control : ALERT_HANDSHAKE_FAILURE };
        },
      });
    // github.com on 2026-12-03: retry request for x25519, handshake_failure for every hybrid.
    const honest = refusing(HRR_X25519);
    expect(await runCryptoEndpointProbe(target, honest.impl)).toMatchObject({
      hybridSupported: "no",
      pqOnlySupported: false,
    });
    expect(honest.hellos.some((h) => offered(h).share)).toBe(false);

    // A server that alerts on any hello without a key share has said nothing:
    // the plan's hello (hybrids first, an X25519 share) is sent, and its
    // X25519 answer is "unconfirmed", never "no".
    const deaf = refusing(ALERT_HANDSHAKE_FAILURE);
    const result = await runCryptoEndpointProbe(target, deaf.impl);
    expect(result).toMatchObject({ hybridSupported: "unconfirmed", pqOnlySupported: null });
    expect(result.errorClass).toBeUndefined();
    expect(offered(deaf.hellos.at(-1)!)).toEqual({
      groups: [G.X25519MLKEM768, G.SecP256r1MLKEM768, G.SecP384r1MLKEM1024, G.x25519],
      share: true,
    });
  });

  it("takes a retry request for a hybrid in answer to the plan's hello as yes", async () => {
    const t = transport({
      stackGroups: [],
      handshake: () => ({ ok: true, version: "TLSv1.3", group: "X25519" }),
      exchange: (send) => {
        const { share } = offered(send);
        return share
          ? { bytes: HRR_X25519MLKEM768 }
          : { bytes: new Uint8Array(0), errorClass: "other" };
      },
    });
    expect(await runCryptoEndpointProbe(target, t.impl)).toMatchObject({ hybridSupported: "yes" });
  });

  it("goes by hand when the stack fails for a reason of its own", async () => {
    const t = transport({
      stackGroups: ALL,
      handshake: (groups) => (!groups ? { ok: true, version: "TLSv1.3" } : fail("other")),
      exchange: (send) =>
        offered(send).groups.includes(G.X25519MLKEM768)
          ? { bytes: HRR_X25519MLKEM768 }
          : { bytes: HRR_X25519 },
    });
    expect(await runCryptoEndpointProbe(target, t.impl)).toMatchObject({
      hybridSupported: "yes",
      negotiatedGroup: "X25519MLKEM768",
    });
  });

  it("reports the first handshake's failure and nothing else", async () => {
    for (const errorClass of [
      "refused",
      "timeout",
      "tls-alert",
      "not-tls",
      "blocked-address",
    ] as const) {
      const t = transport({ stackGroups: ALL, handshake: () => fail(errorClass) });
      expect(await runCryptoEndpointProbe(target, t.impl)).toEqual({
        protocol: "tls",
        checkedAt: expect.any(Date),
        hybridSupported: null,
        pqOnlySupported: null,
        errorClass,
      });
    }
  });

  it("stops at a refused or unresolvable host before any connection", async () => {
    for (const errorClass of ["dns", "blocked-address"] as const) {
      const t = transport({ resolve: fail(errorClass) });
      expect(await runCryptoEndpointProbe(target, t.impl)).toMatchObject({
        errorClass,
        hybridSupported: null,
      });
      expect(t.calls).toEqual(["resolve shop.example"]);
    }
  });

  it("refuses a target that is not a host and a port", async () => {
    const t = transport({});
    for (const bad of [
      { ...target, host: "" },
      { ...target, host: "a b" },
      { ...target, host: "user@host" },
      { ...target, host: "host/path" },
      { ...target, port: 0 },
      { ...target, port: 70_000 },
      { ...target, port: 1.5 },
      { ...target, protocol: "smtp" as "tls" },
    ]) {
      expect(await runCryptoEndpointProbe(bad, t.impl)).toMatchObject({
        errorClass: "unsupported",
      });
    }
    expect(t.calls).toEqual([]);
  });

  it("strips the brackets of an IPv6 literal", async () => {
    const t = transport({ handshake: () => fail("refused") });
    await runCryptoEndpointProbe({ ...target, host: "[2001:db8::1]" }, t.impl);
    expect(t.calls[0]).toBe("resolve 2001:db8::1");
  });

  it("keeps what it read when the deadline cuts the group questions short", async () => {
    const t = transport({
      stackGroups: ALL,
      handshake: (groups) =>
        !groups ? { ok: true, version: "TLSv1.3", group: "X25519" } : new Promise<never>(() => {}),
    });
    // A real transport answers "timeout" when the signal fires; this one hangs
    // on purpose to show the probe's own deadline is not what resolves it.
    const hanging = t.impl.tlsHandshake;
    t.impl.tlsHandshake = (request) =>
      Promise.race([
        hanging(request),
        new Promise<CryptoProbeFailure>((resolve) =>
          request.signal.addEventListener("abort", () => resolve(fail("timeout"))),
        ),
      ]);
    const started = Date.now();
    const result = await runCryptoEndpointProbe(target, t.impl, { timeoutMs: 150 });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(result).toMatchObject({
      tlsVersion: "TLSv1.3",
      negotiatedGroup: "x25519",
      hybridSupported: null,
      pqOnlySupported: null,
      errorClass: "timeout",
    });
  });

  it("calls a caller's abort other, not a timeout", async () => {
    const controller = new AbortController();
    const t = transport({ stackGroups: ALL });
    t.impl.tlsHandshake = (request) =>
      new Promise((resolve) =>
        request.signal.addEventListener("abort", () => resolve(fail("timeout"))),
      );
    const pending = runCryptoEndpointProbe(target, t.impl, { signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    expect(await pending).toMatchObject({ errorClass: "other" });

    const already = new AbortController();
    already.abort();
    const untouched = transport({});
    expect(
      await runCryptoEndpointProbe(target, untouched.impl, { signal: already.signal }),
    ).toMatchObject({
      errorClass: "other",
    });
    expect(untouched.calls).toEqual([]);
  });

  it("turns a transport that throws into other, with no message", async () => {
    const t = transport({});
    t.impl.resolve = async () => {
      throw new Error("connect ECONNREFUSED 10.1.2.3:443");
    };
    const result = await runCryptoEndpointProbe(target, t.impl);
    expect(result).toEqual({
      protocol: "tls",
      checkedAt: expect.any(Date),
      hybridSupported: null,
      pqOnlySupported: null,
      errorClass: "other",
    });
    expect(JSON.stringify(result)).not.toContain("10.1.2.3");
  });
});

describe("runCryptoEndpointProbe over SSH", () => {
  const ssh = { host: "git.example", port: 22, protocol: "ssh" } as const;

  it("sends its identification, reads the hello and sends nothing else", async () => {
    const t = transport({ exchange: () => ({ bytes: SSH_GITHUB }) });
    const result = await runCryptoEndpointProbe(ssh, t.impl);
    expect(result).toMatchObject({
      protocol: "ssh",
      hybridSupported: "yes",
      pqOnlySupported: false,
      ssh: { banner: "SSH-2.0-eb0202c0" },
    });
    expect(result.ssh!.kexAlgorithms[0]).toBe("mlkem768x25519-sha256");
    expect(result.tlsVersion).toBeUndefined();
    expect(result.errorClass).toBeUndefined();
    expect(t.calls).toEqual(["resolve git.example", "raw 198.51.100.7:22"]);
    expect(String.fromCharCode(...t.hellos[0]!)).toBe(SSH_PROBE_IDENTIFICATION);
    expect(SSH_PROBE_IDENTIFICATION).toMatch(/^SSH-2\.0-\S+\r\n$/);
  });

  it("keeps the banner of a server that never sent its KEXINIT", async () => {
    const t = transport({
      exchange: () => ({ bytes: ascii("SSH-2.0-Slow_1\r\n"), errorClass: "timeout" }),
    });
    expect(await runCryptoEndpointProbe(ssh, t.impl)).toMatchObject({
      ssh: { banner: "SSH-2.0-Slow_1", kexAlgorithms: [], hostKeyAlgorithms: [] },
      hybridSupported: null,
      errorClass: "timeout",
    });
  });

  it("classes what is not SSH, and what never answered", async () => {
    const cases: [CryptoProbeExchange, CryptoProbeErrorClass][] = [
      [{ bytes: ascii("HTTP/1.1 400 Bad Request\r\n\r\n") }, "not-ssh"],
      [{ bytes: ascii("220 mail ESMTP\r\n"), errorClass: "timeout" }, "not-ssh"],
      [{ bytes: ALERT_HANDSHAKE_FAILURE }, "not-ssh"],
      [{ bytes: new Uint8Array(0) }, "not-ssh"],
      [{ bytes: new Uint8Array(0), errorClass: "refused" }, "refused"],
      [{ bytes: new Uint8Array(0), errorClass: "timeout" }, "timeout"],
      [{ bytes: new Uint8Array(0), errorClass: "blocked-address" }, "blocked-address"],
    ];
    for (const [reply, errorClass] of cases) {
      const t = transport({ exchange: () => reply });
      const result = await runCryptoEndpointProbe(ssh, t.impl);
      expect(result).toMatchObject({ errorClass, hybridSupported: null, pqOnlySupported: null });
      expect(result.ssh).toBeUndefined();
    }
  });
});
