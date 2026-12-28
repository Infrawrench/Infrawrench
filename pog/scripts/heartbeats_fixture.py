"""Check monitoring, inline validation and selecting a provider schedule."""
import time

def replay(command, snapshot, wait_ready):
    def check(step, wanted):
        time.sleep(.45)
        for _ in range(3):
            command("settle")
        route, labels = snapshot("org-tool-heartbeats-" + step)
        assert route == "/heartbeats", route
        assert any(wanted in label for label in labels), (step, labels[-22:])
    check("list", "Usage rollup")
    command("click,618,163")
    wait_ready("MonitorsPanel::history",6)
    wait_ready("MetricChart::plot",6)
    check("history", "No rows available")
    command("click,949,163")
    wait_ready("DeclareIncidentModal::targets",6)
    check("declare","Pin the moment")
    command("key,escape")
    command("settle")
    command("click,1089,163")
    wait_ready("MonitorEditor::feedback",6)
    check("edit", "Interval (minutes)")
    command("input,heartbeat-grace,0")
    check("invalid","The grace period must be")
    command("click,700,565")
    command("settle")
    command("click,1124,108")
    wait_ready("MonitorEditor::suggestions",6)
    command("select,heartbeat-source,backup::schedule")
    check("new", "Next runs")
