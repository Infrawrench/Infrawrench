import { execFileSync } from "node:child_process";
import { copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { root, version } from "./prepare.mjs";

// --prepackaged skips electron-builder's executable edits. GPUI loads icon
// group 1 directly from the process, so link it into the native binary.
export function windowsResource(source) {
  const numbers = version.replaceAll(".", ",") + ",0";
  copyFileSync(join(root, "pog/apps/desktop/assets/icon.ico"), join(source, "icon.ico"));
  writeFileSync(
    join(source, "app.rc"),
    `1 ICON "icon.ico"
1 VERSIONINFO
FILEVERSION ${numbers}
PRODUCTVERSION ${numbers}
FILEOS 0x40004
FILETYPE 1
BEGIN
  BLOCK "StringFileInfo"
  BEGIN
    BLOCK "040904b0"
    BEGIN
      VALUE "CompanyName", "Infrawrench Services, Inc."
      VALUE "FileDescription", "Infrawrench"
      VALUE "FileVersion", "${version}"
      VALUE "OriginalFilename", "Infrawrench.exe"
      VALUE "ProductName", "Infrawrench"
      VALUE "ProductVersion", "${version}"
    END
  END
  BLOCK "VarFileInfo"
  BEGIN
    VALUE "Translation", 0x409, 1200
  END
END
`,
  );
  execFileSync("rc.exe", ["/nologo", "/fo", "app.res", "app.rc"], {
    cwd: source,
    stdio: "inherit",
  });
  return join(source, "app.res");
}
