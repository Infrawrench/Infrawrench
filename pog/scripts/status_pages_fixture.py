"""Check the component picker and order in the unpublished draft."""
import time

def replay(command,snapshot,wait_ready):
    def check(step,wanted):
        time.sleep(.3)
        for _ in range(3):
            command("settle")
        route,labels=snapshot("org-tool-status-pages-"+step)
        assert route=="/status-pages",route
        assert any(wanted in label for label in labels),(step,labels[-15:])
        return labels
    check("list","Customer API")
    command("click,378,284")
    wait_ready("field:status-title",4)
    check("edit","Public name")
    command("select,status-component,site")
    wait_ready("field:status-label-site",4)
    command("settle")
    selected = check("selected","Website")
    assert selected.index("Ingress") < selected.index("Website"), selected[-23:]
    # A click on the space beside an arrow must stay inside the dialog.
    command("click,831,614")
    command("settle")
    wait_ready("field:status-label-site",2)
    command("click,816,614")
    labels=check("order","Website")
    assert labels.index("Website") < labels.index("Ingress"), labels[-23:]
    command("key,escape")
    command("settle")
    command("click,1139,109")
    check("new","New status page")
