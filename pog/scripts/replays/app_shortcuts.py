"""Check the disclosure icon and adjacent settings target separately."""

import json
from comparison_inputs import APP_SHORTCUTS, app_shortcut_routes


def replay(scene):
    routes = iter(app_shortcut_routes())

    def check_expansion(expected):
        scene.command("settle")
        scene.command("ready,workspace:expanded-app")
        assert ((scene.tmp / "ready").read_text() == "yes") == expected, name

    for index, (name, section) in enumerate(APP_SHORTCUTS):
        y = 289 + 28 * index
        if scene.accessibility:
            scene.command("controls")
            controls = json.loads((scene.tmp / "controls.json").read_text())["controls"]
            sidebar = [c for c in controls if c["role"] == "AXButton"
                       and c["rect"]["x"] < 235 and c["rect"]["y"] > 200]
            row = next(c["rect"] for c in sidebar if c["label"] == name)
            y = round(row["y"] + row["height"] / 2)
            gears = [c for c in sidebar if c["label"] == name + " settings"]
            assert len(gears) == int(bool(section)), name

        key, route = next(routes)
        for expanded in (True, False):
            scene.command(f"click,23,{y}")
            check_expansion(expanded)
            scene.command("route," + route)
            if expanded:
                scene.save(key)
        if section:
            key, route = next(routes)
            scene.click_button(name + " settings", 217, y)
            scene.command("settle")
            scene.command("route," + route)
            scene.wait_ready("workspace:settings")
            check_expansion(False)
            scene.command("hover,1,1")
            scene.save(key)
