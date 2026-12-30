import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function checkLauncher(exe, version) {
  const cwd = mkdtempSync(join(tmpdir(), "infrawrench cli "));
  try {
    const profile = join(cwd, "fresh profile");
    mkdirSync(profile);
    const env = { ...process.env, INFRAWRENCH_CONFIG_DIR: profile };
    delete env.NODE_OPTIONS;
    delete env.NODE_PATH;
    if (process.platform !== "win32") env.PATH = "/bin:/usr/bin";
    const run = (...args) => {
      const res = spawnSync(exe, ["--cli", ...args], {
        cwd,
        env,
        encoding: "utf8",
        timeout: 30000,
      });
      if (res.error) throw res.error;
      assert.equal(res.signal, null);
      return res;
    };
    const ver = run("--version");
    assert.equal(ver.status, 0, ver.stderr);
    assert.equal(ver.stdout.trim(), version);
    const help = run("--help");
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /infrawrench \[command\]/);
    const who = run("whoami", "--json");
    assert.equal(who.status, 0, who.stderr);
    assert.equal(JSON.parse(who.stdout).authenticated, false);
    const unknown = run("invalid command ' two words");
    assert.notEqual(unknown.status, 0);
    assert.match(unknown.stderr + unknown.stdout, /invalid command|unknown command/i);
    console.log(
      `CLI ${version} passed version, help, fresh profile and error handling${process.platform === "win32" ? " on Windows" : " without Node on PATH"}`,
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
