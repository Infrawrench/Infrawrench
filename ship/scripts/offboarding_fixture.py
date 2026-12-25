"""Inspect an example offboarding. No grant, account or membership changes."""
import time


def replay(command, snapshot, wait_ready, click_button=None):
    def check(step, expected, missing=""):
        time.sleep(.35)
        command("settle")
        route, labels = snapshot("org-tool-offboarding-" + step)
        suffix = "" if step in ("list","typed","returned") else "?offboarding=off-2" if step == "completed" else "?offboarding=off-1"
        assert route == "/offboarding" + suffix, route
        assert any(expected in label for label in labels), (step, labels[-75:])
        assert not missing or all(missing not in label for label in labels), step

    def act(action):
        command(action)
        command("settle")

    def click(x, y):
        act(f"click,{x},{y}")

    def button(label, x, y):
        if click_button is None:
            click(x, y)
        else:
            click_button(label, x, y)
            command("settle")

    check("list", "Avery Example")
    act("input,offboard-email,user@example.org")
    act("input,offboard-aliases,example, alternate@example.org")
    check("typed", "Start offboarding")
    click(330, 280)
    wait_ready("field:offboard-alias", 6)
    check("detail", "Team membership")
    act("input,offboard-alias,alternate")
    check("alias", "Example token")
    act("scroll,-2200,700")
    check("bottom", "Test environment")
    button("Transfer ownership", 1047, 449)
    wait_ready("field:offboard-owner-resource", 5)
    check("transfer", "Cancel")
    act("select,offboard-owner-resource,other")
    command("expect,offboard-owner-resource,other")
    check("member", "Cancel")
    button("Reassign", 918, 580)
    wait_ready("field:offboard-owner-rotation", 6)
    command("expect,offboard-owner-resource,other")
    command("expect,offboard-owner-rotation,")
    check("both", "Cancel")
    button("Cancel", 1188, 449)
    button("Cancel", 1188, 580)
    button("Transfer ownership", 1047, 449)
    wait_ready("field:offboard-owner-resource", 5)
    command("expect,offboard-owner-resource,other")
    button("Cancel", 1188, 449)
    click(299, 766)
    act("scroll,-2200,700")
    check("rejected", "Other principal")
    button("Reassign", 904, 534)
    wait_ready("field:offboard-owner-rotation", 6)
    check("reassign", "Cancel")
    button("Cancel", 1188, 534)
    act("scroll,2200,700")
    click(309, 106)
    wait_ready("field:offboard-email", 6)
    check("returned", "Avery Example")
    click(330, 335)
    check("completed", "Reopen")
