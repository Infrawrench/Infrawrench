"""Use fixture scanner metadata only. Never send a scan or a mutation."""
import time


def replay(command, snapshot, wait_ready):
    def check(step, expected, excluded=""):
        time.sleep(.3)
        command("settle")
        command("settle")
        route, labels = snapshot("org-tool-posture-" + step)
        assert route == "/posture", route
        assert any(expected in label for label in labels), (step, labels[-50:])
        assert not excluded or all(excluded not in label for label in labels), step

    def click(x, y):
        command(f"click,{x},{y}")
        command("settle")

    check("list", "Public bucket")
    click(1105, 346)
    check("rotate", "Infrawrench checks")
    click(424, 474)
    click(1192, 346)
    check("dismiss-leak", "Also close the alert")
    command("select,leak-reason,used-in-tests")
    command("settle")
    command("input,leak-note,Test output")
    check("note", "Also close the alert")
    click(395, 484)
    click(376, 295)
    check("rotated", "Nothing here.", "Demo key")
    click(427, 427)
    check("category", "Public exposure")
    click(496, 427)
    check("account", "Production", "Public exposure")
    click(1182, 506)
    check("dismiss", "Confirm")
    command("input,posture-reason,Static website")
    check("reason", "Confirm")
    click(1031, 552)
    click(317, 745)
    check("dismissed", "Disposable snapshots.")
