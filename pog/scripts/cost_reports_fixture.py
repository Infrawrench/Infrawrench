"""Replay the cost report library and detail controls against the local fixture."""
import time


def replay(command, snapshot, wait_ready):
    def check(step, expected):
        for _ in range(3):
            time.sleep(.10)
            command("settle")
        route, labels = snapshot("org-tool-cost-reports-" + step)
        assert route.startswith("/cost-reports"), route
        assert any(expected in label for label in labels), (step, labels[-14:])

    def close():
        command("click,66,280")
        command("settle")

    command("check,select-report/monthly")
    check("selected", "1 selected")
    command("check,select-report/monthly")
    time.sleep(.3)
    command("settle")
    command("click,1194,150")
    wait_ready("field:chart-groupBy")
    check("new", "Chart type")
    close()
    command("click,1110,202")
    wait_ready("ReportActionDialog::info")
    check("move", "Top level (no folder)")
    close()
    command("click,998,202")
    wait_ready("PlacementDialog::boards")
    check("place", "Show on a dashboard")
    close()
    command("click,582,204")
    wait_ready("CostGraphCard::result")
    wait_ready("ReportForecasts::view")
    wait_ready("ReportAnnotations::result")
    check("detail", "All reports")
    command("click,895,120")
    wait_ready("ExportDialog::view", 6)
    check("export", "Start export")
    command("expect,export-from,2026-12-01")
    command("expect,export-to,2026-12-07")
    close()
    command("click,1200,596")
    wait_ready("ForecastEditor::options", 5)
    check("forecast", "Scenario models, in order")
    close()
    command("click,1195,739")
    wait_ready("field:annotation-note", 5)
    check("annotation", "Note")
    close()
    command("click,1180,800")
    wait_ready("field:delivery-emails", 5)
    check("schedule", "New delivery schedule")
    close()

    command("scroll,-4500,425")
    check("lower", "No anomaly alert on this report yet.")
    command("click,1221,719")
    wait_ready("ReportAlertEditor::problem", 5)
    command("scroll,-4500,425")
    check("alert", "Minimum rise per day")
