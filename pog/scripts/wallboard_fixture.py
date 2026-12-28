"""Exercise rotation at known boundaries, independent of the machine clock."""
import time
from datetime import datetime

START=int(datetime.fromisoformat("2026-12-15T10:00:01+00:00").timestamp()*1000)

def at(command,seconds):
    command(f"clock,{START + seconds*1000}")
    time.sleep(1.12)
    command("settle")

def replay(command,snapshot,wait_ready):
    def check(step,wanted):
        for _ in range(3):
            command("settle")
        route,labels=snapshot("org-tool-wallboard-"+step)
        assert route=="/wallboard",route
        assert any(wanted in label for label in labels),(step,labels[-15:])
    check("tiles","Probes down")
    at(command,20)
    check("incident","Checkout unavailable")
    command("click,1187,128")
    check("hold","Resume rotation")
    at(command,40)
    command("click,1182,128")
    check("failure","Ingress")
    at(command,180)
    check("stale","not updating")
