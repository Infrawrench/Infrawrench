"""Regression for the monitor editor and incident handoff."""
import time

def replay(command,snapshot,wait_ready):
    def check(step,wanted):
        time.sleep(.36)
        for _ in range(3):
            command("settle")
        route,labels=snapshot("org-tool-metric-alerts-"+step)
        assert route=="/metric-alerts",route
        assert any(wanted in label for label in labels),(step,labels[-16:])
    check("rules","Search index")
    command("click,1089,171")
    wait_ready("RuleFields::preview",6)
    check("edit","right now")
    command("key,escape")
    command("settle")
    command("click,1130,371")
    wait_ready("DeclareIncidentModal::targets",6)
    check("incident","Pin the moment")
    command("key,escape")
    command("settle")
    command("click,1143,112")
    wait_ready("RuleFields::preview",6)
    check("new","right now")
    command("select,metric-provider,cloud")
    command("settle")
    command("select,metric-type,vm")
    wait_ready("RuleFields::keys",5)
    command("select,metric-key,CPU")
    wait_ready("RuleFields::preview",6)
    check("filter","Threshold (%)")
