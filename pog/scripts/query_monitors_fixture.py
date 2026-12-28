"""Check mapped account choices, preview, cancellation and the SQL warning."""
import time

def replay(command,snapshot,wait_ready):
    def check(step,wanted):
        time.sleep(.4)
        for _ in range(4):
            command("settle")
        route,labels=snapshot("org-tool-query-monitors-"+step)
        assert route=="/query-monitors",route
        assert any(wanted in label for label in labels),(step,labels[-15:])
    check("list","Open orders")
    command("click,1172,242")
    check("edit","Try it")
    command("click,368,508")
    wait_ready("QueryMonitorsPanel::sample",6)
    check("preview","31ms")
    command("click,436,654")
    command("settle")
    command("click,313,182")
    check("new","Try it")
    command("select,query-target,analytics/billing")
    command("settle")
    command("select,query-target,analytics/")
    command("input,query-sql,SELECT 1; SELECT 2")
    wait_ready("QueryEditor::warning",6)
    check("invalid","A monitor runs one statement")
