import { Client, type ConnectConfig } from "ssh2";
import { ONEPASSWORD_SENTINEL, PAGEANT_SENTINEL } from "./ssh-agent";
import { get1PasswordAgentPath } from "./onepassword-agent";

export function withAgentOverride(opts: ConnectConfig): ConnectConfig {
  if (opts.privateKey === PAGEANT_SENTINEL) {
    const { privateKey: _ignored, ...rest } = opts;
    return { ...rest, agent: "pageant" };
  }
  if (opts.privateKey === ONEPASSWORD_SENTINEL) {
    const sock = get1PasswordAgentPath();
    if (!sock) {
      throw new Error(
        "1Password SSH agent was selected but the agent socket could not be found. Enable the SSH agent in 1Password's Developer settings.",
      );
    }
    const { privateKey: _ignored, ...rest } = opts;
    return { ...rest, agent: sock };
  }
  return opts;
}

export interface SshEndpoint {
  host: string;
  port: number;
  username: string;
  privateKey: string;
}

export type VerifyHost = (key: Buffer, signal: AbortSignal) => Promise<void>;

/** Resolve the server identity before sending credentials or dispatching
 * the operation. Reject canceled prompts even when the answer arrives late. */
export function withVerifiedSsh<T>(
  endpoint: SshEndpoint,
  verify: VerifyHost,
  run: (client: Client) => Promise<T>,
  timeoutMs = 120000,
): Promise<T> {
  const opts = withAgentOverride(endpoint);
  return new Promise((resolve, reject) => {
    const client = new Client();
    const connection = new AbortController();
    const timer = setTimeout(() => fail(new Error("SSH command timed out.")), timeoutMs);
    function done() {
      if (connection.signal.aborted) return false;
      connection.abort();
      clearTimeout(timer);
      return true;
    }
    function fail(reason: unknown) {
      if (!done()) return;
      client.destroy();
      reject(reason);
    }
    client.on("error", fail);
    client.once("close", () =>
      fail(new Error("SSH connection closed before the command finished.")),
    );
    client.once("ready", () => {
      if (connection.signal.aborted) return;
      run(client).then((result) => {
        if (!done()) return;
        client.end();
        resolve(result);
      }, fail);
    });
    try {
      client.connect({
        ...opts,
        readyTimeout: 90000,
        hostVerifier: (key: Buffer, accept: (matches: boolean) => void) => {
          void Promise.resolve()
            .then(() => verify(key, connection.signal))
            .then(() => {
              if (!connection.signal.aborted) accept(true);
            }, fail);
        },
      });
    } catch (reason) {
      fail(reason);
    }
  });
}

type CommandOptions = {
  stdin?: string;
  timeoutMs?: number;
  onData?: (text: string) => Promise<void>;
};

type Execution = { stdout: string; stderr: string; code: number };

export async function runVerifiedCommand(
  endpoint: SshEndpoint,
  command: string,
  verify: VerifyHost,
  limit = 1024 * 1024,
  options: CommandOptions = {},
): Promise<Execution> {
  let delivered = Promise.resolve();
  const result = await withVerifiedSsh(
    endpoint,
    verify,
    (client) =>
      new Promise<Execution>((resolve, reject) => {
        client.exec(command, (err, channel) => {
          if (err) {
            reject(err);
            return;
          }
          const stdout: Buffer[] = [];
          const stderr: Buffer[] = [];
          let remaining = limit;
          let cut = false;
          function emit(text: string) {
            const send = options.onData;
            if (!text || !send) return;
            delivered = delivered.then(() => send(text));
            void delivered.catch(reject);
          }
          const collect = (out: Buffer[]) => {
            const decoder = new TextDecoder();
            return (data?: Buffer) => {
              if (!data) {
                emit(decoder.decode());
                return;
              }
              if (data.length > remaining) cut = true;
              if (remaining > 0) {
                const bytes = data.subarray(0, remaining);
                out.push(bytes);
                if (options.onData) emit(decoder.decode(bytes, { stream: true }));
              }
              remaining = Math.max(0, remaining - data.length);
            };
          };
          const acceptOut = collect(stdout);
          const acceptErr = collect(stderr);
          channel.on("data", acceptOut);
          channel.stderr.on("data", acceptErr);
          channel.on("error", reject);
          channel.once("close", (code?: number) => {
            acceptOut();
            acceptErr();
            resolve({
              stdout: Buffer.concat(stdout).toString("utf8") + (cut ? "\n[output truncated]" : ""),
              stderr: Buffer.concat(stderr).toString("utf8"),
              code: code ?? -1,
            });
          });
          if (options.stdin !== undefined) channel.end(options.stdin);
        });
      }),
    options.timeoutMs,
  );
  await delivered;
  return result;
}
