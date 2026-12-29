"""Run the report tests without opening a window or starting either application."""

import json
import tempfile
import popup_comparison
import unittest
from pathlib import Path

from PIL import Image
from control_diff import match_controls
from comparison_coverage import inventory
from visual_diff import compare_pixels


def button(x, label="Delete", **attrs):
    return dict(
        label=label, role=attrs.pop("role", "button"), rect={"x": x, "y": 90, "width": 60, "height": 22}, **attrs
    )


class ReportTests(unittest.TestCase):
    def test_coverage_distinguishes_unpaired_system_controls_and_unlogged_frames(self):
        with tempfile.TemporaryDirectory() as root:
            out = Path(root)
            for name in ("a.scene.png", "b.reference.png", "c.scene.png", "c.reference-popup.json",
                         "d.reference.png", "d.pog.png", "e.reference.png", "e.scene.png"):
                (out / name).touch()
            rows = [dict(screen="e", scored=True, replay=None, controls=None)]
            result = inventory(out, rows)
            self.assertEqual(result["nativeOnly"], ["a"])
            self.assertEqual(result["referenceOnly"], ["b"])
            self.assertEqual(result["systemControls"], ["c"])
            self.assertEqual(result["unregistered"], ["d"])
            self.assertEqual(result["withoutReplay"], ["e"])
            self.assertEqual(result["withoutControls"], ["e"])

    def test_popup_evidence_checks_order_disabled_state_and_effect(self):
        with tempfile.TemporaryDirectory() as root:
            out = Path(root)
            menu = dict(kind="select", before="manual", after="cron", options=[
                dict(value="manual", label="Manual", disabled=False),
                dict(value="cron", label="Cron", disabled=False),
            ])
            (out / "trigger.reference-popup.json").write_text(json.dumps(menu))
            self.assertEqual(popup_comparison.compare(out)["trigger"]["status"], "unpaired")
            native = out / "trigger.pog-popup.json"
            native.write_text(json.dumps(menu))
            self.assertEqual(popup_comparison.compare(out)["trigger"]["status"], "matched")
            for changed in (menu["options"][::-1], [menu["options"][0], dict(menu["options"][1], disabled=True)]):
                native.write_text(json.dumps(dict(menu, options=changed, after="manual")))
                self.assertEqual(popup_comparison.compare(out)["trigger"]["differences"], ["options", "after"])
            self.assertEqual(inventory(out, [])["systemControls"], ["trigger"])

    def test_noninteractive_table_structure_cannot_cover_a_missing_action(self):
        ref = {"controls": [button(50)]}
        native = {"controls": [button(50, role="AXCell"), button(50, "", role="AXRow")], "fields": []}
        report = match_controls("table", ref, native)
        self.assertEqual(report["structure"], {"AXCell": 1, "AXRow": 1})
        self.assertEqual(report["unmatched"], ["Delete"])
        self.assertEqual(report["unnamed"], [])
        self.assertEqual(report["matched"], 0)

    def test_single_control_cannot_cover_two_references(self):
        ref = {"controls": [button(100), button(250), button(1300), button(420, hidden=True)]}
        result = match_controls("table", ref, {"controls": [button(251)], "fields": []})
        self.assertEqual(result["expected"], 2)
        self.assertEqual(result["matched"], 1)
        self.assertEqual(result["unmatched"], ["Delete"])
        self.assertEqual(result["displaced"], [])

    def test_inaccessible_field_is_not_a_match(self):
        ref = {"controls": [button(100, "Email")]}
        field = button(100, "Email", reachable=False)
        result = match_controls("general", ref, {"controls": [], "fields": [field]})
        self.assertEqual(result["matched"], 0)
        self.assertEqual(result["unreachable"], [field])
        self.assertEqual(result["unmatched"], ["Email"])

    def test_names_and_disabled_flags_are_separate_from_layout(self):
        ref = {"controls": [button(100, "Name", disabled=True), button(182, "Action")]}
        tree = {
            "controls": [button(182, "")],
            "fields": [button(120, " name ", disabled=False)],
        }
        result = match_controls("table", ref, tree)
        self.assertEqual(result["matched"], 1)
        self.assertEqual(result["disabled"][0]["expectedDisabled"], True)
        self.assertEqual(result["displaced"][0]["dx"], 20)
        self.assertEqual(result["unnamed"], tree["controls"])
        self.assertEqual(result["unmatched"], ["Action"])

    def test_cache_depends_on_capture_bytes_and_respects_region_boundaries(self):
        with tempfile.TemporaryDirectory() as tmp:
            ref, native, output = [Path(tmp) / f"case.{key}.png" for key in ("reference", "scene", "diff")]
            pixels = Image.new("RGB", (1280, 820))
            pixels.save(ref)
            pixels.save(native)
            zero = compare_pixels(ref, native, output)
            self.assertEqual(zero, {"tabs": 0, "sidebar": 0, "content": 0})
            stamp = output.stat().st_mtime_ns
            self.assertEqual(compare_pixels(ref, native, output), zero)
            self.assertEqual(output.stat().st_mtime_ns, stamp)
            pixels.paste((16, 16, 16), box=(240, 68, 1280, 820))
            pixels.paste((15, 15, 15), box=(0, 68, 240, 820))
            pixels.save(native)
            expected = {"content": 100, "sidebar": 0, "tabs": 0}
            self.assertEqual(compare_pixels(ref, native, output), expected)
            output.write_bytes(b"unfinished copy")
            self.assertEqual(compare_pixels(ref, native, output), expected)
            Image.new("RGB", (820, 1280)).save(ref)
            with self.assertRaises(ValueError):
                compare_pixels(ref, native, output)

if __name__ == "__main__":
    unittest.main()
