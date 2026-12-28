"""Inspect the same local drafts and selections as access-settings-replay.cjs."""

import json


def check_dialog(scene, label, x, y):
    if scene.inspect_controls:
        tree = json.loads((scene.tmp / "controls.json").read_text())
        button = next(c for c in tree["controls"] if c["label"] == label)
        box = button["rect"]
        # The dialog must be positioned by the window, not the short table
        # beneath it. Check that its dismissal button is over the reference.
        assert abs(box["x"] + box["width"] / 2 - x) < 24, (label, box)
        assert abs(box["y"] + box["height"] / 2 - y) < 24, (label, box)
    scene.click_button(label, x, y)
    scene.command("settle")
    scene.command("ready,workspace:dialog")
    assert (scene.tmp / "ready").read_text() == "no", (label, "dialog remained open")


def replay(scene):
    name = scene.name
    if name == "settings-bastions":
        scene.click_button("New Bastion", 1204, 128)
        scene.wait_ready("workspace:dialog", 6)
        scene.wait_ready("field:bastion-name", 6)
        scene.command("input,bastion-name,build-egress")
        scene.save(name + "-draft")
        scene.command("expect,bastion-name,build-egress")
        check_dialog(scene, "Close", 838, 302)
    elif name == "settings-ssh-host-keys":
        scene.click_button("Revoke", 1218, 220)
        scene.wait_ready("workspace:dialog", 6)
        scene.save(name + "-revoke")
        assert "Currently trusted fingerprint" in (scene.tmp / "rendered.json").read_text()
        check_dialog(scene, "Cancel", 703, 500)
    elif name in ("settings-audit-log", "settings-session-recordings"):
        if name == "settings-audit-log":
            control, value, label = "audit-entity-filter", "dashboard", "dashboard"
        else:
            control, value, label = "recording-status", "complete", "Complete"
        scene.command(f"select,{control},{value}")
        scene.command("settle")
        scene.save(name + "-filtered")
        scene.command(f"matches,{control},{label}")
