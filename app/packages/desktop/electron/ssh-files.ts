import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import type { SFTPWrapper } from "ssh2";
import { withVerifiedSsh, type SshEndpoint, type VerifyHost } from "./ssh-exec";

/** No second connection with weaker trust for the SFTP side of a setup. */
export function verifiedFiles<T>(
  endpoint: SshEndpoint,
  verify: VerifyHost,
  action: (sftp: SFTPWrapper) => Promise<T>,
) {
  return withVerifiedSsh(
    endpoint,
    verify,
    (client) =>
      new Promise<T>((resolve, reject) => {
        client.sftp((error, sftp) => {
          if (error) {
            reject(error);
            return;
          }
          sftp.on("error", reject);
          void Promise.resolve()
            .then(() => action(sftp))
            .then(resolve, reject);
        });
      }),
    600_000,
  );
}

// A server may send more than it advertised via stat. Bound the actual stream.
export async function readRemote(sftp: SFTPWrapper, path: string, limit = 256 * 1024 * 1024) {
  return new Promise<Buffer>((resolve, reject) => {
    const stream = sftp.createReadStream(path);
    const chunks: Buffer[] = [];
    let total = 0;
    let finished = false;
    let opened = false;
    stream.once("open", () => {
      opened = true;
    });
    let issue: Error | undefined;
    stream.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > limit) {
        issue = new Error("Remote file exceeds the transfer limit.");
        stream.destroy();
        return;
      }
      chunks.push(chunk);
    });
    stream.once("end", () => {
      finished = true;
    });
    stream.on("error", (error: Error) => {
      issue ??= error;
      if (!opened) reject(issue);
    });
    // ssh2 closes the remote handle asynchronously, after the final data
    // event. Keep the transport open for that reply even on early abort.
    stream.once("close", () => {
      if (issue) reject(issue);
      else if (!finished) reject(new Error("Remote file was closed during transfer."));
      else resolve(Buffer.concat(chunks));
    });
  });
}

export async function writePrivateFile(sftp: SFTPWrapper, path: string, bytes: Uint8Array) {
  const pending = posix.join(posix.dirname(path), ".infrawrench-" + randomUUID());
  const write = sftp.createWriteStream(pending, { mode: 0o600, flags: "wx" });
  let created = false;
  try {
    await new Promise<void>((resolve, reject) => {
      write.once("open", () => {
        created = true;
      });
      write.once("close", resolve);
      write.once("error", reject);
      write.end(bytes);
    });
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error | null) => {
        if (error) reject(error);
        else resolve();
      };
      // Prefer atomic replacement, without ever opening a target symlink.
      try {
        sftp.ext_openssh_rename(pending, path, finish);
      } catch {
        sftp.rename(pending, path, finish);
      }
    });
  } catch (error) {
    if (created) await new Promise<void>((resolve) => sftp.unlink(pending, () => resolve()));
    throw error;
  }
}
