import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
const SCRIPT = path.join(__dirname, "../../website/public/cli/install.sh");
const shellFinds = (tool, dir) =>
  spawnSync("sh", ["-c", `command -v ${tool}`], {
    env: {
      ...process.env,
      PATH: `${dir ? `${dir}:` : ""}${process.env.PATH ?? ""}`,
    },
  }).status === 0;
const FINDS_STUBS = (() => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "iw-probe-"));
  try {
    writeFileSync(path.join(dir, "iw-probe"), "#!/bin/sh\n", {
      mode: 0o755,
    });
    return shellFinds("iw-probe", dir);
  } finally {
    rmSync(dir, {
      recursive: true,
      force: true,
    });
  }
})();
const CAN_INSTALL = FINDS_STUBS && shellFinds("tar") && shellFinds("gzip");
function tarball(name, content, mode) {
  const data = Buffer.from(content);
  const header = Buffer.alloc(512);
  const field = (offset, length, value) => header.write(value, offset, length, "ascii");
  const octal = (value, length) => value.toString(8).padStart(length - 1, "0");
  field(0, 100, name);
  field(100, 8, octal(mode, 8));
  field(108, 8, octal(0, 8));
  field(116, 8, octal(0, 8));
  field(124, 12, octal(data.length, 12));
  field(136, 12, octal(Math.floor(Date.now() / 1000), 12));
  field(148, 8, "        ");
  field(156, 1, "0");
  field(257, 6, "ustar");
  field(263, 2, "00");
  let sum = 0;
  for (const byte of header) sum += byte;
  field(148, 8, `${octal(sum, 7)}\0`);
  const padding = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([header, data, padding, Buffer.alloc(1024)]);
}
describe.skipIf(process.platform === "win32")("install.sh", () => {
  let tmp;
  let release;
  let bin;
  let stubs;
  function publish(asset, sums) {
    const archive = gzipSync(tarball("infrawrench", "#!/bin/sh\necho 1.2.3\n", 0o755));
    writeFileSync(path.join(release, asset), archive);
    const hash = createHash("sha256").update(archive).digest("hex");
    writeFileSync(path.join(release, "infrawrench-cli-SHA256SUMS"), sums ?? `${hash}  ${asset}\n`);
  }
  function stub(system, machine, libc = "GNU libc") {
    writeFileSync(
      path.join(stubs, "curl"),
      '#!/bin/sh\nwhile [ $# -gt 1 ]; do [ "$1" = -o ] && out="$2"; shift; done\ncp "${1#file://}" "$out"\n',
      {
        mode: 0o755,
      },
    );
    writeFileSync(
      path.join(stubs, "uname"),
      `#!/bin/sh\ncase "$1" in -s) echo ${system} ;; -m) echo ${machine} ;; esac\n`,
      {
        mode: 0o755,
      },
    );
    writeFileSync(path.join(stubs, "ldd"), `#!/bin/sh\necho "ldd (${libc}) 2.39"\n`, {
      mode: 0o755,
    });
  }
  const install = () =>
    spawnSync("sh", [SCRIPT], {
      encoding: "utf8",
      env: {
        PATH: `${stubs}:${process.env.PATH ?? ""}`,
        HOME: tmp,
        INFRAWRENCH_DOWNLOAD_BASE: `file://${release}`,
        INFRAWRENCH_INSTALL_DIR: bin,
      },
    });
  beforeEach(() => {
    tmp = mkdtempSync(path.join(os.tmpdir(), "iw-install-"));
    release = path.join(tmp, "release");
    bin = path.join(tmp, "bin");
    stubs = path.join(tmp, "stubs");
    for (const dir of [release, stubs])
      mkdirSync(dir, {
        recursive: true,
      });
  });
  afterEach(() =>
    rmSync(tmp, {
      recursive: true,
      force: true,
    }),
  );
  it.each([
    ["Linux", "x86_64", "infrawrench-cli-linux-x64.tar.gz"],
    ["Linux", "aarch64", "infrawrench-cli-linux-arm64.tar.gz"],
    ["Darwin", "arm64", "infrawrench-cli-darwin-arm64.tar.gz"],
  ])(
    "installs the %s %s build",
    {
      skip: !CAN_INSTALL,
    },
    (system, machine, asset) => {
      stub(system, machine);
      publish(asset);
      const result = install();
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(
        `Installed infrawrench 1.2.3 to ${path.join(bin, "infrawrench")}`,
      );
      const installed = spawnSync(path.join(bin, "infrawrench"), {
        encoding: "utf8",
      });
      expect(installed.stdout.trim()).toBe("1.2.3");
    },
  );
  it(
    "refuses a download whose checksum does not match",
    {
      skip: !FINDS_STUBS,
    },
    () => {
      stub("Linux", "x86_64");
      publish(
        "infrawrench-cli-linux-x64.tar.gz",
        `${"0".repeat(64)}  infrawrench-cli-linux-x64.tar.gz\n`,
      );
      const result = install();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("checksum mismatch");
      expect(existsSync(path.join(bin, "infrawrench"))).toBe(false);
    },
  );
  it.each([
    [
      "v2 (period)",
      '# Installed by Infrawrench. Launches the desktop app in CLI mode.\nexec "/opt/Infrawrench/Infrawrench" --cli "$@"',
    ],
    [
      "v2 (em dash)",
      '# Installed by Infrawrench — launches the desktop app in CLI mode.\nexec "/Applications/Infrawrench.app/Contents/MacOS/Infrawrench" --cli "$@"',
    ],
    ["v3", `# Installed by Infrawrench\nexec '/opt/Infrawrench/Infrawrench' --cli "$@"`],
  ])("preserves the desktop launcher for %s", (_version, body) => {
    stub("Linux", "x86_64");
    publish("infrawrench-cli-linux-x64.tar.gz");
    mkdirSync(bin, { recursive: true });
    const shim = `#!/bin/sh\n${body}\n`;
    const target = path.join(bin, "infrawrench");
    writeFileSync(target, shim, { mode: 0o755 });
    const result = install();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("desktop app's shell command");
    expect(readFileSync(target, "utf8")).toBe(shim);
  });
  it(
    "allows a standalone install to replace a previous standalone executable",
    { skip: !CAN_INSTALL },
    () => {
      stub("Linux", "x86_64");
      publish("infrawrench-cli-linux-x64.tar.gz");
      mkdirSync(bin, { recursive: true });
      const target = path.join(bin, "infrawrench");
      // The same launcher source is embedded deep in the standalone binary.
      writeFileSync(
        target,
        Buffer.concat([Buffer.alloc(512), Buffer.from("\n# Installed by Infrawrench\n")]),
      );
      expect(install().status).toBe(0);
      expect(readFileSync(target, "utf8")).toBe("#!/bin/sh\necho 1.2.3\n");
    },
  );
  it("sends musl and unknown platforms to npm", () => {
    stub("Linux", "x86_64", "musl libc");
    expect(install().stderr).toContain("npm install -g @infrawrench/cli");
    stub("FreeBSD", "amd64");
    expect(install().stderr).toContain("npm install -g @infrawrench/cli");
  });
});
