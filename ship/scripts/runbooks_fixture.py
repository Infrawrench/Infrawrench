"""Compare the ordered editor, field validation and live vs completed run details."""
import time


def replay(command, snapshot, wait_ready):
    def check(step, label):
        time.sleep(.22)
        for _ in range(3):
            command("settle")
        route, labels = snapshot("org-tool-runbooks-" + step)
        assert route == "/runbooks", route
        assert any(label in item for item in labels), (step, labels[-21:])

    def send(*events):
        for event in events:
            command(event)
            command("settle")

    check("list", "Rotate credentials")
    send("click,353,350")
    check("expanded", "Confirm the primary")
    send("click,1172,350")
    check("edit", "Steps")
    send("click,1160,583")
    check("order", "Workflow")
    send("scroll,-300,270", "click,373,621", "scroll,2000,270", "click,314,290")
    check("blank", "Add step")
    send("click,317,578", "select,step-kind-1,link")
    check("new", "URL (https only)")
    send("click,307,808")
    wait_ready("RunbooksPanel::issue", 6)
    check("invalid", "A name is required")
    send("scroll,-160,270", "click,373,680", "scroll,2000,270", "click,401,245")
    check("runs", "Alert acknowledged")
    send("click,309,537")
    check("history", "All clear")
