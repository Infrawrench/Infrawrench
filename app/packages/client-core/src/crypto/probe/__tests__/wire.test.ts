import { describe, expect, it } from "vitest";
import {
  HELLO_RETRY_REQUEST_RANDOM,
  SSH_HELLO_MAX_BYTES,
  TLS_NAMED_GROUPS,
  TLS_PROBE_HYBRID_GROUPS,
  TLS_PROBE_PQ_GROUPS,
  buildTlsClientHello,
  canonicalTlsGroupName,
  classifyCryptoAlgorithm,
  parseSshServerHello,
  parseTlsServerReply,
  tlsGroupCode,
  tlsGroupName,
} from "../..";
import { bytesToHex, sha256Bytes } from "../../sha256";
import {
  ALERT_HANDSHAKE_FAILURE,
  HRR_X25519,
  HRR_X25519MLKEM768,
  SERVER_HELLO_X25519,
  SSH_GITHUB,
  ascii,
  concat,
  hexBytes,
  sshKexInitPacket,
} from "./fixtures";

const fixed = (length: number, value: number): Uint8Array => new Uint8Array(length).fill(value);

describe("TLS named groups", () => {
  it("holds the code points RFC 10024 and the IANA registry assign", () => {
    expect(TLS_NAMED_GROUPS.X25519MLKEM768).toBe(4588);
    expect(TLS_NAMED_GROUPS.SecP256r1MLKEM768).toBe(4587);
    expect(TLS_NAMED_GROUPS.SecP384r1MLKEM1024).toBe(4589);
    expect(TLS_NAMED_GROUPS.MLKEM512).toBe(512);
    expect(TLS_NAMED_GROUPS.MLKEM768).toBe(513);
    expect(TLS_NAMED_GROUPS.MLKEM1024).toBe(514);
    expect(TLS_NAMED_GROUPS.SecP256r1MLKEM512).toBe(4585);
    expect(TLS_NAMED_GROUPS.MLKEM512X25519).toBe(4586);
    expect(TLS_NAMED_GROUPS.curveSM2MLKEM768).toBe(4590);
    expect(TLS_NAMED_GROUPS.MLKEM1024X448).toBe(4591);
    expect(TLS_NAMED_GROUPS.X25519Kyber768Draft00).toBe(25497);
    expect(TLS_NAMED_GROUPS.SecP256r1Kyber768Draft00).toBe(25498);
    expect(TLS_NAMED_GROUPS.secp256r1).toBe(23);
    expect(TLS_NAMED_GROUPS.secp384r1).toBe(24);
    expect(TLS_NAMED_GROUPS.secp521r1).toBe(25);
    expect(TLS_NAMED_GROUPS.x25519).toBe(29);
    expect(TLS_NAMED_GROUPS.x448).toBe(30);
  });

  it("has no code point twice", () => {
    const codes = Object.values(TLS_NAMED_GROUPS);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it("names a code point and reads the names TLS stacks use", () => {
    expect(tlsGroupName(0x11ec)).toBe("X25519MLKEM768");
    expect(tlsGroupName(0x001d)).toBe("x25519");
    expect(tlsGroupName(0x0a0a)).toBe("0x0a0a");
    expect(canonicalTlsGroupName("X25519")).toBe("x25519");
    expect(canonicalTlsGroupName("prime256v1")).toBe("secp256r1");
    expect(canonicalTlsGroupName("P-384")).toBe("secp384r1");
    expect(canonicalTlsGroupName("x25519mlkem768")).toBe("X25519MLKEM768");
    expect(canonicalTlsGroupName("brainpoolP256r1")).toBe("brainpoolP256r1");
    expect(tlsGroupCode("prime256v1")).toBe(23);
    expect(tlsGroupCode("nope")).toBeUndefined();
  });

  it("agrees with the classifier on which groups are hybrid, post-quantum and classical", () => {
    const status = (name: string) =>
      classifyCryptoAlgorithm({ algorithm: name, usage: "key-exchange" }).status;
    for (const name of TLS_PROBE_HYBRID_GROUPS)
      expect([name, status(name)]).toEqual([name, "hybrid"]);
    for (const name of TLS_PROBE_PQ_GROUPS) expect([name, status(name)]).toEqual([name, "pq"]);
    for (const name of ["x25519", "secp256r1", "secp384r1", "secp521r1", "x448"]) {
      expect([name, status(name)]).toEqual([name, "vulnerable"]);
    }
  });
});

describe("buildTlsClientHello", () => {
  const hello = buildTlsClientHello({
    serverName: "Example.com.",
    groups: [TLS_NAMED_GROUPS.X25519MLKEM768, TLS_NAMED_GROUPS.x25519],
    keyShare: { group: TLS_NAMED_GROUPS.x25519, key: fixed(32, 0x42) },
    random: fixed(32, 0x11),
    sessionId: fixed(32, 0x22),
  });

  it("is byte for byte the hello a hand assembly gives", () => {
    const extensions = [
      // server_name: list(14) { host_name, "example.com" }
      "0000" + "0010" + "000e" + "00" + "000b" + bytesToHex(ascii("example.com")),
      // supported_groups: X25519MLKEM768, x25519
      "000a" + "0006" + "0004" + "11ec" + "001d",
      // signature_algorithms
      "000d" +
        "0024" +
        "0022" +
        "04030503060308070808080408050806080908 0a080b040105010601090409050906".replace(" ", ""),
      // supported_versions: TLS 1.3
      "002b" + "0003" + "02" + "0304",
      // key_share: one X25519 entry
      "0033" + "0026" + "0024" + "001d" + "0020" + "42".repeat(32),
    ].join("");
    const body =
      "0303" +
      "11".repeat(32) +
      "20" +
      "22".repeat(32) +
      "0006" +
      "130113021303" +
      "0100" +
      (extensions.length / 2).toString(16).padStart(4, "0") +
      extensions;
    const handshake = "01" + (body.length / 2).toString(16).padStart(6, "0") + body;
    const record = "160301" + (handshake.length / 2).toString(16).padStart(4, "0") + handshake;
    expect(bytesToHex(hello)).toBe(record);
  });

  it("sends an empty key_share when asked to, and no SNI for an address", () => {
    const empty = buildTlsClientHello({
      serverName: "192.0.2.7",
      groups: [TLS_NAMED_GROUPS.MLKEM1024],
      keyShare: null,
      random: fixed(32, 1),
      sessionId: fixed(32, 2),
    });
    const hex = bytesToHex(empty);
    // key_share extension: type 0x0033, length 2, an empty client_shares vector.
    expect(hex.endsWith("003300020000")).toBe(true);
    expect(hex).toContain("000a000400020202");
    // The extensions start with supported_groups: there is no server_name.
    expect(hex).toContain("0100" + "003d" + "000a");
    for (const literal of ["2001:db8::1", "", undefined, "bad host", "café.example"]) {
      const built = buildTlsClientHello({
        serverName: literal,
        groups: [29],
        keyShare: null,
        random: fixed(32, 1),
        sessionId: fixed(32, 2),
      });
      expect(bytesToHex(built)).toContain("0100" + "003d" + "000a");
    }
  });

  it("refuses input that could not be a hello", () => {
    const base = {
      groups: [29],
      keyShare: null,
      random: fixed(32, 1),
      sessionId: fixed(32, 2),
    };
    expect(() => buildTlsClientHello({ ...base, groups: [] })).toThrow();
    expect(() => buildTlsClientHello({ ...base, random: fixed(31, 1) })).toThrow();
    expect(() => buildTlsClientHello({ ...base, sessionId: fixed(8, 1) })).toThrow();
    expect(() =>
      buildTlsClientHello({ ...base, keyShare: { group: 23, key: fixed(32, 1) } }),
    ).toThrow();
    expect(() =>
      buildTlsClientHello({ ...base, keyShare: { group: 29, key: new Uint8Array(0) } }),
    ).toThrow();
  });
});

describe("parseTlsServerReply", () => {
  it("knows the HelloRetryRequest random for what it is", () => {
    expect(bytesToHex(HELLO_RETRY_REQUEST_RANDOM)).toBe(
      bytesToHex(sha256Bytes(ascii("HelloRetryRequest"))),
    );
  });

  it("reads a HelloRetryRequest that picks the hybrid group", () => {
    expect(parseTlsServerReply(HRR_X25519MLKEM768)).toEqual({
      kind: "hello-retry-request",
      version: 0x0304,
      versionName: "TLSv1.3",
      group: 0x11ec,
      groupName: "X25519MLKEM768",
      cipherSuite: 0x1301,
    });
    expect(parseTlsServerReply(HRR_X25519)).toMatchObject({
      kind: "hello-retry-request",
      groupName: "x25519",
    });
  });

  it("reads a ServerHello and ignores the encrypted flight after it", () => {
    const expected = {
      kind: "server-hello",
      version: 0x0304,
      versionName: "TLSv1.3",
      group: 29,
      groupName: "x25519",
      cipherSuite: 0x1301,
    };
    expect(parseTlsServerReply(SERVER_HELLO_X25519)).toEqual(expected);
    const flight = concat(
      SERVER_HELLO_X25519,
      hexBytes("140303000101"),
      hexBytes("1703030010"),
      fixed(16, 0xee),
    );
    expect(parseTlsServerReply(flight)).toEqual(expected);
  });

  it("reads an alert", () => {
    expect(parseTlsServerReply(ALERT_HANDSHAKE_FAILURE)).toEqual({
      kind: "alert",
      level: 2,
      description: 40,
      name: "handshake_failure",
    });
    expect(parseTlsServerReply(hexBytes("15030100020246"))).toMatchObject({
      name: "protocol_version",
    });
    expect(parseTlsServerReply(hexBytes("150303000202fe"))).toMatchObject({ name: "alert_254" });
  });

  it("says incomplete for every proper prefix and never throws", () => {
    for (const whole of [HRR_X25519MLKEM768, SERVER_HELLO_X25519, ALERT_HANDSHAKE_FAILURE]) {
      for (let cut = 0; cut < whole.length; cut++) {
        expect([cut, parseTlsServerReply(whole.subarray(0, cut)).kind]).toEqual([
          cut,
          "incomplete",
        ]);
      }
    }
  });

  it("joins a ServerHello split across records", () => {
    const handshake = SERVER_HELLO_X25519.subarray(5);
    const record = (part: Uint8Array): Uint8Array =>
      concat(Uint8Array.of(22, 3, 3, part.length >> 8, part.length & 0xff), part);
    for (const split of [1, 3, 4, 40, handshake.length - 1]) {
      const first = record(handshake.subarray(0, split));
      const both = concat(first, record(handshake.subarray(split)));
      expect(parseTlsServerReply(first).kind).toBe("incomplete");
      expect(parseTlsServerReply(both)).toMatchObject({
        kind: "server-hello",
        groupName: "x25519",
      });
    }
  });

  it("reads a TLS 1.2 ServerHello, with and without extensions, as having no group", () => {
    const body = (extensions: string): Uint8Array =>
      hexBytes("0303" + "ab".repeat(32) + "00" + "c02f" + "00" + extensions);
    const wrap = (b: Uint8Array): Uint8Array =>
      concat(
        Uint8Array.of(22, 3, 3, 0, b.length + 4, 2, 0, 0, b.length),
        b,
        // Certificate follows in the clear in TLS 1.2; it is not read.
        hexBytes("16030300040b000000"),
      );
    for (const extensions of ["", "0000", "0005ff01000100"]) {
      expect(parseTlsServerReply(wrap(body(extensions)))).toEqual({
        kind: "server-hello",
        version: 0x0303,
        versionName: "TLSv1.2",
        cipherSuite: 0xc02f,
      });
    }
  });

  it("says not-tls for anything else", () => {
    const notTls = [
      ascii("HTTP/1.1 400 Bad Request\r\n\r\n"),
      ascii("SSH-2.0-OpenSSH_10.0\r\n"),
      ascii("220 mail.example ESMTP\r\n"),
      hexBytes("1603030000"), // empty record
      hexBytes("1603034001"), // record longer than 2^14
      hexBytes("1703030005aaaaaaaaaa"), // application data first
      hexBytes("16030300040b000000"), // a handshake message that is not a ServerHello
      hexBytes("1603030004020fffff"), // a ServerHello claiming a megabyte
      hexBytes("150303000302280a"), // a three-byte alert
      Uint8Array.of(0x16, 0x02),
      Uint8Array.of(0x00),
    ];
    for (const bytes of notTls) {
      expect([bytesToHex(bytes), parseTlsServerReply(bytes).kind]).toEqual([
        bytesToHex(bytes),
        "not-tls",
      ]);
    }
  });

  it("survives every single-byte corruption of a real reply", () => {
    for (const whole of [HRR_X25519MLKEM768, SERVER_HELLO_X25519]) {
      for (let i = 0; i < whole.length; i++) {
        for (const value of [0x00, 0xff, whole[i]! ^ 0x80]) {
          const copy = whole.slice();
          copy[i] = value;
          expect(() => parseTlsServerReply(copy)).not.toThrow();
        }
      }
    }
  });
});

describe("parseSshServerHello", () => {
  it("reads a real server's identification and KEXINIT", () => {
    const hello = parseSshServerHello(SSH_GITHUB);
    expect(hello).toEqual({
      kind: "hello",
      banner: "SSH-2.0-eb0202c0",
      kexInit: {
        kexAlgorithms: [
          "mlkem768x25519-sha256",
          "sntrup761x25519-sha512",
          "sntrup761x25519-sha512@openssh.com",
          "curve25519-sha256",
          "curve25519-sha256@libssh.org",
          "ecdh-sha2-nistp256",
          "ecdh-sha2-nistp384",
          "ecdh-sha2-nistp521",
          "diffie-hellman-group-exchange-sha256",
          "kex-strict-s-v00@openssh.com",
        ],
        hostKeyAlgorithms: [
          "ssh-ed25519",
          "ecdsa-sha2-nistp256",
          "rsa-sha2-512",
          "rsa-sha2-256",
          "ssh-rsa",
        ],
        ciphers: [
          "chacha20-poly1305@openssh.com",
          "aes256-gcm@openssh.com",
          "aes128-gcm@openssh.com",
          "aes256-ctr",
          "aes192-ctr",
          "aes128-ctr",
        ],
        macs: [
          "hmac-sha2-512-etm@openssh.com",
          "hmac-sha2-256-etm@openssh.com",
          "hmac-sha2-512",
          "hmac-sha2-256",
        ],
        compression: ["none", "zlib@openssh.com"],
      },
    });
  });

  it("says incomplete for every proper prefix, with the banner once it is whole", () => {
    const bannerEnd = SSH_GITHUB.indexOf(0x0a) + 1;
    for (let cut = 0; cut < SSH_GITHUB.length; cut++) {
      const got = parseSshServerHello(SSH_GITHUB.subarray(0, cut));
      expect([cut, got]).toEqual([
        cut,
        cut < bannerEnd
          ? { kind: "incomplete" }
          : { kind: "incomplete", banner: "SSH-2.0-eb0202c0" },
      ]);
    }
  });

  it("skips lines sent before the identification and takes a bare line feed", () => {
    const bytes = concat(
      ascii("Authorised use only.\r\nSecond notice\n"),
      ascii("SSH-1.99-Legacy_1 comment here\n"),
      sshKexInitPacket(["curve25519-sha256"], ["ssh-ed25519"]),
      // The start of whatever the server sends next.
      Uint8Array.of(0, 0, 0, 12),
    );
    expect(parseSshServerHello(bytes)).toMatchObject({
      kind: "hello",
      banner: "SSH-1.99-Legacy_1 comment here",
      kexInit: { kexAlgorithms: ["curve25519-sha256"], hostKeyAlgorithms: ["ssh-ed25519"] },
    });
  });

  it("reads empty lists", () => {
    const bytes = concat(ascii("SSH-2.0-x\r\n"), sshKexInitPacket([], []));
    expect(parseSshServerHello(bytes)).toMatchObject({
      kind: "hello",
      kexInit: { kexAlgorithms: [], hostKeyAlgorithms: [] },
    });
  });

  it("says not-ssh for anything else", () => {
    const packet = sshKexInitPacket(["curve25519-sha256"], ["ssh-ed25519"]);
    const banner = ascii("SSH-2.0-x\r\n");
    const wrongMessage = packet.slice();
    wrongMessage[5] = 21;
    const hugeLength = concat(banner, Uint8Array.of(0, 1, 0, 0, 4));
    const tinyLength = concat(banner, Uint8Array.of(0, 0, 0, 1, 0));
    const paddingTooLong = concat(banner, Uint8Array.of(0, 0, 0, 8, 8, 20, 0, 0, 0, 0, 0, 0));
    const badName = sshKexInitPacket(["curve25519 sha256"], ["ssh-ed25519"]);
    const longName = sshKexInitPacket(["a".repeat(65)], ["ssh-ed25519"]);
    const tooManyNames = sshKexInitPacket(
      Array.from({ length: 300 }, (_, i) => `k${i}`),
      ["ssh-ed25519"],
    );
    const truncatedList = packet.slice();
    // First name-list length (after length, padding, message, cookie) claims more than the packet.
    truncatedList.set([0, 0, 0xff, 0xff], 4 + 1 + 1 + 16);
    const notSsh: [string, Uint8Array][] = [
      ["version 1", ascii("SSH-1.5-old\r\n")],
      ["no software version", ascii("SSH-2.0-\r\n")],
      ["TLS alert", hexBytes("15030300020228")],
      ["binary", Uint8Array.of(0, 0, 0, 0, 0)],
      ["identification over 255 bytes", ascii("SSH-2.0-" + "a".repeat(300))],
      ["preamble over the cap", ascii("x".repeat(9000))],
      ["endless preamble lines", ascii("notice\r\n".repeat(1100))],
      ["wrong message", concat(banner, wrongMessage)],
      ["huge packet", hugeLength],
      ["tiny packet", tinyLength],
      ["padding too long", paddingTooLong],
      ["space in a name", concat(banner, badName)],
      ["name too long", concat(banner, longName)],
      ["too many names", concat(banner, tooManyNames)],
      ["list past the packet", concat(banner, truncatedList)],
    ];
    for (const [label, bytes] of notSsh) {
      expect([label, parseSshServerHello(bytes).kind]).toEqual([label, "not-ssh"]);
    }
  });

  it("keeps waiting on an HTTP server's text, which the caller ends at the cap", () => {
    const http = ascii("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n");
    expect(parseSshServerHello(http)).toEqual({ kind: "incomplete" });
    expect(SSH_HELLO_MAX_BYTES).toBeLessThan(50_000);
  });

  it("survives every single-byte corruption of a real hello", () => {
    for (let i = 0; i < SSH_GITHUB.length; i++) {
      for (const value of [0x00, 0xff, 0x2c]) {
        const copy = SSH_GITHUB.slice();
        copy[i] = value;
        expect(() => parseSshServerHello(copy)).not.toThrow();
      }
    }
  });
});
