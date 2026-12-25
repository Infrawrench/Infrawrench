"""Build the Electron reference with local data or a simulated organization."""

from argparse import ArgumentParser
from pathlib import Path
import shutil
import subprocess
import tempfile

parser = ArgumentParser(description=__doc__)
parser.add_argument("desktop", type=Path)
parser.add_argument("--renderer-only", action="store_true", help="Reuse a built reference shell and preload")
parser.add_argument("--local", action="store_true", help="Use the local desktop renderer without organization substitutions")
args = parser.parse_args()
desktop = args.desktop.resolve()
output = ".parity-local" if args.local else ".parity-cloud"
fixture = Path(__file__).with_name("fixture-electron.ts").resolve()
config = (desktop / "electron.vite.config.ts").read_text()
if args.renderer_only:
    shell = desktop / output
    if args.local and not (shell / "main/index.js").is_file():
        shell = desktop / ".parity-cloud"
    if not all((shell / part / "index.js").is_file() for part in ("main", "preload")):
        parser.error("Build the complete Electron fixture before using --renderer-only")
    if shell != desktop / output:
        for part in ("main", "preload"):
            shutil.copytree(shell / part, desktop / output / part, dirs_exist_ok=True)
    if config.count("export default defineConfig(") != 1:
        raise RuntimeError("Cannot locate the reference Electron config")
    config = config.replace("export default defineConfig(", "const fullConfig = defineConfig(")
    config += """
export default defineConfig(async env => {
  const result = typeof fullConfig === "function" ? await fullConfig(env) : await fullConfig;
  return {renderer: result.renderer};
});
"""
marker = "      TanStackRouterVite({"
if config.count(marker) != 1:
    raise RuntimeError("Cannot locate renderer plugins")
with tempfile.NamedTemporaryFile(mode="w", suffix=".ts", dir=desktop) as fp:
    fp.write(f'import comparisonFixture from "{fixture}";\n')
    mode = "local" if args.local else "organization"
    fp.write(config.replace(marker, f'      comparisonFixture("{mode}"),\n' + marker))
    fp.flush()
    subprocess.run(
        [
            desktop / "node_modules/.bin/electron-vite",
            "build",
            "--config",
            fp.name,
            "--outDir",
            output,
        ],
        cwd=desktop,
        check=True,
    )
