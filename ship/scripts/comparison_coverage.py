"""Account for every captured window state, including those missing a peer."""

from html import escape
import json
from urllib.parse import quote


def inventory(out, rows):
    def stems(suffix):
        return {file.name.removesuffix(suffix) for file in out.glob("*" + suffix)}

    desktop = stems(".electron.png")
    native = stems(".scene.png") | stems(".ship.png")
    popup = stems(".electron-popup.json") | stems(".ship-popup.json")
    registered = {row["screen"] for row in rows}
    return {
        "nativeOnly": sorted(native - desktop - popup),
        "electronOnly": sorted(desktop - native),
        "systemControls": sorted(popup - desktop),
        "unregistered": sorted((desktop & native) - registered),
        "excluded": sorted(row["screen"] for row in rows if not row["scored"]),
        "withoutReplay": sorted(row["screen"] for row in rows if not row["replay"]),
        "withoutControls": sorted(row["screen"] for row in rows if not row["controls"]),
    }


def coverage_section(out, rows):
    states = inventory(out, rows)
    (out / "coverage.json").write_text(json.dumps(states, indent=2))
    captions = {
        "nativeOnly": "Ship captures without an Electron reference",
        "electronOnly": "Electron captures without a Ship reference",
        "systemControls": "System controls with recorded interactions and no Electron image",
        "unregistered": "Captured pairs missing a route in this report",
        "excluded": "Pairs excluded from visual scoring",
        "withoutReplay": "Pairs without a native replay log",
        "withoutControls": "Pairs without a control comparison",
    }
    groups = []
    for key, names in states.items():
        if not names:
            continue
        links = []
        for name in names:
            if key in {"withoutReplay", "withoutControls", "excluded"}:
                links.append(f'<a href="#{quote(name)}">{escape(name)}</a>')
                continue
            files = []
            for suffix, label in [
                ("electron.png", "Electron"), ("scene.png", "Ship"),
                ("ship.png", "Ship"), ("electron-popup.json", "Electron control"),
                ("ship-popup.json", "Ship control"),
            ]:
                path = out / f"{name}.{suffix}"
                if path.is_file():
                    files.append(f'<a href="{quote(path.name)}">{label}</a>')
            links.append(f'{escape(name)} · {" · ".join(files)}')
        groups.append(
            f'<details><summary>{len(names)} {captions[key]}</summary>'
            f'<ul class="inventory"><li>{"</li><li>".join(links)}</li></ul></details>'
        )
    return (
        '<section><h2 id="coverage">Capture coverage</h2>'
        '<p>These counts describe the captures in this folder. They do not measure feature parity. '
        'One screen can appear in multiple groups. <a href="coverage.json">Download coverage data</a></p>'
        + "".join(groups) + "</section>"
    )
