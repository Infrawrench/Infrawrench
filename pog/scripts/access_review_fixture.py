"""Check scoped access-review groupings, keyboard-ready rows and accepted risks."""
import time


def replay(command, snapshot, wait_ready):
    def check(step, expected, missing=""):
        time.sleep(.35)
        command("settle")
        route, labels = snapshot("org-tool-access-review-" + step)
        assert route == "/access-review", route
        assert any(expected in label for label in labels), (step, labels[-75:])
        assert not missing or all(missing not in label for label in labels), step

    def act(action):
        command(action)
        command("settle")

    def click(x, y):
        act(f"click,{x},{y}")

    check("list", "Admin privileges")
    click(1206, 494)
    check("reason", "Confirm")
    act("input,access-reason,Audited exception")
    check("typed", "Cancel")
    click(750, 569)
    click(1161, 415)
    check("account", "Production", "Confirm")
    click(1217, 415)
    check("kind", "Builder key")
    click(409, 415)
    check("principals", "Service account key", "Admin privileges")
    click(317, 685)
    act("scroll,-2000,600")
    check("history", "Handled by SSO")
    click(317, 646)
    click(309, 415)
    click(1095, 415)
    click(445, 331)
    check("window", "Stale principal")
