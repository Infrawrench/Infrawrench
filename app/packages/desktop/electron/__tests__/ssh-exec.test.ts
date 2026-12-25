import { afterEach, expect, it, vi } from "vitest";
import { runVerifiedCommand, withAgentOverride } from "../ssh-exec";
import { PAGEANT_SENTINEL } from "../ssh-agent";

const fake = await vi.hoisted(async () => {
  const { EventEmitter } = await import("node:events");
  type Config = { hostVerifier: (key: Buffer, done: (accept: boolean) => void) => void };
  class Channel extends EventEmitter {
    stderr = new EventEmitter();
  }
  const commands: string[] = [];
  class Client extends EventEmitter {
    static last: Client;
    channel = new Channel();
    closed = false;
    connect(opts: Config) {
      Client.last = this;
      opts.hostVerifier(Buffer.from("server key"), (yes) => {
        if (yes) this.emit("ready");
      });
    }
    destroy() {
      this.closed = true;
      this.emit("close");
    }
    end() {
      this.destroy();
    }
    exec(command: string, reply: (err: undefined, stream: Channel) => void) {
      commands.push(command);
      reply(undefined, this.channel);
    }
  }
  return { commands, Client };
});
vi.mock("ssh2", () => ({ Client: fake.Client }));
const endpoint = { host: "fixture.invalid", port: 22, username: "guest", privateKey: "unused" };
afterEach(() => {
  vi.useRealTimers();
  fake.commands.length = 0;
});

it("requires host-key approval before sending one command and preserves split UTF-8 output", async () => {
  let approve!: () => void;
  const pending = new Promise<void>((resolve) => {
    approve = resolve;
  });
  const verify = vi.fn(() => pending);
  const command = "uname -r";
  const result = runVerifiedCommand(endpoint, command, verify);
  await Promise.resolve();
  expect(verify).toHaveBeenCalledWith(Buffer.from("server key"), expect.any(AbortSignal));
  expect(fake.commands).toEqual([]);
  approve();
  await vi.waitFor(() => expect(fake.commands).toEqual([command]));
  const bytes = Buffer.from("⇢ ok");
  const { channel } = fake.Client.last;
  channel.emit("data", bytes.subarray(0, 2));
  channel.emit("data", bytes.subarray(2));
  channel.stderr.emit("data", Buffer.from("note"));
  channel.emit("close", 3);
  expect(await result).toEqual({ stdout: "⇢ ok", stderr: "note", code: 3 });
  expect(fake.Client.last.closed).toBe(true);
});
it("keeps a rejected host from executing the command", async () => {
  await expect(
    runVerifiedCommand(endpoint, "uptime", async () => {
      throw Error("rejected");
    }),
  ).rejects.toThrow("rejected");
  expect(fake.commands).toEqual([]);
  expect(fake.Client.last.closed).toBe(true);
});
it("invalidates a pending review on timeout", async () => {
  vi.useFakeTimers();
  let active: AbortSignal | undefined;
  const result = runVerifiedCommand(endpoint, "uptime", async (_, signal) => {
    active = signal;
    await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
  });
  const failed = expect(result).rejects.toThrow("timed out");
  await vi.advanceTimersByTimeAsync(120000);
  await failed;
  expect(active?.aborted).toBe(true);
  expect(fake.commands).toEqual([]);
  expect(fake.Client.last.closed).toBe(true);
});
it("bounds combined output and does not silently mark a missing exit status successful", async () => {
  const result = runVerifiedCommand(endpoint, "status", async () => {}, 5);
  await vi.waitFor(() => expect(fake.commands).toHaveLength(1));
  const { channel } = fake.Client.last;
  channel.emit("data", Buffer.from("ok"));
  channel.stderr.emit("data", Buffer.from("testing"));
  channel.emit("close");
  expect(await result).toEqual({ stdout: "ok\n[output truncated]", stderr: "tes", code: -1 });
});
it("keeps agent sentinels out of private key parsing", () => {
  expect(withAgentOverride({ host: "example.invalid", privateKey: PAGEANT_SENTINEL })).toEqual({
    host: "example.invalid",
    agent: "pageant",
  });
});
