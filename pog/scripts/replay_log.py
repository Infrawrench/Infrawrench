"""Track native replays so an interrupted run cannot inherit old passing screenshots."""

from collections import Counter
from contextlib import contextmanager
from datetime import datetime, timezone
from hashlib import sha256
import json


def digest(path):
    h = sha256()
    with path.open("rb") as file:
        for block in iter(lambda: file.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


class ReplayLog:
    """Write status before starting each case and after each completed frame.

    Record action kinds only. An input payload can contain a synthetic secret
    or prose that does not belong in a public comparison report.
    """

    def __init__(self, out, case, build):
        self.out = out
        self.path = out / (case + ".replay.json")
        self.actions = Counter()
        previous = json.loads(self.path.read_text()) if self.path.exists() else {}
        pending = set(previous.get("pending", [])) | previous.get("frames", {}).keys()
        self.entry = {
            "case": case,
            "build": build,
            "started": datetime.now(timezone.utc).isoformat(),
            "status": "running",
            "pending": sorted(pending),
            "frames": {},
        }

    def write(self):
        tmp = self.path.with_suffix(".pending")
        tmp.write_text(json.dumps(self.entry, indent=2))
        tmp.replace(self.path)

    def action(self, message):
        kind = message.partition(",")[0]
        if kind in {"click", "hover", "scroll", "drag", "input", "edit", "select", "check", "submit", "key", "picker-key"}:
            self.actions[kind] += 1

    def frame(self, key, route):
        self.entry["frames"][key] = {
            "sha256": digest(self.out / (key + ".scene.png")),
            "route": route,
            "actions": dict(self.actions),
        }
        if key in self.entry["pending"]:
            self.entry["pending"].remove(key)
        self.write()

    @contextmanager
    def run(self):
        self.write()
        try:
            yield self
        except BaseException as error:
            self.entry.update(status="failed", error=type(error).__name__)
            raise
        else:
            self.entry["status"] = "complete"
        finally:
            self.entry["finished"] = datetime.now(timezone.utc).isoformat()
            self.write()


class ReplayIndex:
    def __init__(self, out):
        self.cases = {}
        self.frames = {}
        # An event state can occur in multiple replays. Use its latest run.
        for path in sorted(out.glob("*.replay.json"), key=lambda p: p.stat().st_mtime_ns):
            entry = json.loads(path.read_text())
            case = entry["case"]
            self.cases[case] = entry
            for name in {case, *entry["pending"], *entry["frames"]}:
                self.frames[name] = entry

    def lookup(self, key, image):
        entry = self.frames.get(key)
        if entry is None:
            return None
        frame = entry["frames"].get(key)
        status = entry["status"]
        if status == "complete" and (not frame or frame["sha256"] != digest(image)):
            status = "outdated"
        return {
            "case": entry["case"],
            "status": status,
            "build": entry["build"],
            "route": frame.get("route") if frame else None,
            "actions": frame.get("actions") if frame else None,
        }
