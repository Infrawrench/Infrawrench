"""Run an interactive Ship desktop against a temporary comparison profile."""

import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

from comparison_inputs import HERE, ROOT
from native_fixture import fixture


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--screen", default="/home", help="Initial desktop path")
    parser.add_argument("--local", action="store_true", help="Start in local mode")
    parser.add_argument("--compiler", type=Path, default=Path.home() / "shipscript")
    args = parser.parse_args()
    args.scene = False
    with tempfile.TemporaryDirectory(prefix="ship-preview-") as work:
        tmp = Path(work)
        binary = fixture(tmp, args, (), preview=True)
        home = tmp / "home"
        home.mkdir()
        (home / "test-vault").touch()
        shutil.copy(HERE / "tools.json", home / "tools.json")
        paths = ["/usr/bin", "/bin", "/usr/sbin"]
        bun = shutil.which("bun")
        if bun:
            paths.append(str(Path(bun).parent))
        env = {k: v for k, v in os.environ.items() if not k.startswith("PARITY_")}
        env.update(HOME=str(home), PATH=os.pathsep.join(paths), PARITY_TOOLS=str(home),
                   PARITY_DASHBOARD="1")
        if not args.local:
            env["PARITY_FIXTURE"] = "fixture"
        print("Opening Ship preview", args.screen, flush=True)
        return subprocess.call([binary, args.screen], cwd=ROOT, env=env)


if __name__ == "__main__":
    raise SystemExit(main())
