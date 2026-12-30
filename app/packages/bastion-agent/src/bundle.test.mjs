import { spawn, spawnSync } from "node:child_process";
import { on, once } from "node:events";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { WebSocketServer } from "ws";

const entry = fileURLToPath(new URL("../dist/index.mjs", import.meta.url));
const loopback = "127.0.0.1";
const protocol = "infrawrench-bastion-v1";

// Both the package and the multi-arch image use scripts/build.sh. Check the
// actual artifact, including the esbuild banner and the bundled dependencies.
it("ships a parseable Node program", () => {
  expect(spawnSync(process.execPath, ["--check", entry]).status).toBe(0);
});

it("fails before dialing if enrollment is missing", () => {
  const result = spawnSync(process.execPath, [entry], { env: {}, encoding: "utf8" });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("missing required env: BASTION_TOKEN");
});

it("handshakes, applies the allowlist and relays bytes on loopback", async () => {
  const controller = new AbortController();
  const signal = controller.signal;
  const timer = setTimeout(() => controller.abort(), 8000);
  const sockets = new Set();
  const echo = createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    socket.pipe(socket);
  });
  const backend = new WebSocketServer({ host: loopback, port: 0 });
  let child;
  try {
    await Promise.all([once(backend, "listening"), once(echo.listen(0, loopback), "listening")]);
    const token = "iwb_loopback_test";
    const env = {
      BASTION_TOKEN: token,
      INFRAWRENCH_URL: "ws://" + loopback + ":" + backend.address().port + "/api/bastions/agent",
    };
    // The optional image test runs on a Linux Docker host, using the same
    // local fixtures and passing only these two ephemeral test variables.
    const image = process.env.BASTION_AGENT_TEST_IMAGE;
    child = image
      ? spawn(
          "docker",
          [
            "run",
            "--rm",
            "--network",
            "host",
            "-e",
            "BASTION_TOKEN",
            "-e",
            "INFRAWRENCH_URL",
            image,
          ],
          { env: { ...process.env, ...env } },
        )
      : spawn(process.execPath, [entry], { env });
    const exit = once(child, "exit");
    const [ws, request] = await once(backend, "connection", { signal });
    expect(request.url).toBe("/api/bastions/agent");
    expect(request.headers.authorization).toBe("Bearer " + token);
    expect(ws.protocol).toBe(protocol);
    const incoming = on(ws, "message", { signal });
    const receive = async () => JSON.parse((await incoming.next()).value[0].toString());
    const send = (msg) => ws.send(JSON.stringify(msg));
    expect(await receive()).toMatchObject({ op: "agent-info", agentVersion: "0.3.0" });
    const open = { op: "open", streamId: 1, host: loopback, port: echo.address().port };
    send({ op: "hello", protocolVersion: 1, allowlist: ["public:" + loopback] });
    send(open);
    expect(await receive()).toMatchObject({ op: "open-failed", streamId: 1 });
    expect(sockets.size).toBe(0);
    send({ op: "hello", protocolVersion: 1, allowlist: [loopback] });
    send(open);
    expect(await receive()).toEqual({ op: "opened", streamId: 1 });
    const frame = {
      op: "data",
      streamId: 1,
      data: Buffer.from([0, 1, 0xff, 0x80, 2, 0]).toString("base64"),
    };
    send(frame);
    expect(await receive()).toEqual(frame);
    send({ op: "end", streamId: 1 });
    expect(await receive()).toEqual({ op: "close", streamId: 1 });
    send({ op: "ping" });
    expect(await receive()).toEqual({ op: "pong" });
    child.kill("SIGTERM");
    expect(await exit).toEqual([0, null]);
  } finally {
    clearTimeout(timer);
    controller.abort();
    if (child && child.exitCode == null) child.kill("SIGKILL");
    for (const ws of backend.clients) ws.terminate();
    for (const socket of sockets) socket.destroy();
    backend.close();
    echo.close();
  }
}, 12000);
