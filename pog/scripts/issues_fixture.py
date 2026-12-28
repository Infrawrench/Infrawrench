"""Preview each destination using the actual accessible controls. Never submit."""
import json
import time

from control_diff import center


def replay(command, snapshot, controls, wait_ready):
    def control(label):
        tree = json.loads(controls.read_text())
        actions = [c for c in tree["controls"] if c["role"] in ("AXButton", "AXRadioButton")]
        candidates = [c for c in actions if c["label"] == label]
        assert candidates, (label, [(c["label"],c["role"]) for c in tree["controls"][-16:]])
        return min(candidates, key=lambda c: center(c)[1])

    def press(label):
        button = control(label)
        assert not button["disabled"], label
        x, y = center(button)
        command(f"click,{round(x)},{round(y)}")
        command("settle")

    def check(step, label, enabled=None):
        command("hover,1,1")
        for _ in range(4):
            command("settle")
            time.sleep(.08)
        path, words = snapshot("org-tool-issues-" + step)
        assert path == "/posture", path
        assert any(label in word for word in words), (step, label, words[-22:])
        if enabled is not None:
            assert bool(control("Create issue")["disabled"]) != enabled, step

    check("list","File an issue")
    press("File an issue")
    check("choose","Several trackers are connected",False)
    press("Jira")
    wait_ready("field:issue-project")
    check("jira","File a Jira issue",True)
    command("select,issue-project,SEC")
    command("settle")
    command("input,issue-summary,Review public bucket")
    check("project","Labels: infrawrench, posture-finding",True)
    press("Linear")
    wait_ready("field:issue-team")
    check("linear","File a Linear issue",True)
    press("GitHub")
    wait_ready("field:issue-repo")
    check("github","File a GitHub issue",True)
    command("select,issue-repo,18:review/catalog")
    check("permission","Review permissions on GitHub",False)
    press("Cancel")
    check("cancelled","File an issue")
