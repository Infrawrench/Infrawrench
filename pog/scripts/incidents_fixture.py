"""Declared incidents, pager rows, status page selection, history and draft."""
import time

def replay(command,snapshot,wait_ready):
    def check(step,wanted):
        time.sleep(.28)
        for _ in range(3):
            command("settle")
        route,labels=snapshot("org-tool-incidents-"+step)
        assert route == ("/incidents?incident=checkout" if step in ("detail","draft") else "/incidents"),route
        assert any(wanted in label for label in labels),(step,labels[-23:])
    check("list","Checkout unavailable")
    command("click,1110,108")
    wait_ready("DeclareIncidentModal::targets",5)
    check("declare","Tell the public")
    command("input,declare-title,Job failure")
    command("click,555,264")
    command("select,declare-page,main")
    command("settle")
    command("click,440,712")
    check("public","Affected components")
    command("key,escape")
    command("settle")
    command("click,760,362")
    wait_ready("IncidentDetail::timeline",5)
    check("detail","Rerouted the checkout queue")
    command("click,599,406")
    wait_ready("IncidentDetail::markdown",5)
    check("draft","Postmortem draft")
