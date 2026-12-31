import assert from "node:assert/strict";
import test from "node:test";
import { cargoTarget, checkBuild } from "./compile.mjs";
import { version } from "./prepare.mjs";
import { notarize } from "./notary.mjs";

test("only Intel Mac is cross-compiled, all six packages run on their native CPU", () => {
  for (const platform of ["linux", "darwin", "win32"]) {
    for (const arch of ["x64", "arm64"]) {
      assert.equal(cargoTarget(platform, arch, arch), "");
    }
    assert.throws(() => cargoTarget(platform, "x64", "arm64"), /Unsupported/);
  }
  assert.equal(cargoTarget("darwin", "arm64", "x64"), "x86_64-apple-darwin");
  assert.throws(() => cargoTarget("win32", "arm64", "x64"), /Unsupported/);
  assert.throws(() => cargoTarget("linux", "arm64", "x64"), /Unsupported/);
});

test("package only the matching version, CPU, platform, release mode and source revisions", () => {
  const build = {
    version,
    platform: process.platform,
    arch: process.arch,
    release: true,
    revision: process.env.GITHUB_SHA || "local",
    compiler: process.env.POG_REVISION || "local",
  };
  checkBuild(build, true);
  assert.throws(() => checkBuild(build, false), /release does not match/);
  for (const key of Object.keys(build)) {
    assert.throws(
      () => checkBuild({ ...build, [key]: "wrong" }, true),
      new RegExp(key + " does not match"),
    );
  }
});

const id = "0dd6fcac-b8d0-4009-9001-cc92d8554f3c";
const offline = Object.assign(new Error("Command failed"), {
  stderr: Buffer.from("Error Domain=NSURLErrorDomain Code=-1009"),
});

test("retry the interrupted notarization operation without repeating completed steps", async () => {
  for (const failed of ["submit", "wait", "staple", "validate"]) {
    const calls = [];
    const delays = [];
    const invoke = ([tool, op, file]) => {
      calls.push(op);
      if (op === failed && !delays.length) {
        if (tool === "stapler")
          throw Object.assign(new Error("Command failed"), { stdout: offline.stderr });
        throw offline;
      }
      if (tool === "stapler") return assert.equal(file, "Example.app");
      if (op === "submit") {
        assert.equal(file, "Example.zip");
        return JSON.stringify({ id });
      }
      assert.equal(file, id);
      return JSON.stringify({ id, status: "Accepted" });
    };
    await notarize("Example.zip", "Example.app", invoke, (ms) => delays.push(ms));
    assert.deepEqual(delays, [5000]);
    assert.deepEqual(
      calls,
      ["submit", "wait", "staple", "validate"].flatMap((op) => (op === failed ? [op, op] : [op])),
    );
  }
});

test("give up after bounded network retries and never staple a rejected submission", async () => {
  const delays = [];
  await assert.rejects(
    notarize(
      "sample.dmg",
      "sample.dmg",
      () => {
        throw offline;
      },
      (ms) => delays.push(ms),
    ),
    /Command failed/,
  );
  assert.deepEqual(delays, [5000, 15000, 45000]);
  for (const reply of [{ id, status: "Invalid" }, { id: "another", status: "Accepted" }, {}]) {
    const ops = [];
    await assert.rejects(
      notarize("sample.dmg", "sample.dmg", ([, op]) => {
        ops.push(op);
        return JSON.stringify(op === "submit" ? { id } : reply);
      }),
      /did not accept/,
    );
    assert.deepEqual(ops, ["submit", "wait"]);
  }
});

test("invalid credentials fail without retry", async () => {
  let calls = 0;
  await assert.rejects(
    notarize("example.zip", "Example.app", () => {
      calls++;
      throw new Error("Invalid credentials");
    }),
    /Invalid credentials/,
  );
  assert.equal(calls, 1);
});
