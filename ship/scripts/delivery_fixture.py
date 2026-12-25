"""DORA metrics, using a fixed deployment history and no live settings changes."""
import time


def replay(command, snapshot, wait_ready, click_button):
    def act(action):
        command(action)
        command("settle")
    def click(x,y):
        act(f"click,{x},{y}")
    def check(step,expected,missing=""):
        time.sleep(.35)
        command("settle")
        route,labels=snapshot("org-tool-delivery-"+step)
        assert route=="/delivery",route
        assert any(expected in label for label in labels),(step,labels[-70:])
        assert not missing or all(missing not in label for label in labels),step

    check("report","Orders release")
    act("select,dora-range,7")
    act("select,dora-scope-dimension,repository")
    check("dimension","Orders release")
    act("select,dora-scope-value,web")
    act("select,dora-group-by,owner")
    check("filtered","Orders release")
    act("select,dora-scope-dimension,")
    act("select,dora-group-by,environment")
    act("select,dora-range,30")
    click(437,177)
    time.sleep(.4)
    act("scroll,-2400,730")
    check("changes","Showing the newest")
    click(306,303)
    act("scroll,2400,700")
    wait_ready("field:dora-scope-value",6)
    check("selected","Database connections")
    act("select,dora-scope-dimension,")
    time.sleep(.4)
    act("scroll,-2400,730")
    click(1115,362)
    check("failed","Orders release")
    click(400,362)
    time.sleep(.4)
    act("scroll,-2400,730")
    check("recoveries","Incident resolved")
    act("scroll,2400,700")
    click_button("Settings", 1216, 109)
    wait_ready("field:dora-failureWindowHours",7)
    check("settings","Failure window (hours)")
    act("input,dora-failureWindowHours,0")
    click_button("Save", 845, 678)
    wait_ready("DeliverySettings::issue",6)
    check("invalid","The failure window must")
    act("key,escape")
    check("returned","Delivery","Failure window (hours)")
