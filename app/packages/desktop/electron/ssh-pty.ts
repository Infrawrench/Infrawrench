import { Client, utils } from "ssh2";
import { buildInProcessAgent } from "./ssh-shell-agent";
import type { SshEndpoint } from "./ssh-exec";

export function publicPart(privateKey: string) {
  const parsed = utils.parseKey(privateKey);
  if (parsed instanceof Error || Array.isArray(parsed) || !parsed.isPrivateKey()) {
    throw new Error("Expected one unencrypted SSH private key.");
  }
  return `${parsed.type} ${parsed.getPublicSSH().toString("base64")}`;
}

type Size = { rows: number; cols: number };

export interface PtySession {
  write(bytes: Buffer): void;
  resize(size: Size): void;
  close(): void;
}

export interface PtyEvents {
  verify(key: Buffer, signal: AbortSignal): Promise<void>;
  connected(session: PtySession): void;
  output(bytes: Buffer): void;
  closed(reason?: string): void;
}

// In the standalone desktop host there is no Electron IPC owner. The
// lifetime of the tab's private worker owns the transport and verification.
export function openVerifiedPty(
  endpoint: SshEndpoint,
  forward: boolean,
  size: Size,
  events: PtyEvents,
) {
  const client = new Client();
  const signal = new AbortController();
  const { host, port, username, privateKey } = endpoint;
  const stop = (reason?: string) => {
    if (signal.signal.aborted) return;
    signal.abort();
    client.destroy();
    events.closed(reason);
  };
  client.on("error", () => stop("SSH connection failed. Check the host and key."));
  client.once("close", () => stop());
  client.once("ready", () => {
    if (signal.signal.aborted) return;
    client.shell({ term: "xterm-256color", ...size }, (err, channel) => {
      if (err) {
        stop("Could not open a remote shell.");
        return;
      }
      if (signal.signal.aborted) {
        channel.destroy();
        return;
      }
      channel.once("close", () => stop());
      channel.on("error", () => stop("Remote shell disconnected."));
      channel.on("data", events.output);
      channel.stderr.on("data", events.output);
      events.connected({
        write(bytes) {
          if (signal.signal.aborted) return;
          if (channel.writableLength > 8 * 1024 * 1024) {
            stop("SSH connection is not accepting input.");
            return;
          }
          channel.write(bytes);
        },
        resize({ cols, rows }) {
          if (!signal.signal.aborted) channel.setWindow(rows, cols, 0, 0);
        },
        close: () => stop(),
      });
    });
  });
  const agent = forward ? buildInProcessAgent(privateKey) : null;
  if (forward && !agent) throw Error("The selected key cannot be forwarded.");
  try {
    client.connect({
      host,
      port,
      username,
      privateKey,
      ...(agent ? { agent, agentForward: true } : {}),
      readyTimeout: 90000,
      algorithms: { compress: ["zlib@openssh.com", "none"] },
      hostVerifier: (key: Buffer, accept: (matches: boolean) => void) => {
        void Promise.resolve()
          .then(() => events.verify(key, signal.signal))
          .then(
            () => {
              if (!signal.signal.aborted) accept(true);
            },
            () => {
              if (!signal.signal.aborted) {
                accept(false);
                stop("SSH host key was not accepted.");
              }
            },
          );
      },
    });
  } catch {
    stop("Could not open the SSH connection.");
  }
  return () => stop();
}
