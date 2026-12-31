import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cleanSecretFile,
  expectedSecretObjectId,
  importSecretKey,
  smudgeSecretFile,
} from "../../client-core/src/git-secret-files.ts";
const hasGit = spawnSync("git", ["--version"]).status === 0;
const CANARY = "e2e-canary-secret-71f3";
async function startForge() {
  const raw = new Uint8Array(32).fill(3);
  const key = await importSecretKey(raw);
  const store = new Map();
  const calls = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", async () => {
      const route = (req.url ?? "").replace(/^\/api\/repos\/o\/r\/secrets\//, "");
      calls.push(`${req.method} ${route}`);
      const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
      const access =
        token === "reader-token" ? "read" : token === "writer-token" ? "write" : "none";
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
      const send = (status, value) => {
        res.writeHead(status, {
          "content-type": "application/json",
        });
        res.end(JSON.stringify(value));
      };
      if (route === "access")
        return send(200, {
          access,
        });
      if (route === "key")
        return access === "read"
          ? send(200, {
              key: Buffer.from(raw).toString("base64"),
            })
          : send(403, {
              error: "no",
            });
      if (access === "none")
        return send(403, {
          error: "no",
        });
      if (route === "clean") {
        const cleaned = await cleanSecretFile(
          key,
          body.path,
          new Uint8Array(Buffer.from(body.content, "base64")),
          {
            whole: body.whole === true,
          },
        );
        for (const object of cleaned.objects) store.set(object.id, object.content);
        return send(200, {
          mode: cleaned.mode,
          blob: Buffer.from(cleaned.blob).toString("base64"),
        });
      }
      if (route === "objects") {
        const stored = [];
        const refused = [];
        for (const object of body.objects) {
          const content = new Uint8Array(Buffer.from(object.content, "base64"));
          const expected = await expectedSecretObjectId(key, {
            ...object,
            content,
          });
          if (expected !== object.id)
            refused.push({
              id: object.id,
              reason: "id_mismatch",
            });
          else {
            store.set(object.id, content);
            stored.push(object.id);
          }
        }
        return send(200, {
          stored,
          refused,
        });
      }
      if (route === "smudge") {
        if (access !== "read")
          return send(403, {
            error: "no",
          });
        return send(200, {
          files: body.files.map((file) => {
            const smudged = smudgeSecretFile(
              file.path,
              new Uint8Array(Buffer.from(file.blob, "base64")),
              (id) => store.get(id),
            );
            return {
              path: file.path,
              mode: "file",
              content: smudged.missing.length
                ? null
                : Buffer.from(smudged.content).toString("base64"),
              purged: false,
              missing: smudged.missing.length > 0,
            };
          }),
        });
      }
      send(404, {
        error: "no route",
      });
    });
  });
  const port = await new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(server.address().port)),
  );
  return {
    url: `http://127.0.0.1:${port}`,
    key,
    store,
    calls,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
describe.skipIf(!hasGit)("infrawrench git secret, run by git", () => {
  const desktop = process.env.INFRAWRENCH_TEST_DESKTOP;
  let dir;
  let cli;
  let forge;
  let bare;
  const env = (token) => ({
    PATH: desktop ? `${dir}:${process.env.PATH}` : process.env.PATH,
    INFRAWRENCH_TEST_DESKTOP: desktop,
    HOME: dir,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(dir, "gitconfig"),
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "A",
    GIT_AUTHOR_EMAIL: "a@example.com",
    GIT_COMMITTER_NAME: "A",
    GIT_COMMITTER_EMAIL: "a@example.com",
    INFRAWRENCH_GIT_TOKEN: token,
    NO_COLOR: "1",
  });
  const exec = (command, args, cwd, token) =>
    new Promise((resolve) => {
      const child = spawn(command, args, {
        cwd,
        env: env(token),
      });
      const out = [];
      const err = [];
      child.stdout.on("data", (chunk) => out.push(chunk));
      child.stderr.on("data", (chunk) => err.push(chunk));
      child.on("close", (status) =>
        resolve({
          status,
          stdout: Buffer.concat(out).toString(),
          stderr: Buffer.concat(err).toString(),
        }),
      );
    });
  const git = (cwd, token, ...args) => exec("git", args, cwd, token);
  const ok = async (cwd, token, ...args) => {
    const run = await git(cwd, token, ...args);
    if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
    return run.stdout;
  };
  const install = async (cwd, token) => {
    const run = await exec(
      "sh",
      ["-c", `${cli} git secret install --command ${JSON.stringify(cli)}`],
      cwd,
      token,
    );
    expect(run.status, run.stderr).toBe(0);
  };
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "iwsecret-e2e-"));
    writeFileSync(join(dir, "gitconfig"), "");
    if (desktop) {
      if (!isAbsolute(desktop)) throw new Error("Expected an absolute desktop executable path");
      cli = "infrawrench-test";
      writeFileSync(join(dir, cli), '#!/bin/sh\nexec "$INFRAWRENCH_TEST_DESKTOP" --cli "$@"\n', {
        mode: 0o755,
      });
    } else {
      const out = join(dir, "cli");
      const build = spawnSync("node", ["scripts/build-cli.mjs", "--out", out], {
        cwd: join(import.meta.dirname, ".."),
      });
      if (build.status !== 0) throw new Error(build.stderr.toString());
      cli = `node ${join(out, "infrawrench.cjs")}`;
    }
    forge = await startForge();
    bare = join(dir, "remote.git");
    spawnSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  }, 120_000);
  afterAll(async () => {
    await forge?.close();
    rmSync(dir, {
      recursive: true,
      force: true,
    });
  });
  const checkout = async (name, token) => {
    const work = join(dir, name);
    mkdirSync(work);
    await ok(work, token, "init", "-q", "-b", "main");
    await ok(work, token, "config", "remote.origin.url", bare);
    await ok(work, token, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
    await ok(work, token, "config", "iwsecret.url", `${forge.url}/o/r.git`);
    await install(work, token);
    return work;
  };
  it("cleans, uploads before the push, and smudges for a reader", async () => {
    const work = await checkout("reader", "reader-token");
    writeFileSync(
      join(work, ".gitattributes"),
      "*.yaml filter=iwsecret diff=iwsecret merge=iwsecret\nid_rsa filter=iwsecret diff=iwsecret merge=iwsecret\n",
    );
    writeFileSync(join(work, "config.yaml"), `db:\n  password: ${CANARY}\n  port: 5432\n`);
    writeFileSync(join(work, "id_rsa"), `${CANARY}-key\n`);
    await ok(work, "reader-token", "add", "-A");
    await ok(work, "reader-token", "commit", "-q", "-m", "secrets");
    const committed = await ok(work, "reader-token", "show", "HEAD:config.yaml");
    expect(committed).not.toContain(CANARY);
    expect(committed).toMatch(/password: "iwsecret:1:[0-9a-f]{64}"/);
    expect(await ok(work, "reader-token", "show", "HEAD:id_rsa")).toMatch(
      /^infrawrench-secret 1\nid [0-9a-f]{64}\n$/,
    );
    expect(forge.store.size).toBe(0);
    await ok(work, "reader-token", "push", "-q", "origin", "main");
    expect(forge.store.size).toBe(3);
    expect(readFileSync(join(work, "config.yaml"), "utf8")).toContain(CANARY);
    const clone = join(dir, "reader-clone");
    mkdirSync(clone);
    await ok(clone, "reader-token", "init", "-q", "-b", "main");
    await ok(clone, "reader-token", "config", "iwsecret.url", `${forge.url}/o/r.git`);
    await install(clone, "reader-token");
    await ok(clone, "reader-token", "fetch", "-q", bare, "main");
    const before = forge.calls.filter((call) => call.endsWith("smudge")).length;
    await ok(clone, "reader-token", "checkout", "-q", "-B", "main", "FETCH_HEAD");
    expect(readFileSync(join(clone, "config.yaml"), "utf8")).toBe(
      `db:\n  password: ${CANARY}\n  port: 5432\n`,
    );
    expect(readFileSync(join(clone, "id_rsa"), "utf8")).toBe(`${CANARY}-key\n`);
    expect(
      forge.calls.filter((call) => call.endsWith("smudge")).length - before,
    ).toBeLessThanOrEqual(2);
    expect((await git(clone, "reader-token", "status", "--porcelain")).stdout).toBe("");
  });
  it("leaves pointers for someone who cannot read, with one line and no failure, and cleans through the forge", async () => {
    const work = join(dir, "writer");
    mkdirSync(work);
    await ok(work, "writer-token", "init", "-q", "-b", "main");
    await ok(work, "writer-token", "config", "iwsecret.url", `${forge.url}/o/r.git`);
    await install(work, "writer-token");
    await ok(work, "writer-token", "fetch", "-q", bare, "main");
    const checkedOut = await git(
      work,
      "writer-token",
      "checkout",
      "-q",
      "-B",
      "main",
      "FETCH_HEAD",
    );
    expect(checkedOut.status).toBe(0);
    expect(checkedOut.stderr).toMatch(/left 2 secret files as pointers \(you cannot read them\)/);
    expect(readFileSync(join(work, "id_rsa"), "utf8")).toMatch(/^infrawrench-secret 1\n/);
    expect((await git(work, "writer-token", "status", "--porcelain")).stdout).toBe("");
    writeFileSync(join(work, "id_rsa"), `${CANARY}-replaced\n`);
    await ok(work, "writer-token", "add", "id_rsa");
    expect(await ok(work, "writer-token", "show", ":id_rsa")).toMatch(/^infrawrench-secret 1\n/);
    expect(forge.calls).toContain("POST clean");
  });
  it("merges skeletons without reading, and tells a non-reader a real conflict needs a reader", async () => {
    const work = join(dir, "writer");
    await ok(work, "writer-token", "commit", "-q", "-am", "replace key");
    await ok(work, "writer-token", "checkout", "-q", "-b", "other", "HEAD~1");
    writeFileSync(join(work, "id_rsa"), `${CANARY}-other\n`);
    await ok(work, "writer-token", "commit", "-q", "-am", "other key");
    const merged = await git(work, "writer-token", "merge", "-q", "main", "-m", "merge");
    expect(merged.status).not.toBe(0);
    expect(merged.stderr + merged.stdout).toContain(
      "a secret file conflicts; someone who can read it has to resolve it locally",
    );
    expect(merged.stderr + merged.stdout).not.toContain(CANARY);
  });
  it("writes the pre-push hook where Git runs it when the hooks path is absolute", async () => {
    const main = await checkout("hooks-main", "writer-token");
    await ok(main, "writer-token", "commit", "-q", "--allow-empty", "-m", "first");
    const linked = join(dir, "hooks-linked");
    await ok(main, "writer-token", "worktree", "add", "-q", "-b", "side", linked);
    const hooksDir = (await ok(linked, "writer-token", "rev-parse", "--git-path", "hooks")).trim();
    expect(isAbsolute(hooksDir)).toBe(true);
    rmSync(join(hooksDir, "pre-push"), {
      force: true,
    });
    const run = await exec(
      "sh",
      ["-c", `${cli} git secret install --command ${JSON.stringify(cli)} --json`],
      linked,
      "writer-token",
    );
    expect(run.status, run.stderr).toBe(0);
    const hook = JSON.parse(run.stdout).hook;
    expect(hook.path).toBe(join(hooksDir, "pre-push"));
    expect(readFileSync(join(main, ".git", "hooks", "pre-push"), "utf8")).toContain("git secret");
    expect(existsSync(join(linked, hooksDir))).toBe(false);
  });
  it("writes the pre-push hook where an absolute core.hooksPath points", async () => {
    const main = await checkout("hookspath-main", "writer-token");
    await ok(main, "writer-token", "commit", "-q", "--allow-empty", "-m", "first");
    const shared = join(dir, "hookspath-shared");
    await ok(main, "writer-token", "config", "core.hooksPath", shared);
    const linked = join(dir, "hookspath-linked");
    await ok(main, "writer-token", "worktree", "add", "-q", "-b", "side", linked);
    const hooksDir = (await ok(linked, "writer-token", "rev-parse", "--git-path", "hooks")).trim();
    expect(hooksDir).toBe(shared);
    const run = await exec(
      "sh",
      ["-c", `${cli} git secret install --command ${JSON.stringify(cli)} --json`],
      linked,
      "writer-token",
    );
    expect(run.status, run.stderr).toBe(0);
    const hook = JSON.parse(run.stdout).hook;
    expect(hook.path).toBe(join(shared, "pre-push"));
    expect(readFileSync(join(shared, "pre-push"), "utf8")).toContain("git secret");
    expect(existsSync(join(linked, shared))).toBe(false);
    expect(await ok(linked, "writer-token", "status", "--porcelain")).toBe("");
  });
  it("marks a gitignored, untracked path without failing", async () => {
    const work = await checkout("ignored", "writer-token");
    mkdirSync(join(work, "infra"));
    writeFileSync(join(work, "infra", ".gitignore"), "*.tfstate\n");
    writeFileSync(join(work, "infra", "terraform.tfstate"), `{"secret":"${CANARY}"}\n`);
    const run = await exec(
      "sh",
      ["-c", `${cli} git secret add infra/terraform.tfstate`],
      work,
      "writer-token",
    );
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).not.toContain("renormalize");
    expect(run.stdout).toContain("Marked infra/terraform.tfstate as secret");
    expect(readFileSync(join(work, ".gitattributes"), "utf8")).toContain(
      "infra/terraform.tfstate filter=iwsecret",
    );
    expect(await ok(work, "writer-token", "ls-files")).toBe(".gitattributes\n");
    writeFileSync(join(work, "deploy.key"), `${CANARY}-deploy\n`);
    await ok(work, "writer-token", "add", "deploy.key");
    const tracked = await exec(
      "sh",
      ["-c", `${cli} git secret add deploy.key`],
      work,
      "writer-token",
    );
    expect(tracked.status, tracked.stderr).toBe(0);
    expect(await ok(work, "writer-token", "show", ":deploy.key")).toMatch(
      /^infrawrench-secret 1\n/,
    );
  });
  it("keeps plaintext out of the index on denied and oversized writes", async () => {
    const work = await checkout("denied", "no-access");
    writeFileSync(join(work, ".gitattributes"), "*.key filter=iwsecret\n");
    for (const body of [CANARY, "x".repeat(1048577)]) {
      writeFileSync(join(work, "denied.key"), body);
      const attempt = await git(work, "no-access", "add", "denied.key");
      expect(attempt.status).not.toBe(0);
      expect(attempt.stderr).not.toContain(CANARY);
      expect(await ok(work, "no-access", "ls-files", "denied.key")).toBe("");
    }
  });
  it("reads index and worktree status and restores a pointer after access is granted", async () => {
    const work = await checkout("new-reader", "writer-token");
    await ok(work, "writer-token", "fetch", "-q", bare, "main");
    await ok(work, "writer-token", "checkout", "-q", "-B", "main", "FETCH_HEAD");
    const status = async (token) => {
      const result = await exec("sh", ["-c", cli + " git secret status --json"], work, token);
      expect(result.status, result.stderr).toBe(0);
      return JSON.parse(result.stdout);
    };
    expect((await status("writer-token")).files).toEqual([
      {
        path: "config.yaml",
        mode: "structured",
        checkedOut: "pointer",
        readable: false,
      },
      { path: "id_rsa", mode: "file", checkedOut: "pointer", readable: false },
    ]);
    await install(work, "reader-token");
    expect(readFileSync(join(work, "id_rsa"), "utf8")).toContain(CANARY);
    expect(
      (await status("reader-token")).files.every((f) => f.readable && f.checkedOut === "plaintext"),
    ).toBe(true);
  });
  it("uses the same Unicode ranges, quoting and bytes as the forge", async () => {
    const work = await checkout("source-ranges", "reader-token");
    await ok(work, "reader-token", "config", "core.autocrlf", "false");
    writeFileSync(join(work, ".gitattributes"), "*.json filter=iwsecret\n*.yml filter=iwsecret\n");
    for (const [path, source] of [
      ["config.json", `{"🍋/a~b": ["${CANARY}", 1.00, "café"]}\n`],
      ["config.yml", `# 🍋\r\ntoken: '${CANARY}'\r\nname: "café"\r\n`],
      ["invalid.json", `{"missing": "${CANARY}"`],
      ["block.yml", `first: |-\n  🍋\n  ${CANARY}\nsecond: 3\n`],
    ]) {
      writeFileSync(join(work, path), source);
      const expected = await cleanSecretFile(forge.key, path, new TextEncoder().encode(source), {
        whole: false,
      });
      await ok(work, "reader-token", "add", "--", path);
      const staged = await ok(work, "reader-token", "show", ":" + path);
      expect(staged).not.toContain(CANARY);
      expect(staged).toBe(Buffer.from(expected.blob).toString("utf8"));
    }
  });
});
