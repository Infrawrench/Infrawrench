"""Switch cost sections and inspect the carbon exclusions using only local fixtures."""


def replay(scene):
    def visit(tab, x, key, expected):
        scene.click_button(tab, x, 111)
        scene.command("settle")
        scene.save(scene.name + "-" + key)
        assert expected in (scene.tmp / "rendered.json").read_text(), key

    visit("Carbon", 830, "carbon", "API worker")
    scene.click_button("Why 1 were not estimated", 359, 604)
    scene.command("settle")
    scene.save(scene.name + "-carbon-details")
    assert "Archive node" in (scene.tmp / "rendered.json").read_text()
    visit("Network", 745, "network", "Top flows by estimated cost")
    visit("Commitments & credits", 610, "commitments", "Platform credits")
    visit("Alerts", 400, "alerts", "Change alerts")
    visit("Savings", 476, "savings", "Potential savings")
    def savings(step, present, absent=""):
        scene.command("settle")
        scene.save(scene.name + "-savings-" + step)
        rendered = (scene.tmp / "rendered.json").read_text()
        assert present in rendered and (not absent or absent not in rendered), step

    scene.click_button("Archived 0", 760, 515)
    scene.command("select,finding-kind,oversized")
    savings("filter", "Potential (filtered)")
    scene.click_button("Save view", 470, 341)
    scene.wait_ready("field:finding-name", 8)
    savings("save", "Description (optional)")
    scene.command("edit,finding-name,insert,Compute review")
    scene.command("edit,finding-name,range,14:0")
    scene.command("expect,finding-name,Compute review")
    scene.command("edit,finding-name,blur")
    scene.command("input,finding-detail,Check after the next scan.")
    savings("draft", "Description (optional)")
    scene.click_button("Cancel", 713, 530)
    scene.click_button("Clear filters", 835, 473)
    scene.click_button("Open 0", 310, 515)
    scene.click_button("Refresh", 1210, 171)
    savings("list", "Downsize worker")
    scene.command("check,finding-all")
    savings("selected", "2 selected")
    scene.command("select,finding-bulk,archived")
    scene.click_button("Change status", 574, 570)
    scene.wait_ready("field:finding-detail", 8)
    savings("note", "Move 2 finding(s) to Archived")
    scene.command("input,finding-detail,Reviewed together")
    savings("note-draft", "Note (optional)")
    scene.click_button("Cancel", 685, 505)
    scene.click_button("Clear selection", 690, 570)
    scene.command("select,finding-status-oversized:worker,completed")
    savings("complete", "Move 1 finding(s) to Completed")
    scene.click_button("Cancel", 685, 505)
    scene.command("select,finding-tag,team")
    scene.command("select,finding-value,ops")
    savings("tag", "Downsize worker", "Idle cache")
    visit("Allocation", 917, "allocation", "Tags & allocation")


def local(scene):
    """Signed-out costs should let users inspect local inventory and open the form."""
    def capture(step, expected):
        scene.command("settle")
        scene.save("local-costs-" + step)
        labels = (scene.tmp / "rendered.json").read_text()
        assert expected in labels and "Something went wrong!" not in labels, step

    scene.click_button("Retry", 730, 600)
    capture("retry", "Costs require cloud mode")
    for title, x, step, expected in (
        ("Alerts", 400, "alerts", "Change alerts"),
        ("Savings", 476, "savings", "Potential savings"),
        ("Commitments & credits", 610, "commitments", "Credit burndown"),
        ("Network", 745, "network", "Kubernetes network costs"),
        ("Carbon", 830, "carbon", "Estimated carbon"),
        ("Allocation", 917, "allocation", "Tags & allocation"),
    ):
        scene.click_button(title, x, 111)
        capture(step, expected)
    scene.click_button("Overview", 302, 111)
    scene.command("settle")
    scene.click_button("New budget", 1195, 569)
    scene.wait_ready("field:budget-title", 8)
    capture("budget", "Costs require cloud mode")
    scene.command("scroll,-1500")
    scene.click_button("Cancel", 748, 722)
    scene.command("route,/costs")
