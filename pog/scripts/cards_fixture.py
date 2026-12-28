"""Compare the card editors and each KPI source with cards-replay.cjs."""
import time


def replay(command, snapshot, wait_ready):
    def check(step, label):
        command("settle")
        route, labels = snapshot("org-tool-cards-" + step)
        assert route == "/dashboard/cards", (route, step)
        assert any(label in t for t in labels), (step, labels[-16:])

    def close():
        command("click,85,300")
        command("settle")

    def preview(step):
        for _ in range(4):
            time.sleep(.19)
            command("settle")
        check(step, "Preview")

    command("click,702,193")
    check("write", "Text card")
    command("expect,card-title,Operating guide")
    command("click,862,280")
    check("preview", "Preview")
    close()
    command("click,948,193")
    wait_ready("field:chart-source")
    command("expect,chart-reportId,monthly")
    preview("kpi")
    for source in ("budget", "commitments", "realized_savings"):
        command("select,chart-source," + source)
        preview(source)
        command("expect,chart-source," + source)
    close()
    command("click,663,405")
    wait_ready("field:chart-months",4)
    command("expect,chart-months,3")
    check("savings", "Realized savings card")
    close()
    command("click,387,765")
    check("add", "Saved report")
    command("click,376,689")
    wait_ready("ReportPicker::result",4)
    check("report", "Compute trend")
