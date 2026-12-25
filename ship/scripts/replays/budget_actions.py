"""Exercise the budget form's recipient, threshold menu and name prompt in isolation."""

import json


def replay(scene):
    def controls():
        scene.command("controls")
        return json.loads((scene.tmp / "controls.json").read_text())

    def save(step):
        scene.command("scroll,-1500")
        scene.command("settle")
        scene.save("budget-" + step)

    (scene.tmp / "member-picker").touch()
    scene.click_button("New budget", 1195, 569)
    scene.wait_ready("field:budget-title")
    scene.command("input,budget-title,Logs")
    scene.command("input,budget-amount,12.34")
    scene.command("scroll,-1500")
    scene.wait_ready("field:budget-address")
    scene.command("input,budget-address,ada@example.test")
    scene.command("expect,budget-address,ada@example.test")
    save("preview")
    scene.click_button("Add", 837, 655)
    scene.command("expect,budget-address,")
    save("added")
    scene.click_button("Remove Ada", 449, 594)
    assert "Remove Ada" not in [c["label"] for c in controls()["controls"]]
    scene.choose("budget-threshold-menu", "threshold-kind-low", "forecast")
    scene.command("matches,threshold-kind-low,Forecast")
    save("threshold-menu")

    scene.click_button("Query", 481, 363)
    scene.wait_ready("field:budget-query")
    scene.command("input,budget-query,provider = 'aws'")
    scene.command("settle")
    scene.click_button("Rows", 424, 362)
    scene.command("settle")

    prompt = ""
    outcomes = []
    path = scene.tmp / "saved-filter.json"
    for reply in (None, "   ", "  AWS costs  "):
        scene.click_button("Save these rows as a filter…", 490, 350)
        scene.wait_ready("field:saved-filter-name")
        fields = [f for f in controls()["fields"] if f["reachable"] and "filter named" in f["label"]]
        assert len(fields) == 1, fields
        prompt = prompt or fields[0]["label"]
        assert fields[0]["label"] == prompt
        scene.command("expect,saved-filter-name,")
        if reply is None:
            scene.click_button("Cancel", 747, 360)
        else:
            scene.command("input,saved-filter-name," + reply)
            if reply.strip():
                scene.command("submit,saved-filter-name")
            else:
                scene.click_button("Save filter", 812, 360)
        scene.command("settle")
        if reply and reply.strip():
            for _ in range(20):
                scene.command("settle")
                if path.exists():
                    break
            result = json.loads(path.read_text())
            assert result["name"] == reply.strip()
            assert result["filters"] == [{"dimension": "provider", "op": "in", "values": ["aws"]}]
        else:
            assert not path.exists(), "An empty or cancelled name must preserve the inline rows"
            result = None
        outcomes.append({"reply": reply, "saved": result})
        if reply is None:
            save("name-filter")

    record = {"kind": "prompt", "prompt": prompt, "outcomes": outcomes}
    (scene.out / "budget-name-filter.ship-popup.json").write_text(json.dumps(record, indent=2))
    save("action-saved")
    assert "Remove saved filter" in [c["label"] for c in controls()["controls"]]
    scene.click_button("Cancel", 747, 723)
    assert not (scene.tmp / "new-budget.json").exists()
