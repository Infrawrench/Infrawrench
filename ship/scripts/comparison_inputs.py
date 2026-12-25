"""Inputs shared by Electron, the native fixture and the report."""

import json
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess as sp

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
APP_SHORTCUTS = json.loads((HERE / "app-shortcuts.json").read_text())


def app_shortcut_routes():
    section = "apps"
    for name, target in APP_SHORTCUTS:
        yield "app-open-" + name.lower().replace(" ", "-"), "/settings?section=" + section
        if target:
            section = target
            yield "app-gear-" + target, "/settings?section=" + section


NOTIFICATIONS = {
    "teams": (539, 429),
    "email": (539, 492),
    "mobile": (539, 554),
    "sms": (539, 615),
    "routing": (590, 215),
    "events": (712, 215),
    "alerts": (854, 215),
}

PIN_EXAMPLE = "57edfd37-2cc4-43ff-8e36-3beb21ae9fb2"


def tool_keys():
    source = (ROOT / "ship/packages/ui-core/src/products.ship").read_text()
    return re.findall(r'ToolInfo \{ key: "([^"]+)"', source)


def products():
    source = (ROOT / "ship/packages/ui-core/src/products.ship").read_text()
    return re.findall(r'ProductInfo \{ id: "([^"]+)"', source)


def seed_pins(path):
    # Both clients start with the same empty dashboard and real saved workflow.
    result = sp.run(
        [shutil.which("bun"), "--no-env-file", "--no-install", "-e",
         'import { initializeDesktop } from "./ship/dist/infrawrench__ship-ui-core/src/desktop/schema";'
         'if (!initializeDesktop(await Bun.stdin.text())) process.exit(1); console.log("ok")'],
        input=str(path), text=True, cwd=ROOT, check=True, capture_output=True,
    )
    assert result.stdout.strip() == "ok" and path.is_file(), result.stdout
    with sqlite3.connect(path) as db:
        db.execute("INSERT INTO workflows(id,name,source,metric_defs) VALUES (?,?,?,?)",
            (PIN_EXAMPLE,"Release counter","infra.metrics.jobs=4; infra.metrics.healthy=false;",
             json.dumps([{"key":"jobs","label":"Jobs","type":"number","unit":"queued"},
                         {"key":"healthy","label":"Healthy","type":"boolean"}])))


def replace_once(source, old, new):
    if source.count(old) != 1:
        raise ValueError("Fixture no longer matches generated source: " + old)
    return source.replace(old, new)


def unique_fields(pairs):
    fields = {}
    for key, value in pairs:
        if key in fields:
            raise ValueError(f"Duplicate fixture key {key!r}")
        fields[key] = value
    return fields
