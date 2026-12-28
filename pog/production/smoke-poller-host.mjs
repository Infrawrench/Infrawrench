// Test process only. Keep public feeds and the synthetic workflow offline.
import { Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  if ((typeof options === "object" ? options.host : args[1]) !== "127.0.0.1") {
    throw new Error("External connections disabled for poller smoke test");
  }
  return Reflect.apply(connect, this, args);
};

let finish;
const draining = new Promise((resolve) => {
  finish = resolve;
});
process.once("SIGTERM", finish);
globalThis.fetch = async (url) => {
  if (String(url) !== "https://proxy.invalid/fetch") return new Response("{}", { status: 503 });
  console.log("Smoke workflow is waiting for shutdown");
  await draining;
  await delay(250);
  return Response.json({
    response: {
      status: 200,
      statusText: "OK",
      url: "https://example.invalid/",
      headers: {},
      redirected: false,
      bodyBase64: Buffer.from("42").toString("base64"),
    },
  });
};
