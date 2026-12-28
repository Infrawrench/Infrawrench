"""Replay the read paths and validation. No valid writes are submitted."""
import time


def replay(command, snapshot, wait_ready):
    def check(step, expected, missing=""):
        time.sleep(.20)
        command("settle")
        route, labels = snapshot("org-tool-backups-" + step)
        assert route == "/backups", route
        assert any(expected in label for label in labels), (step, labels[-76:])
        assert not missing or all(missing not in label for label in labels), step

    def act(action):
        command(action)
        command("settle")

    def click(x, y):
        act(f"click,{x},{y}")

    check("gaps", "No matching snapshots")
    click(535, 431)
    check("rpo", "older than the 24h", "No matching snapshots")
    click(832, 431)
    check("orphan", "Old snapshot", "older than the 24h")
    click(388, 345)
    check("coverage", "Provider-managed")
    click(480, 345)
    check("policies", "All services")
    click(1179, 437)
    act("scroll,-2200,700")
    check("edit", "Save changes")
    click(399, 781)
    click(313, 650)
    act("scroll,-2200,700")
    check("new", "Create policy")
    click(314, 781)
    act("scroll,2200,700")
    wait_ready("BackupsPanel::issue", 6)
    check("invalid", "A policy needs a name")
    act("input,backup-name,Daily")
    act("input,backup-tagKey,tier")
    act("scroll,-2200,700")
    click(463, 724)
    check("selector", "Create policy")
    click(396, 781)
    act("scroll,2200,700")
    click(560, 345)
    check("drills", "A verified drill counts for")
    click(1190, 596)
    act("scroll,-2200,700")
    check("record", "Save drill")
    act("select,drill-outcome,blocked")
    check("blocked", "Save drill", "Minutes to restore")
    click(344, 786)
    act("scroll,-2200,700")
    check("history", "Compared backup totals")
