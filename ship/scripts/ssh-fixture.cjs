// Ephemeral loopback peer for the native Bun PTY tests. No OS login,
// user files, process execution or forwarding. Only the generated test key
// may connect, and the "shell" just echoes bytes plus window changes.
const path = require("node:path");
const ssh = require(
  require.resolve("ssh2", { paths: [path.resolve(__dirname, "../../app/packages/desktop")] }),
);
// About 1 in 270 of ssh2's own Ed25519 keys cannot be read back.
function readableKeys() {
  for (;;) {
    const pair = ssh.utils.generateKeyPairSync("ed25519");
    if (!(ssh.utils.parseKey(pair.private) instanceof Error)) return pair;
  }
}
const host = readableKeys();
const client = readableKeys();
const publicKey = ssh.utils.parseKey(client.public);
const connections = new Set();
// One in-memory file. Simulate only SFTP methods used by the setup worker.
const files = new Map();
function serveFiles(sftp) {
  const { OPEN_MODE, STATUS_CODE } = ssh.utils.sftp;
  const denied = (id) => sftp.status(id, STATUS_CODE.FAILURE);
  const ok = (id) => sftp.status(id, STATUS_CODE.OK);
  sftp.on("OPEN", (id, path, flags, attrs) => {
    if (flags & OPEN_MODE.WRITE) {
      if (
        !path.startsWith("/tmp/.infrawrench-") ||
        (attrs.mode & 0o777) !== 0o600 ||
        !(flags & OPEN_MODE.EXCL) ||
        files.has(path)
      )
        return denied(id);
      files.set(path, Buffer.alloc(0));
    } else if (!files.has(path)) return denied(id);
    sftp.handle(id, Buffer.from(path));
  });
  sftp.on("WRITE", (id, file, offset, chunk) => {
    const path = file.toString();
    const data = files.get(path);
    if (!data || offset !== data.length || offset + chunk.length > 128000) return denied(id);
    files.set(path, Buffer.concat([data, chunk]));
    ok(id);
  });
  sftp.on("READ", (id, file, offset, size) => {
    const data = files.get(file.toString());
    if (!data) return denied(id);
    if (offset >= data.length) return sftp.status(id, STATUS_CODE.EOF);
    sftp.data(id, data.subarray(offset, offset + size));
  });
  sftp.on("CLOSE", ok);
  sftp.on("FSTAT", (id, file) =>
    sftp.attrs(id, { size: files.get(file.toString())?.length ?? 0, mode: 0o100600 }),
  );
  sftp.on("RENAME", (id, from, to) => {
    if (!files.has(from) || to !== "/tmp/test") return denied(id);
    files.set(to, files.get(from));
    files.delete(from);
    ok(id);
  });
  sftp.on("REMOVE", (id, path) => (files.delete(path) ? ok(id) : denied(id)));
}
const server = new ssh.Server({ hostKeys: [host.private] }, (conn) => {
  connections.add(conn);
  conn.on("close", () => connections.delete(conn));
  conn.on("error", () => conn.end());
  conn.on("authentication", (ctx) => {
    if (
      ctx.method === "publickey" &&
      ctx.username === "fixture" &&
      publicKey.getPublicSSH().equals(ctx.key.data) &&
      (!ctx.signature || publicKey.verify(ctx.blob, ctx.signature) === true)
    )
      ctx.accept();
    else ctx.reject();
  });
  conn.on("ready", () =>
    conn.on("session", (accept) => {
      const session = accept();
      let current;
      let geometry;
      session.on("pty", (accept, _, info) => {
        geometry = [info.cols, info.rows].join("x");
        accept();
      });
      session.on("window-change", (accept, _, info) => {
        accept?.();
        current?.write([info.cols, info.rows].join("x") + "\r\n");
      });
      session.on("sftp", (accept) => serveFiles(accept()));
      session.on("exec", (accept, reject, info) => {
        if (info.command !== "sh -s" && info.command !== "report") return reject();
        const channel = accept();
        if (info.command === "sh -s") {
          let bytes = 0;
          channel.on("data", (chunk) => {
            bytes += chunk.length;
          });
          channel.on("end", () => {
            channel.write(String(bytes));
            channel.exit(0);
            channel.end();
          });
        } else {
          const data = Buffer.from("step π");
          channel.write(data.subarray(0, 6));
          channel.write(data.subarray(6));
          channel.exit(0);
          channel.end();
        }
      });
      session.on("shell", (accept) => {
        current = accept();
        current.on("data", (chunk) => current.write(chunk));
        current.write("connected " + geometry + "\r\n");
      });
    }),
  );
});
server.listen(0, "127.0.0.1", () => {
  process.stdout.write(
    JSON.stringify({ port: server.address().port, privateKey: client.private }) + "\n",
  );
});
function finish() {
  for (const connection of connections) connection.end();
  server.close();
}
process.stdin.on("end", finish).resume();
setTimeout(finish, 10000).unref();
