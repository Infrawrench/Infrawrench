"""Group, filter and scroll two independent risk lists."""
import time


def replay(command, snapshot, wait_ready):
    def check(step, expected, missing=""):
        time.sleep(.2)
        command("settle")
        command("settle")
        route,labels=snapshot("org-tool-quotas-"+step)
        assert route=="/quotas",route
        assert any(expected in label for label in labels),(step,labels[-35:])
        assert not missing or all(label!=missing for label in labels),(step,missing)

    def click(x,y=253):
        command(f"click,{x},{y}")
        command("settle")

    check("list","Subnets")
    click(422)
    check("service","Networking")
    click(487)
    check("severity","Over threshold")
    click(1208)
    check("risk","Showing at risk only","Networks")
    click(1208)
    click(357)
    click(1207,704)
    command("scroll,-1400,600")
    check("runway-risk","Traffic","Subnets")
    click(1207,619)
    command("scroll,-1400,600")
    check("runway","Subnets","Showing at risk only")
