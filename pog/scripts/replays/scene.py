"""Communication with an isolated native process and its screenshot compositor."""

from dataclasses import dataclass
import json
from pathlib import Path
import shutil
import subprocess as sp
import time
from typing import Optional

from PIL import Image

from chat_fixture import ChatServer
from control_diff import center
from replay_log import ReplayLog


@dataclass
class Scene:
    name: str
    tmp: Path
    out: Path
    proc: sp.Popen
    dbpath: Path
    server: Optional[ChatServer]
    accessibility: bool
    inspect_controls: bool
    record: Optional[ReplayLog] = None

    def command(self, action):
        if action == "labels":
            return json.loads((self.tmp / "rendered.json").read_text())
        if action in {"snapshot", "controls"} and self.inspect_controls:
            # Let the completed frame reach AccessKit and the AppKit
            # run loop before traversing the live window hierarchy.
            self.command("settle")
        if self.record:
            self.record.action(action)
        path = self.tmp / "command"
        pending = self.tmp / "pending"
        pending.write_text(action)
        pending.rename(path)
        for _ in range(200):
            if not path.exists():
                if action == "horizontal-thumb":
                    return json.loads((self.tmp / action).read_text())
                return
            if self.proc.poll() is not None:
                break
            time.sleep(0.05)
        raise RuntimeError(f"{self.name} did not handle {action}")

    def choose(self, key, control, value):
        """Exercise a native popup and record its actual contents before and after."""
        def menu():
            self.command("settle")
            self.command("menu," + control)
            return json.loads((self.tmp / "menu.json").read_text())

        before = menu()
        assert any(o["value"] == value and not o["disabled"] for o in before["options"]), before
        self.command(f"select,{control},{value}")
        after = menu()
        assert after["value"] == value, (control, after)
        evidence = {
            "kind": "select", "before": before["value"], "options": before["options"],
            "after": after["value"],
        }
        (self.out / (key + ".pog-popup.json")).write_text(json.dumps(evidence, indent=2))

    def click_button(self, label, x, y):
        # Dispatch a genuine pointer event. With accessibility enabled,
        # the old coordinates only disambiguate repeated button names.
        if self.accessibility:
            self.command("controls")
            tree = json.loads((self.tmp / "controls.json").read_text())
            buttons = [c for c in tree["controls"] if c["role"] in ("AXButton", "AXRadioButton", "AXCheckBox")]
            points = [center(c) for c in buttons if c["label"].strip() == label.strip()]
            assert points, (self.name, label, [c["label"] for c in buttons[-25:]])
            x, y = min(points, key=lambda p: (p[0] - x)**2 + (p[1] - y)**2)
        self.command(f"click,{round(x)},{round(y)}")

    def wait_ready(self, slot, timeout=25):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            # This window has no display link. Repaint dependent components
            # before reading either their async state or the field registry.
            self.command("settle")
            if slot.startswith("field:"):
                self.command("field-ready," + slot[6:])
            else:
                self.command("ready," + slot)
            if (self.tmp / "ready").read_text() == "yes":
                return
            time.sleep(0.2)
        self.save(self.name + "-timeout")
        raise TimeoutError(f"Expected {slot} to be ready")

    def save(self, key):
        # A mutation may resolve midway through layout. Flush it before
        # comparing the sidebar, workspace tabs and conversation together.
        if self.name in ("org-chat-list", "org-chat-empty"):
            self.command("hover,1,1")
            self.command("snapshot")
            self.command("snapshot")
        time.sleep(0.4)
        fields = self.tmp / "fields"
        fields.mkdir(exist_ok=True)
        for bitmap in fields.glob("*.png"):
            bitmap.unlink()
        self.command("snapshot")
        with Image.open(self.tmp / "frame.png") as frame:
            result = frame.convert("RGBA")
            for bitmap in sorted(fields.glob("*.png")):
                _, x, y = map(int, bitmap.stem.split("_"))
                with Image.open(bitmap) as overlay:
                    result.alpha_composite(overlay.convert("RGBA"), (x, y))
            result.convert("RGB").save(self.out / (key + ".scene.png"))
        tree = self.out / (key + ".accessibility.json")
        if self.inspect_controls:
            shutil.copyfile(self.tmp / "controls.json", tree)
            if key in {"profile-delete", "profile-enroll"}:
                observed = json.loads(tree.read_text())
                buttons = {c["label"]: bool(c["disabled"]) for c in observed["controls"] if c["role"] == "AXButton"}
                expected = {"Cancel": False, "Delete account": True} if key == "profile-delete" else {"Close": False, "Turn on two-factor": True}
                assert buttons == expected, (key, buttons)
                assert observed["fields"] and all(f["reachable"] and f["label"] for f in observed["fields"]), key
        else:
            tree.unlink(missing_ok=True)
        if self.record:
            self.record.frame(key, (self.tmp / "route.txt").read_text())
