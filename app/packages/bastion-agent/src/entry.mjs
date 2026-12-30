// Load the TLS trust changes before opening any sockets.
import "kill-emudhra";
import * as dns from "node:dns";
import * as net from "node:net";
import { WebSocket } from "ws";
import { version } from "../package.json";
import { start } from "../.pog_build/index.ts";

start({
  version,
  WebSocket,
  dns,
  net,
  // std/js deliberately hides thrown exceptions. Keep the existing local
  // diagnostic for synchronous ws.send failures without exposing the frame.
  sendFrame(socket, frame) {
    try {
      socket.send(frame);
    } catch (error) {
      return error instanceof Error ? error.message : "WebSocket send failed";
    }
  },
});
