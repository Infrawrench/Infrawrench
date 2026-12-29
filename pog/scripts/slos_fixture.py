"""Drive the same SLO sources and freeze suggestion as Reference."""
import time

def replay(command,snapshot,wait_ready):
    def check(step,wanted):
        time.sleep(.34)
        for _ in range(4):
            command("settle")
        route,labels=snapshot("org-tool-slos-"+step)
        assert route==("/slos?slo=availability" if step in ("detail","freeze","edit") else "/slos"),route
        assert any(wanted in label for label in labels),(step,labels[-15:])
        if step in ("new","edit"):
            assert any("Error budget:" in label for label in labels), labels[-23:]
    check("list","Checkout availability")
    command("click,760,184")
    wait_ready("MetricChart::plot",8)
    check("detail","Error budget burndown")
    command("click,1086,241")
    check("freeze","Start freeze")
    command("key,escape")
    command("settle")
    command("click,1106,132")
    wait_ready("field:slo-name",6)
    check("edit","Edit SLO")
    command("key,escape")
    command("settle")
    command("click,367,106")
    wait_ready("SlosPanel::view",8)
    command("settle")
    command("click,1142,112")
    wait_ready("SloEditor::sources",6)
    check("new","Create SLO")
    command("select,slo-kind,probe_latency")
    command("settle")
    command("select,slo-probe,edge")
    check("latency","Good at or under")
    command("select,slo-kind,metric_threshold")
    command("settle")
    command("select,slo-resource,primary")
    command("settle")
    command("select,slo-metric,Latency")
    check("metric","Threshold (ms)")
