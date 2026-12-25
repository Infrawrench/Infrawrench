/**
 * SSH command execution via ssh2: used by the connect/env-deploy API.
 */
import { StringDecoder } from "node:string_decoder";
import ssh2 from "ssh2";
import { eq, and } from "drizzle-orm";

const { Client: SshClient } = ssh2;
// Re-establish the class's dual value/type nature lost by destructuring.
type SshClient = InstanceType<typeof SshClient>;
import type { HostPluginClient, SshConfig } from "@infrawrench/plugin-base";
import { db } from "../db/client";
import { sshKeys } from "../db/schema";
import { decrypt, buildAad } from "./encryption";
import { HostKeyTrustRequiredError, makeHostKeyVerifier } from "./ssh-host-keys";
import { resolveSafeHost } from "./host-validation";

/**
 * Resolve an SSH config for an SFTP/SSH-exec request:
 * - if the plugin natively exposes `getSshConfig()` (e.g. Fly, Hetzner), use that
 * - otherwise fall back to the org SSH key + host (sshEndpoint-based resources like EC2)
 */
export async function resolveSshConfig(
  client: HostPluginClient,
  organizationId: string,
  input: { sshKeyId?: string; sshHost?: string; sshUsername?: string },
): Promise<SshConfig> {
  const pluginConfig = client.getSshConfig?.();
  if (pluginConfig) return pluginConfig;

  if (!input.sshKeyId || !input.sshHost) {
    throw new Error("Plugin does not support SSH and no SSH key/host provided");
  }

  const [keyRow] = await db
    .select({
      encryptedPrivateKey: sshKeys.encryptedPrivateKey,
      privateKeyIv: sshKeys.privateKeyIv,
    })
    .from(sshKeys)
    .where(and(eq(sshKeys.id, input.sshKeyId), eq(sshKeys.organizationId, organizationId)))
    .limit(1);
  if (!keyRow) throw new Error("SSH key not found");
  if (!keyRow.encryptedPrivateKey || !keyRow.privateKeyIv) {
    throw new Error("SSH key has no private key data");
  }
  const privateKey = await decrypt(
    keyRow.encryptedPrivateKey,
    keyRow.privateKeyIv,
    buildAad("sshKey", input.sshKeyId, "privateKey"),
  );
  return {
    host: input.sshHost,
    port: 22,
    username: input.sshUsername ?? "root",
    privateKey,
  };
}

export interface SshExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/**
 * Transport override for a destination the caller has already vetted.
 *
 * `dialAddress` is the IP literal `resolveSafeHost` cleared: the socket goes
 * there, so the name is resolved exactly once and a short-TTL record cannot
 * swap in an internal address between the check and the connect. Host-key
 * identity deliberately stays `config.host`: pins live in `ssh_host_keys`
 * keyed by (host, port), so verifying against the IP would invalidate every
 * existing trust record and re-prompt the operator on a host they already
 * trust. When it is omitted, {@link sshExec} and {@link sshExecCapture} vet
 * `config.host` themselves and dial the address that cleared.
 */
export interface SshDialOptions {
  dialAddress?: string | undefined;
}

/** The address to open the socket to: the caller's vetted one, or vet it here. */
function vetDialAddress(config: SshConfig, dial?: SshDialOptions): Promise<string> {
  return dial?.dialAddress ? Promise.resolve(dial.dialAddress) : resolveSafeHost(config.host);
}

/** Caps for fan-out style captures: bound memory when many hosts stream at once. */
const CAPTURE_MAX_BYTES = 256 * 1024;
const CAPTURE_READY_TIMEOUT_MS = 30_000;
const CAPTURE_COMMAND_TIMEOUT_MS = 120_000;

/**
 * Append `data` to `chunks`, keeping the total at or under CAPTURE_MAX_BYTES.
 * Counts bytes (not string length) so multi-byte output can't blow past the
 * cap, and truncates an oversized chunk rather than admitting it whole.
 * Returns the new byte total.
 */
function appendCapped(chunks: Buffer[], bytes: number, data: Buffer): number {
  const remaining = CAPTURE_MAX_BYTES - bytes;
  if (remaining <= 0) return bytes;
  const slice = data.byteLength > remaining ? data.subarray(0, remaining) : data;
  chunks.push(slice);
  return bytes + slice.byteLength;
}

/**
 * Decode capped chunks as UTF-8. StringDecoder#write without a matching end()
 * simply withholds a multi-byte character the cap clipped mid-sequence,
 * instead of emitting replacement characters that would push the decoded
 * string back over the byte budget.
 */
function decodeCapped(chunks: Buffer[]): string {
  return new StringDecoder("utf8").write(Buffer.concat(chunks));
}

/**
 * Execute a single command over SSH and capture stdout, stderr, and the exit
 * code. Unlike {@link sshExec}, a non-zero exit resolves normally: the caller
 * (fan-out) surfaces per-host exit codes instead of treating them as
 * transport errors. Still throws on SSH/connection failures (including
 * {@link HostKeyTrustRequiredError}) and when the command is killed by a
 * signal instead of exiting. Output is capped at 256 KiB per stream and the
 * command is abandoned after 2 minutes.
 */
export function sshExecCapture(
  organizationId: string,
  config: SshConfig,
  command: string,
  dial?: SshDialOptions,
): Promise<SshExecResult> {
  return new Promise((resolve, reject) => {
    const client = new SshClient();
    const hostKeyErrorRef = { value: null as HostKeyTrustRequiredError | null };
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      client.end();
      reject(new Error(`Command timed out after ${CAPTURE_COMMAND_TIMEOUT_MS / 1000}s`));
    }, CAPTURE_COMMAND_TIMEOUT_MS);
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    client.once("ready", () => {
      client.exec(command, (err, stream) => {
        if (err) {
          client.end();
          finish(() => reject(err));
          return;
        }
        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        stream.on("data", (data: Buffer) => {
          stdoutBytes = appendCapped(stdoutChunks, stdoutBytes, data);
        });
        stream.stderr.on("data", (data: Buffer) => {
          stderrBytes = appendCapped(stderrChunks, stderrBytes, data);
        });
        // ssh2 mirrors child_process here: close carries the numeric exit
        // status, or (null, "SIGKILL", …) when the command died to a signal,
        // or nothing at all when the channel closed without exit info. Only a
        // real numeric status may resolve: signal death is not exit 0.
        stream.on("close", (code: number | null | undefined, signal?: string | null) => {
          client.end();
          if (typeof code !== "number") {
            finish(() =>
              reject(
                new Error(
                  signal
                    ? `Command terminated by ${signal}`
                    : "Command ended without an exit status",
                ),
              ),
            );
            return;
          }
          finish(() =>
            resolve({
              stdout: decodeCapped(stdoutChunks),
              stderr: decodeCapped(stderrChunks),
              exitCode: code,
            }),
          );
        });
      });
    });
    client.once("error", (err) => {
      if (hostKeyErrorRef.value) {
        finish(() => reject(hostKeyErrorRef.value));
        return;
      }
      finish(() => reject(new Error(`SSH error: ${err.message}`)));
    });
    vetDialAddress(config, dial).then(
      (dialAddress) =>
        client.connect({
          // Socket to the vetted address; identity below stays the configured
          // host either way. See {@link SshDialOptions}.
          host: dialAddress,
          port: config.port,
          username: config.username,
          privateKey: config.privateKey,
          readyTimeout: CAPTURE_READY_TIMEOUT_MS,
          hostVerifier: makeHostKeyVerifier(
            organizationId,
            config.host,
            config.port,
            hostKeyErrorRef,
            "ssh",
          ),
        }),
      (err: unknown) => finish(() => reject(err)),
    );
  });
}

/** Execute a single command over SSH and return stdout. Throws on non-zero exit or SSH error. */
export function sshExec(
  organizationId: string,
  config: SshConfig,
  command: string,
  dial?: SshDialOptions,
  privateInput?: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const client = new SshClient();
    const hostKeyErrorRef = { value: null as HostKeyTrustRequiredError | null };
    client.once("ready", () => {
      client.exec(command, (err, stream) => {
        if (err) {
          client.end();
          reject(err);
          return;
        }
        let stdout = "";
        let stderr = "";
        stream.on("data", (data: Buffer) => {
          if (privateInput === undefined) stdout += data.toString();
        });
        stream.stderr.on("data", (data: Buffer) => {
          if (privateInput === undefined) stderr += data.toString();
        });
        stream.once("error", (error: Error) => {
          client.end();
          reject(
            privateInput === undefined ? error : new Error("Could not write the remote file."),
          );
        });
        stream.on("close", (code: number) => {
          client.end();
          if (code !== 0) {
            reject(new Error(`Command exited with code ${code}: ${stderr || stdout}`));
          } else {
            resolve(stdout);
          }
        });
        if (privateInput !== undefined) stream.end(privateInput);
      });
    });
    client.once("error", (err) => {
      // If the connection was aborted because of a host-key mismatch, report
      // that error rather than the generic ssh2 "All configured ..." message.
      if (hostKeyErrorRef.value) {
        reject(hostKeyErrorRef.value);
        return;
      }
      reject(new Error(`SSH error: ${err.message}`));
    });
    vetDialAddress(config, dial).then(
      (dialAddress) =>
        client.connect({
          // Socket to the vetted address; identity below stays the configured
          // host either way. See {@link SshDialOptions}.
          host: dialAddress,
          port: config.port,
          username: config.username,
          privateKey: config.privateKey,
          hostVerifier: makeHostKeyVerifier(
            organizationId,
            config.host,
            config.port,
            hostKeyErrorRef,
            "ssh",
          ),
        }),
      reject,
    );
  });
}
