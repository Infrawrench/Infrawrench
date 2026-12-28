"""Paired cost settings interactions. Only the isolated centre fixture mutates."""

import json
import time


def replay(scene):
    def edit(key, value):
        scene.wait_ready("field:" + key, 8)
        scene.command("input," + key + "," + value)
        scene.command("settle")

    def capture(suffix, expected, *fields):
        scene.command("settle")
        scene.save(scene.name + "-" + suffix)
        rendered = (scene.tmp / "rendered.json").read_text()
        assert expected in rendered, (scene.name, suffix, expected, rendered[-520:])
        # Registered handlers can still accept scripted input when a field
        # collapses to zero width. Require a real, reachable native control.
        if scene.inspect_controls:
            tree = json.loads((scene.tmp / "controls.json").read_text())
            visible = {
                field["label"]
                for field in tree["fields"]
                if field["reachable"] and field["rect"]["width"] > 0 and field["rect"]["height"] > 0
            }
            assert not set(fields) - visible, (scene.name, suffix, set(fields) - visible)

    def scroll_dialog(x):
        scene.command(f"scroll,-1600,{x}")
        scene.command("settle")

    def close(action, x, y):
        if scene.inspect_controls:
            tree = json.loads((scene.tmp / "controls.json").read_text())
            buttons = {
                c["label"] for c in tree["controls"] if c["role"] == "AXButton" and not c["disabled"]
            }
            assert {"Cancel", action} <= buttons, buttons
        scene.click_button("Cancel", x, y)
        scene.command("settle")
        if scene.inspect_controls:
            scene.command("controls")
            tree = json.loads((scene.tmp / "controls.json").read_text())
            assert "Cancel" not in [c["label"] for c in tree["controls"]]

    if scene.name == "settings-cost-centres":
        edit("cost-centre-name", "Platform")
        capture("draft", "Add a cost centre", "Cost centre name")
        scene.command("submit,cost-centre-name")
        created = scene.tmp / "created-centre.json"
        deadline = time.monotonic() + 6
        while not created.exists() and time.monotonic() < deadline:
            time.sleep(0.1)
            scene.command("settle")
        capture("added", "Rename", "Move Platform")
        assert json.loads(created.read_text()) == {
            "id": "dept",
            "name": "Platform",
            "description": None,
            "parentId": None,
        }
        scene.command("expect,cost-centre-name,")
        scene.click_button("Rename", 1150, 246)
        scene.wait_ready("field:cost-rename-dept", 8)
        scene.command("expect,cost-rename-dept,Platform")
        capture("rename", "Delete", "Rename Platform")
    elif scene.name == "settings-virtual-tags":
        scene.click_button("New virtual tag", 1162, 108)
        scene.wait_ready("field:vtag-name", 8)
        capture("new", "+ Add rule", "Name", "Key")
        edit("vtag-name", "Delivery team")
        edit("vtag-key", "delivery-team")
        capture("draft", "Description", "Name", "Key", "Description")
        edit("vtag-value-0", "Platform")
        scene.click_button("+ Add rule", 323, 685)
        scene.command("settle")
        scene.click_button("Move rule down", 932, 374)
        scroll_dialog(268)
        scene.wait_ready("field:vtag-value-1", 8)
        scene.command("expect,vtag-value-1,Platform")
        capture("reordered", "Rule 2", "Rule kind", "Value")
        scene.click_button("Remove", 968, 273)
        scroll_dialog(268)
        scene.command("expect,vtag-value-0,")
        capture("removed", "Rule 1", "Rule kind", "Value")
        assert "Rule 2" not in scene.command("labels")
        close("Save", 817, 709)
    elif scene.name == "settings-cost-exports":
        scene.click_button("New export", 1206, 108)
        scene.wait_ready("field:cost-export-name", 8)
        capture("new", "Column layout", "Name", "Column layout")
        edit("cost-export-name", "Finance")
        scene.choose("cost-export-layout", "cost-export-layout", "focus-1.4")
        capture("focus", "FOCUS 1.4", "Name", "Column layout")
        scroll_dialog(318)
        edit("cost-export-bucket", "reports-demo")
        scene.command("expect,cost-export-bucket,reports-demo")
        capture("bucket", "Path-style addressing", "Bucket", "Key prefix", "Region")
        scene.click_button("HTTPS endpoint", 523, 317)
        scroll_dialog(318)
        scene.wait_ready("field:cost-export-url", 8)
        scene.command("expect,cost-export-method,POST")
        scene.command("select,cost-export-method,PUT")
        scene.command("settle")
        scene.command("matches,cost-export-method,PUT")
        capture("https", "X-Infrawrench-Object-Key", "Method", "URL")
        assert "Path-style addressing" not in (scene.tmp / "rendered.json").read_text()
        close("Create export", 797, 701)
    elif scene.name == "settings-billing-rules":
        edit("billing-name", "Customer discount")
        edit("billing-percent", "0")
        capture("invalid", "0% changes nothing", "Rule name", "Percent")
        scene.choose("billing-adjustment", "billing-adjustment", "tiered")
        capture("tiers", "Add a tier", "Tier 1 upper bound", "Tier 3 percent")
        scene.click_button("Add a tier", 483, 502)
        scene.wait_ready("field:billing-tier-limit-2", 8)
        scene.command("expect,billing-tier-limit-2,100000")
        edit("billing-tier-percent-3", "1.5")
        scene.command("expect,billing-tier-percent-3,1.5")
        capture("tier-added", "above 100000", "Tier 3 upper bound", "Tier 4 percent")
        scene.click_button("Remove", 706, 510)
        scene.command("settle")
        scene.command("expect,billing-tier-percent-2,3")
        labels = scene.command("labels")
        assert "above 50000" in labels and "above 100000" not in labels
        scene.command("select,billing-adjustment,expression")
        edit("billing-expression", 'if provider == "aws" then cost * 0.9')
        capture("expression", "The expression is valid.", "Pricing expression")
        scene.click_button("Expression reference", 520, 469)
        capture("reference", "Text is compared exactly.", "Pricing expression")
        scene.click_button("Expression reference", 520, 469)
        scene.command("settle")
        assert "Text is compared exactly." not in (scene.tmp / "rendered.json").read_text()
    elif scene.name == "settings-custom-cost-sources":
        edit("cost-source-name-", "Colo invoices")
        edit("cost-source-currency-", "GBP")
        edit("cost-source-description-", "North region")
        capture("draft", "Add a custom cost source", "Source name", "Default currency", "Description")
