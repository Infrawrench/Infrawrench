import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Each test loads the compiled agent with fresh sockets, DNS and timers.
class FakeWebSocket {
  static instances = [];
  static OPEN = 1;
  static CLOSED = 3;
  OPEN = 1;
  readyState = FakeWebSocket.OPEN;
  url;
  protocols;
  options;
  sent = [];
  closed = false;
  terminated = false;
  handlers = new Map();
  constructor(url, protocols, options) {
    this.url = url;
    this.protocols = protocols;
    this.options = options;
    FakeWebSocket.instances.push(this);
  }
  on(event, cb) {
    const list = this.handlers.get(event) ?? [];
    list.push(cb);
    this.handlers.set(event, list);
    return this;
  }
  emit(event, ...args) {
    for (const cb of this.handlers.get(event) ?? []) cb(...args);
  }
  send(data) {
    if (this.sentThrows) throw new Error("send boom");
    this.sent.push(data);
  }
  sentThrows = false;
  close() {
    this.closed = true;
    if (this.closeThrows) throw new Error("close boom");
  }
  closeThrows = false;
  terminate() {
    this.terminated = true;
    if (this.terminateThrows) throw new Error("terminate boom");
  }
  terminateThrows = false;
  get lastSent() {
    const raw = this.sent[this.sent.length - 1];
    return raw ? JSON.parse(raw) : undefined;
  }
  get sentOps() {
    return this.sent.map((s) => JSON.parse(s).op);
  }
}
class FakeSocket {
  static instances = [];
  written = [];
  ended = false;
  destroyed = false;
  destroyErr;
  connectArgs;
  handlers = new Map();
  constructor(connectArgs) {
    this.connectArgs = connectArgs;
    FakeSocket.instances.push(this);
  }
  on(event, cb) {
    const list = this.handlers.get(event) ?? [];
    list.push(cb);
    this.handlers.set(event, list);
    return this;
  }
  emit(event, ...args) {
    for (const cb of this.handlers.get(event) ?? []) cb(...args);
  }
  write(buf) {
    this.written.push(buf);
  }
  end() {
    this.ended = true;
  }
  destroy(err) {
    this.destroyed = true;
    this.destroyErr = err;
  }
}
vi.mock("ws", () => ({
  WebSocket: vi.fn(function (url, protocols, options) {
    return new FakeWebSocket(url, protocols, options);
  }),
}));
const netConnect = vi.fn((opts) => new FakeSocket(opts));
const dnsLookup = vi.fn();
vi.mock("node:dns", () => ({
  lookup: dnsLookup,
}));
vi.mock("node:net", () => ({
  isIP: (host) => (/^[0-9.]+$/.test(host) ? 4 : host.includes(":") ? 6 : 0),
  connect: (opts) => netConnect(opts),
}));
const ORIGINAL_ENV = {
  ...process.env,
};
async function loadAgent(env = {}) {
  process.env.BASTION_TOKEN = "iwb_test_token";
  process.env.INFRAWRENCH_URL = "wss://example.test/api/bastions/agent";
  delete process.env.HEARTBEAT_TIMEOUT_MS;
  delete process.env.VERBOSE;
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  vi.resetModules();
  FakeWebSocket.instances = [];
  FakeSocket.instances = [];
  await import("./entry.mjs");
  const ws = FakeWebSocket.instances[0];
  if (!ws && !exitSpy.mock.calls.length) throw new Error("no WebSocket created");
  return ws;
}
let logSpy;
let errSpy;
let exitSpy;
beforeEach(() => {
  vi.useFakeTimers();
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  exitSpy = vi.spyOn(process, "exit").mockImplementation(() => undefined);
});
afterEach(() => {
  process.removeAllListeners("SIGTERM");
  process.removeAllListeners("SIGINT");
  vi.useRealTimers();
  vi.restoreAllMocks();
  process.env = {
    ...ORIGINAL_ENV,
  };
});
describe("bootstrap / required env", () => {
  it("connects with the bearer token and subprotocol", async () => {
    const ws = await loadAgent();
    expect(ws.url).toBe("wss://example.test/api/bastions/agent");
    expect(ws.protocols).toEqual(["infrawrench-bastion-v1"]);
    expect(ws.options.headers.authorization).toBe("Bearer iwb_test_token");
  });
  it("exits(1) when BASTION_TOKEN is missing", async () => {
    await loadAgent({
      BASTION_TOKEN: undefined,
    });
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errSpy).toHaveBeenCalledWith("[bastion-agent] missing required env: BASTION_TOKEN");
  });
  it("registers SIGTERM/SIGINT handlers", async () => {
    await loadAgent();
    expect(process.listenerCount("SIGTERM")).toBeGreaterThan(0);
    expect(process.listenerCount("SIGINT")).toBeGreaterThan(0);
  });
});
describe("handshake & heartbeat", () => {
  it("sends agent-info on open and starts the heartbeat", async () => {
    const ws = await loadAgent();
    ws.emit("open");
    expect(ws.lastSent).toEqual({
      op: "agent-info",
      agentVersion: "0.3.0",
    });
    ws.sent.length = 0;
    vi.advanceTimersByTime(10_000);
    expect(ws.sentOps).toContain("ping");
  });
  it("terminates the socket on heartbeat timeout", async () => {
    const ws = await loadAgent({
      HEARTBEAT_TIMEOUT_MS: "5000",
    });
    ws.emit("open");
    vi.advanceTimersByTime(10_000);
    expect(ws.terminated).toBe(true);
  });
  it("swallows a throw from terminate() on heartbeat timeout", async () => {
    const ws = await loadAgent({
      HEARTBEAT_TIMEOUT_MS: "5000",
    });
    ws.emit("open");
    ws.terminateThrows = true;
    expect(() => vi.advanceTimersByTime(10_000)).not.toThrow();
    expect(ws.terminated).toBe(true);
  });
  it("keeps sending pings while traffic keeps the peer alive", async () => {
    const ws = await loadAgent();
    ws.emit("open");
    ws.sent.length = 0;
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(9_000);
      ws.emit(
        "message",
        JSON.stringify({
          op: "pong",
        }),
      );
    }
    vi.advanceTimersByTime(10_000);
    expect(ws.sentOps).toContain("ping");
    expect(ws.terminated).toBe(false);
  });
});
describe("message handling", () => {
  async function open() {
    const ws = await loadAgent();
    ws.emit("open");
    ws.sent.length = 0;
    return ws;
  }
  function helloFor(ws, allowlist) {
    ws.emit(
      "message",
      JSON.stringify({
        op: "hello",
        protocolVersion: 1,
        allowlist,
        heartbeatMs: 30000,
      }),
    );
  }
  it("ignores malformed JSON without throwing", async () => {
    const ws = await open();
    expect(() => ws.emit("message", "{bad json")).not.toThrow();
    expect(ws.sent.length).toBe(0);
  });
  it("ignores unknown ops", async () => {
    const ws = await open();
    ws.emit(
      "message",
      JSON.stringify({
        op: "totally-unknown",
      }),
    );
    expect(ws.sent.length).toBe(0);
  });
  it("responds to ping with pong", async () => {
    const ws = await open();
    ws.emit(
      "message",
      JSON.stringify({
        op: "ping",
      }),
    );
    expect(ws.lastSent).toEqual({
      op: "pong",
    });
  });
  it("ignores pong", async () => {
    const ws = await open();
    ws.emit(
      "message",
      JSON.stringify({
        op: "pong",
      }),
    );
    expect(ws.sent.length).toBe(0);
  });
  it("rejects opening a non-allowlisted destination", async () => {
    const ws = await open();
    helloFor(ws, ["allowed.example.com"]);
    ws.sent.length = 0;
    ws.emit(
      "message",
      JSON.stringify({
        op: "open",
        streamId: 1,
        host: "evil.com",
        port: 443,
      }),
    );
    expect(ws.lastSent).toMatchObject({
      op: "open-failed",
      streamId: 1,
    });
    expect(netConnect).not.toHaveBeenCalled();
  });
  describe("a host an account configured", () => {
    function lookupOf(socket) {
      return socket.connectArgs.lookup;
    }
    function dnsAnswers(...addresses) {
      dnsLookup.mockImplementation((_hostname, _options, callback) =>
        callback(
          null,
          addresses.map((address) => ({
            address,
            family: 4,
          })),
        ),
      );
    }
    async function opened(host) {
      const ws = await loadAgent();
      helloFor(ws, [`public:${host}`]);
      ws.emit(
        "message",
        JSON.stringify({
          op: "open",
          streamId: 1,
          host,
          port: 8200,
        }),
      );
      return ws;
    }
    it("dials a name through the resolver that checks it", async () => {
      await opened("vault.acme.example");
      expect(FakeSocket.instances).toHaveLength(1);
      expect(FakeSocket.instances[0].connectArgs).toMatchObject({
        host: "vault.acme.example",
        port: 8200,
      });
    });
    it("hands a public answer on, in the shape the socket asked for", async () => {
      await opened("vault.acme.example");
      dnsAnswers("93.184.216.34", "1.1.1.1");
      const lookup = lookupOf(FakeSocket.instances[0]);
      const all = vi.fn();
      lookup(
        "vault.acme.example",
        {
          all: true,
        },
        all,
      );
      expect(all).toHaveBeenCalledWith(null, [
        {
          address: "93.184.216.34",
          family: 4,
        },
        {
          address: "1.1.1.1",
          family: 4,
        },
      ]);
      const one = vi.fn();
      lookup("vault.acme.example", {}, one);
      expect(one).toHaveBeenCalledWith(null, "93.184.216.34", 4);
    });
    it.each(["169.254.169.254", "10.0.0.5", "127.0.0.1", "192.168.1.1", "100.64.0.1"])(
      "fails the dial when the name resolves to %s",
      async (address) => {
        await opened("rebind.acme.example");
        dnsAnswers(address);
        const callback = vi.fn();
        lookupOf(FakeSocket.instances[0])(
          "rebind.acme.example",
          {
            all: true,
          },
          callback,
        );
        expect(callback.mock.calls[0][0].message).toMatch(/non-public address/);
      },
    );
    it("fails the dial when only one of the answers is private", async () => {
      await opened("straddle.acme.example");
      dnsAnswers("93.184.216.34", "169.254.169.254");
      const callback = vi.fn();
      lookupOf(FakeSocket.instances[0])("straddle.acme.example", {}, callback);
      expect(callback.mock.calls[0][0].message).toMatch(/non-public address/);
    });
    it("passes a resolver failure on", async () => {
      await opened("nx.acme.example");
      dnsLookup.mockImplementation((_hostname, _options, callback) =>
        callback(new Error("ENOTFOUND")),
      );
      const callback = vi.fn();
      lookupOf(FakeSocket.instances[0])("nx.acme.example", {}, callback);
      expect(callback.mock.calls[0][0].message).toBe("ENOTFOUND");
    });
    it.each(["169.254.169.254", "10.0.0.5", "127.0.0.1", "::1", "fe80::1", "::ffff:10.0.0.5"])(
      "refuses the address %s without dialling, because no lookup would run",
      async (host) => {
        const ws = await opened(host);
        expect(FakeSocket.instances).toHaveLength(0);
        expect(ws.lastSent).toEqual({
          op: "open-failed",
          streamId: 1,
          reason: `${host} is not a public address`,
        });
      },
    );
    it("dials a public address as it is", async () => {
      await opened("93.184.216.34");
      expect(FakeSocket.instances).toHaveLength(1);
    });
    it("does not treat the entry as a wildcard", async () => {
      const ws = await loadAgent();
      helloFor(ws, ["public:vault.acme.example"]);
      ws.emit(
        "message",
        JSON.stringify({
          op: "open",
          streamId: 1,
          host: "sub.vault.acme.example",
          port: 443,
        }),
      );
      expect(FakeSocket.instances).toHaveLength(0);
      expect(ws.lastSent).toMatchObject({
        op: "open-failed",
      });
    });
    describe("a name one label under it, for a field marked providerHostSubdomains", () => {
      async function openUnder(entry, host) {
        const ws = await loadAgent();
        helloFor(ws, [`public:${entry}`]);
        ws.emit(
          "message",
          JSON.stringify({
            op: "open",
            streamId: 1,
            host,
            port: 443,
          }),
        );
        return ws;
      }
      it("dials a bucket's name through the resolver that checks it", async () => {
        await openUnder("*.s3.acme.example", "my-bucket.s3.acme.example");
        expect(FakeSocket.instances).toHaveLength(1);
        expect(FakeSocket.instances[0].connectArgs).toMatchObject({
          host: "my-bucket.s3.acme.example",
          port: 443,
        });
        expect(FakeSocket.instances[0].connectArgs).toHaveProperty("lookup");
      });
      it("matches regardless of case", async () => {
        await openUnder("*.S3.Acme.Example", "My-Bucket.s3.ACME.example");
        expect(FakeSocket.instances).toHaveLength(1);
      });
      it.each(["169.254.169.254", "10.0.0.5", "127.0.0.1", "fd00:ec2::254"])(
        "fails the dial when the bucket's name resolves to %s",
        async (address) => {
          await openUnder("*.s3.acme.example", "rebind.s3.acme.example");
          dnsAnswers(address);
          const callback = vi.fn();
          lookupOf(FakeSocket.instances[0])(
            "rebind.s3.acme.example",
            {
              all: true,
            },
            callback,
          );
          expect(callback.mock.calls[0][0].message).toMatch(/non-public address/);
        },
      );
      it.each([
        ["two labels deep", "*.s3.acme.example", "a.b.s3.acme.example"],
        ["the host itself, which needs its own entry", "*.s3.acme.example", "s3.acme.example"],
        ["a sibling", "*.s3.acme.example", "bucket.s4.acme.example"],
        ["a name that only ends the same way", "*.s3.acme.example", "bucket.evils3.acme.example"],
        ["an empty label", "*.s3.acme.example", ".s3.acme.example"],
        ["a label that is not a hostname label", "*.s3.acme.example", "a*b.s3.acme.example"],
        ["a two-label base", "*.acme.example", "bucket.acme.example"],
        ["a public suffix", "*.co.uk", "acme.co.uk"],
        ["an IPv4 base", "*.93.184.216.34", "1.93.184.216.34"],
        ["a base ending in a number", "*.2.3.4", "1.2.3.4"],
        ["a base ending in a hex number", "*.a.b.0x10", "c.a.b.0x10"],
        ["an IPv6 base", "*.2606:4700::1111", "a.2606:4700::1111"],
        ["a wildcard inside the base", "*.*.acme.example", "a.b.acme.example"],
      ])("refuses %s", async (_label, entry, host) => {
        const ws = await openUnder(entry, host);
        expect(FakeSocket.instances).toHaveLength(0);
        expect(ws.lastSent).toEqual({
          op: "open-failed",
          streamId: 1,
          reason: `destination not allowlisted: ${host}`,
        });
      });
    });
    it("leaves a host the plugin declared to the system resolver, as before", async () => {
      const ws = await loadAgent();
      helloFor(ws, ["api.aws.com"]);
      ws.emit(
        "message",
        JSON.stringify({
          op: "open",
          streamId: 1,
          host: "api.aws.com",
          port: 443,
        }),
      );
      expect(FakeSocket.instances[0].connectArgs).not.toHaveProperty("lookup");
    });
  });
  it("opens an exact-match allowlisted destination and reports opened", async () => {
    const ws = await open();
    helloFor(ws, ["api.aws.com"]);
    ws.sent.length = 0;
    ws.emit(
      "message",
      JSON.stringify({
        op: "open",
        streamId: 7,
        host: "API.AWS.com",
        port: 443,
      }),
    );
    expect(netConnect).toHaveBeenCalledWith({
      host: "API.AWS.com",
      port: 443,
      allowHalfOpen: true,
    });
    const sock = FakeSocket.instances[FakeSocket.instances.length - 1];
    sock.emit("connect");
    expect(ws.lastSent).toEqual({
      op: "opened",
      streamId: 7,
    });
  });
  it("matches wildcard suffix allowlist entries", async () => {
    const ws = await open();
    helloFor(ws, ["*.amazonaws.com"]);
    ws.sent.length = 0;
    ws.emit(
      "message",
      JSON.stringify({
        op: "open",
        streamId: 2,
        host: "ec2.us-east-1.amazonaws.com",
        port: 443,
      }),
    );
    expect(netConnect).toHaveBeenCalled();
  });
  it("forwards socket data as base64 to the backend", async () => {
    const ws = await open();
    helloFor(ws, ["api.aws.com"]);
    ws.emit(
      "message",
      JSON.stringify({
        op: "open",
        streamId: 3,
        host: "api.aws.com",
        port: 443,
      }),
    );
    ws.sent.length = 0;
    const sock = FakeSocket.instances[FakeSocket.instances.length - 1];
    sock.emit("data", Buffer.from("hello"));
    expect(ws.lastSent).toEqual({
      op: "data",
      streamId: 3,
      data: Buffer.from("hello").toString("base64"),
    });
  });
  it("surfaces a soft close when the remote ends the read side", async () => {
    const ws = await open();
    helloFor(ws, ["api.aws.com"]);
    ws.emit(
      "message",
      JSON.stringify({
        op: "open",
        streamId: 4,
        host: "api.aws.com",
        port: 443,
      }),
    );
    ws.sent.length = 0;
    const sock = FakeSocket.instances[FakeSocket.instances.length - 1];
    sock.emit("end");
    expect(ws.lastSent).toEqual({
      op: "close",
      streamId: 4,
    });
  });
  it("reports open-failed when the socket errors", async () => {
    const ws = await open();
    helloFor(ws, ["api.aws.com"]);
    ws.emit(
      "message",
      JSON.stringify({
        op: "open",
        streamId: 5,
        host: "api.aws.com",
        port: 443,
      }),
    );
    ws.sent.length = 0;
    const sock = FakeSocket.instances[FakeSocket.instances.length - 1];
    sock.emit("error", new Error("ECONNREFUSED"));
    expect(ws.lastSent).toMatchObject({
      op: "open-failed",
      streamId: 5,
      reason: "ECONNREFUSED",
    });
  });
  it("writes inbound data to the matching stream socket", async () => {
    const ws = await open();
    helloFor(ws, ["api.aws.com"]);
    ws.emit(
      "message",
      JSON.stringify({
        op: "open",
        streamId: 6,
        host: "api.aws.com",
        port: 443,
      }),
    );
    const sock = FakeSocket.instances[FakeSocket.instances.length - 1];
    const payload = Buffer.from("payload").toString("base64");
    ws.emit(
      "message",
      JSON.stringify({
        op: "data",
        streamId: 6,
        data: payload,
      }),
    );
    expect(sock.written[0].toString()).toBe("payload");
  });
  it("ignores inbound data for an unknown stream", async () => {
    const ws = await open();
    expect(() =>
      ws.emit(
        "message",
        JSON.stringify({
          op: "data",
          streamId: 999,
          data: "AA==",
        }),
      ),
    ).not.toThrow();
  });
  it("ends the stream socket on an end op", async () => {
    const ws = await open();
    helloFor(ws, ["api.aws.com"]);
    ws.emit(
      "message",
      JSON.stringify({
        op: "open",
        streamId: 8,
        host: "api.aws.com",
        port: 443,
      }),
    );
    const sock = FakeSocket.instances[FakeSocket.instances.length - 1];
    ws.emit(
      "message",
      JSON.stringify({
        op: "end",
        streamId: 8,
      }),
    );
    expect(sock.ended).toBe(true);
  });
  it("ignores end for an unknown stream", async () => {
    const ws = await open();
    expect(() =>
      ws.emit(
        "message",
        JSON.stringify({
          op: "end",
          streamId: 12345,
        }),
      ),
    ).not.toThrow();
  });
  it("destroys a stream socket with reason on close op", async () => {
    const ws = await open();
    helloFor(ws, ["api.aws.com"]);
    ws.emit(
      "message",
      JSON.stringify({
        op: "open",
        streamId: 9,
        host: "api.aws.com",
        port: 443,
      }),
    );
    const sock = FakeSocket.instances[FakeSocket.instances.length - 1];
    ws.emit(
      "message",
      JSON.stringify({
        op: "close",
        streamId: 9,
        reason: "cancelled",
      }),
    );
    expect(sock.destroyed).toBe(true);
    expect(sock.destroyErr?.message).toBe("cancelled");
  });
  it("destroys a stream socket without reason on close op", async () => {
    const ws = await open();
    helloFor(ws, ["api.aws.com"]);
    ws.emit(
      "message",
      JSON.stringify({
        op: "open",
        streamId: 10,
        host: "api.aws.com",
        port: 443,
      }),
    );
    const sock = FakeSocket.instances[FakeSocket.instances.length - 1];
    ws.emit(
      "message",
      JSON.stringify({
        op: "close",
        streamId: 10,
      }),
    );
    expect(sock.destroyed).toBe(true);
    expect(sock.destroyErr).toBeUndefined();
  });
  it("ignores close for an unknown stream", async () => {
    const ws = await open();
    expect(() =>
      ws.emit(
        "message",
        JSON.stringify({
          op: "close",
          streamId: 404,
        }),
      ),
    ).not.toThrow();
  });
  it("emits verbose logs when VERBOSE=1", async () => {
    const ws = await loadAgent({
      VERBOSE: "1",
    });
    ws.emit("open");
    helloFor(ws, ["api.aws.com"]);
    ws.emit(
      "message",
      JSON.stringify({
        op: "open",
        streamId: 11,
        host: "api.aws.com",
        port: 443,
      }),
    );
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining("[bastion-agent"),
      expect.stringContaining("open stream 11"),
    );
  });
});
describe("send() edge cases", () => {
  it("does not send when the socket is not OPEN", async () => {
    const ws = await loadAgent();
    ws.emit("open");
    ws.sent.length = 0;
    ws.readyState = FakeWebSocket.CLOSED;
    ws.emit(
      "message",
      JSON.stringify({
        op: "ping",
      }),
    );
    expect(ws.sent.length).toBe(0);
  });
  it("logs but does not throw when ws.send throws", async () => {
    const ws = await loadAgent();
    ws.emit("open");
    ws.sentThrows = true;
    expect(() =>
      ws.emit(
        "message",
        JSON.stringify({
          op: "ping",
        }),
      ),
    ).not.toThrow();
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining("[bastion-agent"),
      "send failed:",
      "send boom",
    );
  });
});
describe("ws close & reconnect", () => {
  it("destroys all streams and reconnects after the socket closes", async () => {
    const ws = await loadAgent();
    ws.emit("open");
    ws.emit(
      "message",
      JSON.stringify({
        op: "hello",
        protocolVersion: 1,
        allowlist: ["api.aws.com"],
        heartbeatMs: 30000,
      }),
    );
    ws.emit(
      "message",
      JSON.stringify({
        op: "open",
        streamId: 1,
        host: "api.aws.com",
        port: 443,
      }),
    );
    const sock = FakeSocket.instances[FakeSocket.instances.length - 1];
    ws.emit("close", 1006, Buffer.from("gone"));
    expect(sock.destroyed).toBe(true);
    expect(FakeWebSocket.instances.length).toBe(1);
    vi.advanceTimersByTime(2_000);
    expect(FakeWebSocket.instances.length).toBe(2);
  });
  it("logs ws errors without throwing", async () => {
    const ws = await loadAgent();
    expect(() => ws.emit("error", new Error("transport gone"))).not.toThrow();
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining("[bastion-agent"),
      "ws error:",
      "transport gone",
    );
  });
  it("resets backoff to the initial value after a sustained connection", async () => {
    const ws = await loadAgent();
    ws.emit("close", 1006, Buffer.from(""));
    vi.advanceTimersByTime(2_000);
    expect(FakeWebSocket.instances.length).toBe(2);
    vi.advanceTimersByTime(30_000);
    const ws2 = FakeWebSocket.instances[1];
    ws2.emit("close", 1006, Buffer.from(""));
    vi.advanceTimersByTime(2_000);
    expect(FakeWebSocket.instances.length).toBe(3);
  });
  it("removes the stream on a socket 'close' event", async () => {
    const ws = await loadAgent();
    ws.emit("open");
    ws.emit(
      "message",
      JSON.stringify({
        op: "hello",
        protocolVersion: 1,
        allowlist: ["api.aws.com"],
        heartbeatMs: 30000,
      }),
    );
    ws.emit(
      "message",
      JSON.stringify({
        op: "open",
        streamId: 1,
        host: "api.aws.com",
        port: 443,
      }),
    );
    const sock = FakeSocket.instances[FakeSocket.instances.length - 1];
    sock.emit("close");
    expect(() =>
      ws.emit(
        "message",
        JSON.stringify({
          op: "data",
          streamId: 1,
          data: "AA==",
        }),
      ),
    ).not.toThrow();
    expect(sock.written.length).toBe(0);
  });
  it("applies exponential backoff across repeated failures", async () => {
    const ws = await loadAgent();
    ws.emit("close", 1006, Buffer.from(""));
    vi.advanceTimersByTime(2_000);
    const ws2 = FakeWebSocket.instances[1];
    ws2.emit("close", 1006, Buffer.from(""));
    vi.advanceTimersByTime(2_000);
    expect(FakeWebSocket.instances.length).toBe(2);
    vi.advanceTimersByTime(2_000);
    expect(FakeWebSocket.instances.length).toBe(3);
  });
});
describe("shutdown", () => {
  it("closes the active connection and exits(0) on SIGTERM", async () => {
    const ws = await loadAgent();
    ws.emit("open");
    process.emit("SIGTERM");
    expect(ws.closed).toBe(true);
    vi.advanceTimersByTime(200);
    expect(exitSpy).toHaveBeenCalledWith(0);
  });
  it("does not reconnect after shutdown", async () => {
    const ws = await loadAgent();
    ws.emit("open");
    process.emit("SIGINT");
    vi.advanceTimersByTime(5_000);
    expect(FakeWebSocket.instances.length).toBe(1);
  });
  it("falls back to terminate when close() throws", async () => {
    const ws = await loadAgent();
    ws.emit("open");
    ws.closeThrows = true;
    process.emit("SIGTERM");
    expect(ws.terminated).toBe(true);
  });
  it("swallows errors when both close() and terminate() throw", async () => {
    const ws = await loadAgent();
    ws.emit("open");
    ws.closeThrows = true;
    ws.terminateThrows = true;
    expect(() => process.emit("SIGTERM")).not.toThrow();
  });
  it("close() is idempotent", async () => {
    const ws = await loadAgent();
    ws.emit("open");
    process.emit("SIGTERM");
    process.emit("SIGTERM");
    expect(ws.closed).toBe(true);
  });
});

describe("connection lifecycle", () => {
  it("cancels an outstanding retry on shutdown", async () => {
    const ws = await loadAgent();
    ws.emit("close", 1006, Buffer.from(""));
    process.emit("SIGTERM");
    vi.advanceTimersByTime(35000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(exitSpy).toHaveBeenCalledExactlyOnceWith(0);
  });

  it("does not reset backoff from a previously closed socket", async () => {
    await loadAgent();
    for (const wait of [2000, 4000, 8000, 16000]) {
      FakeWebSocket.instances.at(-1).emit("close", 1006, Buffer.from(""));
      vi.advanceTimersByTime(wait);
    }
    expect(FakeWebSocket.instances).toHaveLength(5);
    vi.advanceTimersByTime(3000);
    FakeWebSocket.instances.at(-1).emit("close", 1006, Buffer.from(""));
    vi.advanceTimersByTime(29999);
    expect(FakeWebSocket.instances).toHaveLength(5);
    vi.advanceTimersByTime(1);
    expect(FakeWebSocket.instances).toHaveLength(6);
  });

  it("keeps an active stream when a duplicate open or a late close arrives", async () => {
    const ws = await loadAgent();
    const send = (msg) => ws.emit("message", JSON.stringify(msg));
    const open = { op: "open", host: "api.example.test", port: 443, streamId: 1 };
    send({ op: "hello", protocolVersion: 1, allowlist: [open.host] });
    send(open);
    const first = FakeSocket.instances[0];
    send(open);
    expect(ws.lastSent).toMatchObject({ op: "open-failed", streamId: 1 });
    expect(FakeSocket.instances).toHaveLength(1);
    send({ op: "close", streamId: 1 });
    send(open);
    first.emit("close");
    send({ op: "data", streamId: 1, data: "aGk=" });
    expect(FakeSocket.instances.at(-1).written).toEqual([Buffer.from("hi")]);
  });

  it("clears the old host list on an incompatible hello", async () => {
    const ws = await loadAgent();
    const send = (msg) => ws.emit("message", JSON.stringify(msg));
    send({ op: "hello", protocolVersion: 1, allowlist: ["api.example.test"] });
    send({ op: "hello", protocolVersion: 2, allowlist: ["api.example.test"] });
    send({ op: "open", host: "api.example.test", port: 443, streamId: 1 });
    expect(ws.lastSent).toMatchObject({ op: "open-failed", streamId: 1 });
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it("fails the dial cleanly on an empty DNS response", async () => {
    const ws = await loadAgent();
    ws.emit(
      "message",
      JSON.stringify({ op: "hello", protocolVersion: 1, allowlist: ["public:api.example.test"] }),
    );
    ws.emit(
      "message",
      JSON.stringify({ op: "open", host: "api.example.test", port: 443, streamId: 1 }),
    );
    dnsLookup.mockImplementationOnce((_host, _opts, cb) => cb(null, []));
    const callback = vi.fn();
    FakeSocket.instances[0].connectArgs.lookup("api.example.test", { all: true }, callback);
    expect(callback.mock.calls[0][0].message).toContain("did not resolve");
  });
});
