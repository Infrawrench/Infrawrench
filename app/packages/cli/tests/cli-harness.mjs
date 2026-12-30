import { afterEach, beforeEach, vi } from "vitest";
import { run as execute } from "@cli/main.ts";
export function useCliCapture() {
  const captured = {
    stdout: "",
    stderr: "",
    requests: [],
  };
  beforeEach(() => {
    captured.stdout = "";
    captured.stderr = "";
    captured.requests = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      captured.stdout +=
        chunk instanceof Uint8Array ? Buffer.from(chunk).toString("utf8") : String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      captured.stderr += String(chunk);
      return true;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  return captured;
}
export class RawResponse {
  status;
  body;
  headers;
  constructor(status, body, headers = {}) {
    this.status = status;
    this.body = body;
    this.headers = headers;
  }
}
export function serveRoutes(captured, routes) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, init) => {
      const url = new URL(input);
      const path = url.pathname.replace(/^\/api\/org\/[^/]+/, "") + url.search;
      const key = `${init?.method ?? "GET"} ${path}`;
      captured.requests.push(key);
      if (!(key in routes))
        return new Response(`no fixture for ${key}`, {
          status: 404,
        });
      const route = routes[key];
      if (route instanceof RawResponse) {
        const body = route.status === 204 ? null : route.body;
        return new Response(body, {
          status: route.status,
          headers: route.headers,
        });
      }
      return new Response(JSON.stringify(route), {
        status: 200,
      });
    }),
  );
}
export const run = (...argv) => execute(argv, "9.9.9");
