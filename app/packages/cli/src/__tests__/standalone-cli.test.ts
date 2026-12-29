import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { configDir, openerFor } from "../platform";

describe("CLI profile and browser", () => {
  it("keeps the session in a per-user directory of its own", () => {
    expect(configDir({ INFRAWRENCH_CONFIG_DIR: "/srv/iw" })).toBe(path.resolve("/srv/iw"));
    const dir = configDir({});
    expect(dir).toMatch(/infrawrench-cli$/);
    expect(dir.startsWith(os.homedir()) || process.platform === "win32").toBe(true);
  });

  it("opens a URL without a shell", () => {
    const url = "https://example.com/a?b=1&c=2";
    expect(openerFor("darwin", url)).toEqual({ command: "open", args: [url] });
    expect(openerFor("linux", url)).toEqual({ command: "xdg-open", args: [url] });
    expect(openerFor("win32", url).args).toContain(url);
  });
});

// The bundle the npm package and the executables ship. Slow-ish (a full
// esbuild pass), so it is built once.
describe("the standalone bundle", () => {
  let out: string;
  let profile: string;
  let bundle: string;
  let meta: { inputs: Record<string, unknown> };

  beforeAll(() => {
    out = mkdtempSync(path.join(os.tmpdir(), "iw-cli-build-"));
    profile = mkdtempSync(path.join(os.tmpdir(), "iw-cli-profile-"));
    execFileSync(
      process.execPath,
      [path.join(__dirname, "../../scripts/build-cli.mjs"), "--out", out],
      {
        stdio: "pipe",
      },
    );
    bundle = path.join(out, "infrawrench.cjs");
    meta = JSON.parse(readFileSync(path.join(out, "meta.json"), "utf8")) as typeof meta;
  }, 120_000);

  afterAll(() => {
    rmSync(out, { recursive: true, force: true });
    rmSync(profile, { recursive: true, force: true });
  });

  const cli = (...args: string[]) =>
    spawnSync(process.execPath, [bundle, ...args], {
      encoding: "utf8",
      env: { ...process.env, INFRAWRENCH_CONFIG_DIR: profile, NO_COLOR: "1" },
    });

  it("runs on plain Node and reports its package version", () => {
    const pkg = JSON.parse(readFileSync(path.join(__dirname, "../../package.json"), "utf8")) as {
      version: string;
    };
    expect(execFileSync(process.execPath, [bundle, "--version"], { encoding: "utf8" }).trim()).toBe(
      pkg.version,
    );
  });

  it("exposes only Cloud commands", () => {
    expect(cli("accounts", "--local").status).toBe(2);
    expect(cli("apps").status).toBe(2);
    expect(cli("cli").status).toBe(2);
    expect(cli("help").stdout).not.toContain("--local");
  });

  it("starts signed out with a profile of its own", () => {
    const whoami = cli("whoami");
    expect(whoami.status).toBe(0);
    expect(whoami.stdout).toContain("Not signed in");
    const orgs = cli("orgs");
    expect(orgs.status).toBe(1);
  });

  // `crypto scan` and `crypto probe` are local: no session, no desktop app,
  // only the bundled scanner and `node:net`/`node:tls`.
  it("scans a working tree and probes an endpoint signed out", () => {
    const tree = mkdtempSync(path.join(os.tmpdir(), "iw-cli-scan-"));
    try {
      writeFileSync(
        path.join(tree, "keys.ts"),
        'import { createECDH } from "node:crypto";\nconst ecdh = createECDH("prime256v1");\n',
      );
      const scan = cli("crypto", "scan", tree, "--json", "--fail-on", "vulnerable");
      expect(scan.status).toBe(1);
      const result = JSON.parse(scan.stdout) as {
        assets: { status: string; location: { path: string; line: number } }[];
      };
      expect(result.assets.map((a) => [a.location.path, a.location.line, a.status])).toEqual([
        ["keys.ts", 2, "vulnerable"],
      ]);
    } finally {
      rmSync(tree, { recursive: true, force: true });
    }
    // Port 1 on loopback: refused at once, and the probe says so rather than throwing.
    const probe = cli("crypto", "probe", "127.0.0.1:1", "--timeout", "2", "--json");
    expect(probe.status).toBe(1);
    expect((JSON.parse(probe.stdout) as { status: string }).status).toBe("unreachable");
    // The organization's inventory still needs a session.
    const inventory = cli("crypto");
    expect(inventory.status).toBe(1);
    expect(inventory.stderr).toContain("infrawrench login");
  });

  it("carries no provider SDK and no local workspace", () => {
    const inputs = Object.keys(meta.inputs);
    expect(inputs.some((i) => i.includes("@aws-sdk"))).toBe(false);
    expect(inputs.some((i) => i.includes("/desktop/"))).toBe(false);
    expect(readFileSync(bundle).byteLength).toBeLessThan(12 * 1024 * 1024);
  });
});
