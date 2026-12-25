"""Exercise the replay driver and report from synthetic files, with no windows."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from PIL import Image

import compare
from replay_log import ReplayIndex, ReplayLog


class ReplayTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.out = Path(folder.name)

    def capture(self, key, route):
        for suffix in ("electron", "scene"):
            Image.new("RGB", (1280, 820)).save(self.out / f"{key}.{suffix}.png")
        (self.out / f"{key}.electron.json").write_text(json.dumps({"route": "#" + route, "text": key}))

    def report(self):
        compare.main([str(self.out), "--only", "report", "--organization", "--screens", "settings-ssh-keys"])
        return {r["screen"]: r for r in json.loads((self.out / "comparison.json").read_text())}

    def test_failed_replay_cannot_reuse_the_last_passing_dialog(self):
        route = "/settings?section=ssh-keys"
        case = "settings-ssh-keys"
        dialog = case + "-generate"
        self.capture(case, route)
        self.capture(dialog, route)
        with ReplayLog(self.out, case, "first").run() as log:
            log.frame(case, route)
            log.action("click,123,456")
            log.action("input,draft,secret-value")
            log.action("snapshot")
            log.frame(dialog, route)
        result = self.report()
        self.assertEqual(result[dialog]["replay"]["actions"], {"click": 1, "input": 1})
        self.assertNotIn("secret-value", log.path.read_text())
        self.assertTrue(result[dialog]["scored"])
        with self.assertRaises(TimeoutError):
            with ReplayLog(self.out, case, "second").run() as log:
                log.frame(case, route)
                raise TimeoutError("waited too long")
        result = self.report()
        self.assertEqual(result[dialog]["replay"]["status"], "failed")
        self.assertFalse(result[case]["scored"])
        self.assertIsNone(result[dialog]["content"])
        self.assertTrue(result[case]["referenceValid"])
        with ReplayLog(self.out, case, "third").run() as log:
            log.frame(case, route)
        result = self.report()
        self.assertTrue(result[case]["scored"])
        self.assertEqual(result[dialog]["replay"]["status"], "outdated")

    def test_unlogged_screenshot_replacement_is_detected(self):
        key = "home"
        self.capture(key, "/home")
        with ReplayLog(self.out, key, "fixture").run() as log:
            log.frame(key, "/home")
        frame = self.out / (key + ".scene.png")
        index = ReplayIndex(self.out)
        self.assertEqual(index.lookup(key, frame)["status"], "complete")
        Image.new("RGB", (1280, 820), "white").save(frame)
        self.assertEqual(index.lookup(key, frame)["status"], "outdated")

    def test_all_tool_routes_have_explicit_desktop_and_cloud_plans(self):
        routes = []
        for host in ["electron", "ship", "report"]:
            flags = {"electron": ["--background"], "ship": ["--scene", "--accessibility"], "report": []}
            _, selected, _, _, tools = compare.plan([str(self.out), "--only", host, "--organization", "--tools", *flags[host]])
            self.assertEqual(selected, tools)
            routes.append(selected)
        self.assertEqual(routes[0], routes[1])
        self.assertEqual(routes[0], routes[2])
        self.assertIn("org-tool-crypto", routes[0])
        self.assertIn("org-tool-issues", routes[0])
