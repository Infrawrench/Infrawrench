"""Open synthetic saved reports, change chart displays, and cancel editor drafts."""

import json


def replay(scene):
    def capture(step, expected):
        scene.command("settle")
        scene.save(scene.name + "-" + step)
        assert expected in (scene.tmp / "rendered.json").read_text(), step

    def scroll(amount):
        scene.command(f"scroll,{amount}")
        scene.command("settle")

    def visit(tab, x, step, name, summary, y):
        scene.click_button(tab, x, 111)
        capture(step, name)
        scene.click_button(name + " " + summary, 370, y)
        scene.command("settle")
        scroll(-1800)

    def select_match(name, value, total):
        query = f"report-filter-{name}-query"
        scene.wait_ready("field:" + query, 8)
        scene.command(f"input,{query},{value}")
        scene.command("settle")
        scene.command("submit," + query)
        scene.command("settle")
        assert f"{total} selected" in scene.command("labels"), name

    def network_filters():
        scene.click_button("Direction", 640, 389)
        select_match("directions", "ingr", 1)
        select_match("directions", "egr", 2)
        capture("network-filter", "2 selected")
        scene.click_button("Clear", 898, 461)
        scene.command("settle")
        labels = scene.command("labels")
        assert "2 available" in labels and "2 selected" not in labels
        scene.click_button("Direction", 640, 389)
        scene.command("settle")

    def commitment_filters():
        scene.click_button("Providers", 397, 555)
        scene.command("settle")
        scene.click_button("Providers", 725, 534)
        select_match("providers", "aws", 1)
        scene.click_button("Providers", 725, 534)
        capture("commitment-filter", "AWS")
        assert "1 selected" not in scene.command("labels")
        scene.click_button("Remove the Providers filter", 922, 533)
        scene.command("settle")
        if scene.accessibility:
            scene.command("controls")
            tree = json.loads((scene.tmp / "controls.json").read_text())
            assert "Remove AWS" not in [c["label"] for c in tree["controls"]]

    def edit(step, y):
        scroll(1800)
        scene.click_button("Edit", 1171, y)
        scene.wait_ready("field:saved-report-name", 8)
        network = step == "network-edit"
        capture(step, "Edit network flow report" if network else "Save changes")
        if network:
            # Scroll over the dialog's left padding, clear of the native pickers.
            scene.command("scroll,-1800,346")
            capture("network-footer", "Cancel")
        if scene.accessibility:
            tree = json.loads((scene.tmp / "controls.json").read_text())
            buttons = {
                c["label"] for c in tree["controls"] if c["role"] == "AXButton" and not c["disabled"]
            }
            assert {"Cancel", "Save" if network else "Save changes"} <= buttons, buttons
            if network:
                fields = {field["label"] for field in tree["fields"] if field["reachable"]}
                available = fields | buttons
                assert {"Peer services", "Peer resource types"} <= available, available
        if network:
            network_filters()
        else:
            commitment_filters()
        scene.click_button("Cancel", 825 if network else 766, 733 if network else 660)
        scene.command("settle")
        if scene.accessibility:
            scene.command("controls")
            tree = json.loads((scene.tmp / "controls.json").read_text())
            buttons = {c["label"] for c in tree["controls"] if c["role"] == "AXButton"}
            assert "Edit" in buttons and "Cancel" not in buttons, buttons

    visit("Network", 745, "network", "Service traffic", "Bytes and estimated cost · Daily · Traffic class", 627)
    capture("network-cost", "Totals by Traffic class")
    scene.click_button("Bytes", 420, 320)
    capture("network-bytes", "Totals by Traffic class")
    edit("network-edit", 625)

    visit("Commitments & credits", 610, "commitments", "Compute coverage", "Coverage · Daily · Region", 584)
    capture("coverage", "us-east-1")
    scene.command("select,commitment-report-chart,netSavings")
    capture("savings", "us-east-1")
    scene.click_button("Hide us-east-1", 425, 260)
    capture("hidden", "eu-west-1")
    if scene.accessibility:
        tree = json.loads((scene.tmp / "controls.json").read_text())
        assert "Show us-east-1" in [c["label"] for c in tree["controls"]]
    edit("commitment-edit", 580)
