// The v2 installer identities, filenames and update format stay in use.
// electron-builder is only a distribution tool. Its input is the already
// compiled native directory and contains no Electron runtime or application.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { out, root, version } from "./prepare.mjs";

export function installers(stage, release) {
  const win = process.platform === "win32";
  const arch = process.arch;
  const project = join(out, "packager");
  const files = join(project, "artifacts");
  rmSync(files, { recursive: true, force: true });
  mkdirSync(project, { recursive: true });
  // The macOS tile includes the system icon grid's inset. Linux uses
  // the full 512px tile from brand/build.sh and Windows its ICO family.
  const icon = join(
    root,
    win ? "pog/apps/desktop/assets/icon.ico" : "pog/apps/web/public/favicon.png",
  );
  const packageInfo = {
    name: "Infrawrench",
    version,
    description: "A tool for managing infrastructure.",
    author: { name: "Infrawrench Services, Inc.", email: "astrid@infrawrench.com" },
    license: "BUSL-1.1",
    homepage: "https://infrawrench.com",
    build: {
      appId: "com.infrawrench.desktop",
      productName: "Infrawrench",
      executableName: "Infrawrench",
      directories: { output: "artifacts" },
      npmRebuild: false,
      electronVersion: "44.11.3",
      // The legacy runtime prints extracted files to stdout, corrupting CLI
      // and Git filter output on machines without FUSE.
      ...(!win && { toolsets: { appimage: "1.0.3" } }),
      // The NSIS 7z plug-in silently skips payloads using the ARM64 filter.
      // ZIP extraction also checks the return value before reporting success.
      ...(win && arch === "arm64" ? { nsis: { useZip: true, differentialPackage: false } } : {}),
      protocols: [{ name: "infrawrench", role: "Editor", schemes: ["infrawrench"] }],
      publish: [
        { provider: "generic", url: "https://infrawrench.com/api/updates", channel: "latest" },
      ],
      win: { icon, artifactName: "Infrawrench-setup-windows-${arch}.exe" },
      linux: { icon, category: "Development", executableArgs: [] },
      appImage: { artifactName: "Infrawrench-${arch}.AppImage", executableArgs: [] },
    },
  };
  writeFileSync(join(project, "package.json"), JSON.stringify(packageInfo, null, 2));
  const opts = { cwd: project, stdio: "inherit" };
  const npm = win ? "npm.cmd" : "npm";
  // Install outside the app tree. No install scripts run from the packager.
  execFileSync(
    npm,
    [
      "install",
      "--no-save",
      "--no-audit",
      "--no-fund",
      "--ignore-scripts",
      "--no-package-lock",
      "electron-builder@26.15.3",
    ],
    { ...opts, shell: win },
  );
  execFileSync(
    process.execPath,
    [
      join(project, "node_modules/electron-builder/cli.js"),
      "--prepackaged",
      stage,
      "--publish",
      "never",
      ...(win ? ["--win", "nsis"] : ["--linux", "AppImage"]),
      `--${arch}`,
    ],
    opts,
  );
  const filename = win
    ? `Infrawrench-setup-windows-${arch}.exe`
    : `Infrawrench-${arch === "x64" ? "x86_64" : arch}.AppImage`;
  if (!readdirSync(files).includes(filename)) throw new Error(`Missing ${filename}`);
  copyFileSync(join(files, filename), join(release, filename));
  if (!win) {
    const output = execFileSync(join(release, filename), ["--cli", "--version"], {
      encoding: "utf8",
      env: { ...process.env, APPIMAGE_EXTRACT_AND_RUN: "1" },
      timeout: 60000,
    });
    if (output !== `${version}\n`)
      throw new Error("AppImage must return clean CLI output without FUSE");
    execFileSync(
      "bash",
      [join(root, "pog/scripts/desktop/linux.sh"), stage, release, icon, version, arch],
      opts,
    );
  }
}
