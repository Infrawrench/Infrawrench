"""Exercise the edge latency chart, declaration form and endpoint suggestions."""
import time

def replay(command,snapshot,wait_ready):
    def check(step,wanted):
        time.sleep(.34)
        for _ in range(3):
            command("settle")
        route,labels=snapshot("org-tool-probes-"+step)
        assert route=="/probes",route
        assert any(wanted in label for label in labels),(step,labels[-18:])
    check("list","Ingress")
    command("click,614,171")
    wait_ready("MonitorsPanel::history",6)
    wait_ready("MetricChart::plot",6)
    check("chart","Last 24 hours")
    command("click,941,171")
    wait_ready("DeclareIncidentModal::targets",6)
    check("declare","Pin the moment")
    command("key,escape")
    command("settle")
    command("click,1089,171")
    wait_ready("MonitorEditor::feedback",6)
    check("edit","Failures before alert")
    command("input,probe-url,missing")
    check("invalid","The URL must be absolute")
    command("key,escape")
    command("settle")
    command("click,1137,112")
    wait_ready("MonitorEditor::suggestions",6)
    check("new","Endpoint")
    command("select,probe-endpoint,https://store.example.test/")
    check("endpoint","URL")
