"""Exercise the native controls against the same captures as the hidden renderer."""
import time


def replay(command,snapshot,wait_ready):
    def act(*actions):
        for action in actions:
            command(action)
            command("settle")

    def check(step,expected,missing=""):
        time.sleep(.25)
        command("settle")
        route,labels=snapshot("org-tool-environments-"+step)
        assert route=="/environments",route
        assert any(expected in label for label in labels),(step,labels[-38:])
        assert not missing or all(missing not in label for label in labels),step

    check("list","Review stack")
    act("click,412,171")
    check("members","Quota exceeded")
    act("click,1069,468")
    wait_ready("Stamp::estimate",8)
    check("stamp","73.00/month")
    act("click,562,281","input,environment-name,pr-570","select,environment-param-0,large","input,environment-note,Ready to review")
    wait_ready("Stamp::estimate",8)
    check("priced","7.20 USD")
    act("input,environment-ttl,169")
    check("limit","limits ephemeral")
    act("click,682,720","click,1116,409")
    check("capture","Preview capture")
    act("input,capture-tag,team","input,capture-value,mobile","click,854,457")
    wait_ready("Capture::captured",8)
    check("preview","What should vary?")
    act("check,capture-vary-0","input,capture-name,Mobile stack","input,capture-description,Disposable copies")
    check("template","Save template")
    act("click,797,690")
    check("cancelled","Quota exceeded","Preview capture")
