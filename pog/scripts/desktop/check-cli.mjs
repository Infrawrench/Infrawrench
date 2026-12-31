import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Exercise credentials written by the Node CLI, without contacting WorkOS or
// opening a browser. Signing out must keep the other settings in the same DB.
function checkProfile(profile, run) {
  const key = randomBytes(32);
  const filename = join(profile, "infrawrench.db");
  writeFileSync(join(profile, "master.key"), key.toString("base64"), {
    mode: 0o600,
    flag: "wx",
  });
  const db = new DatabaseSync(filename);
  try {
    db.exec("CREATE TABLE cloud_sync_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const put = db.prepare("INSERT INTO cloud_sync_state (key, value) VALUES (?, ?)");
    for (const name of ["access_token", "refresh_token"]) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const bytes = Buffer.concat([
        cipher.update("test-" + name),
        cipher.final(),
        cipher.getAuthTag(),
      ]);
      put.run(name + "_iv", iv.toString("base64"));
      put.run(name + "_encrypted", bytes.toString("base64"));
    }
    put.run("email", "test@example.invalid");
    put.run("token_expires_at", String(Date.now() + 3_600_000));
    put.run("other_setting", "kept");
  } finally {
    db.close();
  }
  // A bad key must leave the original session recoverable.
  const savedBytes = readFileSync(filename);
  const master = join(profile, "master.key");
  writeFileSync(master, "damaged");
  assert.notEqual(run("logout", "--json").status, 0);
  assert.deepEqual(readFileSync(filename), savedBytes);
  assert.equal(readFileSync(master, "utf8"), "damaged");
  writeFileSync(master, key.toString("base64"));
  const result = run("logout", "--json");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { signedOut: true });
  const saved = new DatabaseSync(filename, { readOnly: true });
  try {
    const rows = saved.prepare("SELECT key, value FROM cloud_sync_state").all();
    assert.deepEqual(
      rows.map((row) => ({ ...row })),
      [{ key: "other_setting", value: "kept" }],
    );
  } finally {
    saved.close();
  }
}

export function checkLauncher(exe, version) {
  const cwd = mkdtempSync(join(tmpdir(), "infrawrench cli "));
  try {
    const profile = join(cwd, "fresh profile");
    mkdirSync(profile);
    const env = {
      ...process.env,
      HOME: profile,
      USERPROFILE: profile,
      APPDATA: join(profile, "AppData", "Roaming"),
      LOCALAPPDATA: join(profile, "AppData", "Local"),
      XDG_CONFIG_HOME: join(profile, ".config"),
      INFRAWRENCH_CONFIG_DIR: profile,
    };
    delete env.NODE_OPTIONS;
    delete env.NODE_PATH;
    // Hosted Linux runners may have /usr/bin/node. On Windows the inherited
    // key can be spelling-sensitive in a JS object even though PATH is not.
    for (const key of Object.keys(env)) {
      if (key.toLowerCase() === "path") delete env[key];
    }
    env.PATH = cwd;
    const helper =
      process.platform === "darwin"
        ? join(dirname(exe), "../Helpers/infrawrench")
        : join(
            dirname(exe),
            "resources",
            "cli",
            process.platform === "win32" ? "infrawrench.exe" : "infrawrench",
          );
    assert.equal(existsSync(helper), false, "Desktop must use the linked CLI");
    const launch = (args, overrides = {}) => {
      const res = spawnSync(exe, args, {
        cwd,
        env: { ...env, ...overrides },
        encoding: "utf8",
        timeout: 30000,
      });
      if (res.error) throw res.error;
      assert.equal(res.signal, null);
      return res;
    };
    const run = (...args) => launch(["--cli", ...args]);
    if (process.platform === "linux") {
      const wrapped = launch(["--no-sandbox", "--cli", "--version"], {
        APPIMAGE: join(cwd, "Infrawrench.AppImage"),
      });
      assert.equal(wrapped.status, 0, wrapped.stderr);
      assert.equal(wrapped.stdout.trim(), version);
    }
    const ver = run("--version");
    assert.equal(ver.status, 0, ver.stderr);
    assert.equal(ver.stdout.trim(), version);
    const timed = launch(["--cli", "--version"], { INFRAWRENCH_CLI_TIMING: "1" });
    assert.equal(timed.status, 0, timed.stderr);
    assert.equal(timed.stdout.trim(), version);
    assert.match(timed.stderr, /command done/);
    const help = run("--help");
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /infrawrench \[command\]/);
    const who = run("whoami", "--json");
    assert.equal(who.status, 0, who.stderr);
    assert.equal(JSON.parse(who.stdout).authenticated, false);
    checkProfile(profile, run);
    const shell = (...args) => {
      const res = run("cli", ...args, "--json");
      assert.equal(res.status, 0, res.stderr);
      return JSON.parse(res.stdout);
    };
    const windows = process.platform === "win32";
    const target = windows
      ? join(env.LOCALAPPDATA, "Microsoft", "WindowsApps", "infrawrench.cmd")
      : join(profile, ".local", "bin", "infrawrench");
    // Never exercise removal against a developer's machine-wide v2 launcher.
    if (windows || !existsSync("/usr/local/bin/infrawrench")) {
      const missing = { installed: false, path: null, stale: false };
      assert.deepEqual(shell(), missing);
      assert.equal(shell("install").path, target);
      assert.deepEqual(shell("status"), {
        installed: true,
        path: target,
        stale: false,
      });
      const original = readFileSync(target);
      assert.equal(shell("install").path, target);
      assert.deepEqual(readFileSync(target), original);
      assert.deepEqual(shell("uninstall"), { removed: target });
      assert.deepEqual(shell("uninstall"), { removed: null });
      const old = windows ? join(env.APPDATA, "Infrawrench", "bin", "infrawrench.cmd") : target;
      const content = windows
        ? `@echo off\r\nrem Installed by Infrawrench. Launches the desktop app in CLI mode.\r\n"${exe}" --cli %*\r\n`
        : `#!/bin/sh\n# Installed by Infrawrench — launches the desktop app in CLI mode.\nexec "${exe}" --cli "$@"\n`;
      mkdirSync(dirname(old), { recursive: true });
      writeFileSync(old, content, { flag: "wx", mode: 0o755 });
      assert.deepEqual(shell(), { installed: true, path: old, stale: false });
      assert.equal(shell("install").path, old);
      assert.equal(readFileSync(old, "utf8"), content);
      if (windows) {
        // cmd.exe can pass different handles than launching the GUI exe directly.
        // Exercise the actual v2 PATH entry with both a pipe and a file redirect.
        const legacy = (...args) => {
          const res = spawnSync(
            process.env.ComSpec || "cmd.exe",
            ["/d", "/c", "infrawrench.cmd", ...args],
            {
              cwd,
              env: { ...env, PATH: dirname(old) + ";" + env.PATH },
              windowsVerbatimArguments: true,
              encoding: "utf8",
              timeout: 30000,
            },
          );
          if (res.error) throw res.error;
          assert.equal(res.status, 0, res.stderr);
          return res.stdout.trim();
        };
        assert.equal(legacy("--version"), version);
        assert.equal(JSON.parse(legacy("whoami", "--json")).authenticated, false);
        assert.equal(legacy("--version", ">", "version.txt"), "");
        assert.equal(readFileSync(join(cwd, "version.txt"), "utf8").trim(), version);
      }
      assert.deepEqual(shell("uninstall"), { removed: old });
      writeFileSync(target, content + "echo unmanaged\n", { flag: "wx" });
      assert.deepEqual(shell(), missing);
      assert.notEqual(run("cli", "install").status, 0);
      assert.deepEqual(shell("uninstall"), { removed: null });
      assert.equal(readFileSync(target, "utf8"), content + "echo unmanaged\n");
      if (!windows) {
        rmSync(target);
        symlinkSync(join(profile, "missing"), target);
        assert.notEqual(run("cli", "install").status, 0);
        assert.deepEqual(shell("uninstall"), { removed: null });
        assert.ok(lstatSync(target).isSymbolicLink());
      }
    }
    const unknown = run("invalid command ' two words");
    assert.notEqual(unknown.status, 0);
    assert.match(unknown.stderr + unknown.stdout, /invalid command|unknown command/i);
    console.log(
      `CLI ${version} passed version, help, fresh and existing profiles and error handling without Node on PATH`,
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
