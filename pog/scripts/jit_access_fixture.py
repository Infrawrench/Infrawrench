"""Use simulated provider resolutions only. No decisions or creation on the desktop."""
import time


def replay(command, snapshot, wait_ready):
    def check(step, expected, missing=""):
        time.sleep(.35)
        command("settle")
        route, labels = snapshot("org-tool-jit-access-" + step)
        policy = step in ("policies","new","target","requirements","edit")
        assert route == ("/settings?section=jit-access" if policy else "/jit-access"), route
        assert any(expected in label for label in labels), (step, labels[-75:])
        assert not missing or all(missing not in label for label in labels), step

    def act(action):
        command(action)
        command("settle")

    def click(x, y):
        act(f"click,{x},{y}")

    check("list", "Check release configuration.")
    act("scroll,-2000,600")
    check("bottom", "Duplicate request.")
    act("scroll,2000,600")
    click(1155, 221)
    wait_ready("RequestForm::access", 6)
    check("form", "Example user (team@example.org)")
    act("select,jit-target,1")
    click(479, 314)
    act("input,jit-reason,Review this change")
    act("input,jit-ticket,OPS-189")
    check("filled", "Send request")
    act("select,jit-policy,audit")
    wait_ready("field:jit-principal", 6)
    check("pick", "Ticket (optional)")
    act("select,jit-principal,auditor")
    check("chosen", "Ticket (optional)")
    click(441, 651)
    check("cancelled", "Request access", "Send request")
    click(1174, 109)
    wait_ready("Policies::view", 8)
    check("policies", "Viewer · Payments")
    click(504, 200)
    wait_ready("Targets::scopes", 6)
    check("new", "What may be requested")
    act("input,jit-name,Release access")
    act("select,jit-scope,payments")
    wait_ready("Targets::roles", 6)
    act("input,jit-role-filter,read")
    act("select,jit-role,reader")
    click(1099, 420)
    check("target", "Remove")
    act("scroll,-2400,700")
    check("requirements", "Policy is on")
    click(620, 511)
    act("scroll,2400,700")
    click(1136, 274)
    act("scroll,2400,700")
    check("edit", "Remove")
