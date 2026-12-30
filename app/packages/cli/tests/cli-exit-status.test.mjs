import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const exit = vi.fn();
beforeEach(() => {
  vi.spyOn(process, "exit").mockImplementation(exit);
});
vi.mock("@cli/session.ts", async () =>
  (await import("./bindings.mjs")).mockSession({
    getAccessToken: vi.fn(async () => "tok"),
    forceRefreshAccessToken: vi.fn(async () => null),
    fetchCloudOrgs: vi.fn(async () => [
      {
        id: "org_1",
        displayName: "Acme",
        role: "admin",
      },
    ]),
    getAuthStatus: vi.fn(async () => ({
      authenticated: true,
      email: "ada@example.com",
    })),
    clearStoredTokens: vi.fn(),
    createPkceChallenge: vi.fn(),
    buildAuthorizeUrl: vi.fn(),
    exchangeAuthorizationCode: vi.fn(),
  }),
);
import { start } from "@cli/main.ts";
import { serveRoutes, useCliCapture } from "./cli-harness.mjs";
const runCli = () => start("9.9.9");
const out = useCliCapture();
const argv = process.argv;
async function cli(...args) {
  process.argv = ["node", "infrawrench", ...args];
  await runCli();
  expect(exit).toHaveBeenCalledTimes(1);
  return exit.mock.calls[0][0];
}
describe("the exit status of `infrawrench`", () => {
  beforeEach(() => {
    exit.mockClear();
    vi.spyOn(process, "on").mockReturnValue(process);
    vi.spyOn(process.stdout, "on").mockReturnValue(process.stdout);
    vi.spyOn(process.stderr, "on").mockReturnValue(process.stderr);
  });
  afterEach(() => {
    process.argv = argv;
    process.exitCode = undefined;
  });
  it("is 0 for a command that succeeds", async () => {
    expect(await cli("--version")).toBe(0);
    expect(out.stdout).toBe("9.9.9\n");
  });
  it("is a command's typed failure", async () => {
    serveRoutes(out, {});
    expect(await cli("resource")).toBe(1);
    expect(out.stderr).toContain("Usage: infrawrench resource");
  });
  it("is 2 for a command line that does not parse", async () => {
    expect(await cli("frobnicate")).toBe(2);
  });
  it("is what a command left in process.exitCode when it returned normally", async () => {
    process.exitCode = 3;
    expect(await cli("--version")).toBe(3);
  });
});
describe("leaving", () => {
  beforeEach(() => {
    exit.mockClear();
    vi.spyOn(process, "on").mockReturnValue(process);
    vi.spyOn(process.stdout, "on").mockReturnValue(process.stdout);
    vi.spyOn(process.stderr, "on").mockReturnValue(process.stderr);
  });
  afterEach(() => {
    process.argv = argv;
  });
  it("waits until queued output has left before exiting", async () => {
    const flushes = [];
    vi.spyOn(process.stdout, "write").mockImplementation((_chunk, done) => {
      if (typeof done === "function") flushes.push(done);
      return true;
    });
    vi.spyOn(process.stdout, "writableLength", "get").mockReturnValue(65_536);
    process.argv = ["node", "infrawrench", "--version"];
    const running = runCli();
    await vi.waitFor(() => expect(flushes).toHaveLength(1));
    expect(exit).not.toHaveBeenCalled();
    flushes[0]();
    await running;
    expect(exit).toHaveBeenCalledWith(0);
  });
});
