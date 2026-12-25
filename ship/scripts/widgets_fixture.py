"""Capture real dashboard cards and their editor, controls and picker."""
def replay(command,snapshot,wait_ready):
    import time

    def check(step,label):
        command("settle")
        if step in ("resized","preview","lower"):
            # Let ResizeObserver, the plotting worker and the GPUI image
            # cache all finish before capturing the new SVG.
            for _ in range(3):
                time.sleep(.24)
                command("settle")
        route, labels=snapshot("org-tool-widgets-"+step)
        assert route=="/dashboard/ops", (step,route)
        assert any(label in t for t in labels), (step,labels[-16:])
    command("click,702,193")
    check("editor","Save & preview runs")
    wait_ready("GraphEditor::source",5)
    command("click,1090,80")
    wait_ready("GraphEditor::preview",5)
    command("settle")
    check("preview","Close editor")
    command("click,1155,80")
    command("settle")
    command("scroll,-4500,410")
    check("lower","Data transfer")
    command("click,875,690")
    check("add","Custom graph")
    command("click,858,688")
    check("picker","Add a custom graph")
    command("input,custom-graph-new-name,Deployments")
    check("create","Create")
    command("click,100,300")
    command("settle")
    command("scroll,4000,395")
    command("settle")
    command("drag,727,444,975,610")
    check("resized","Resize Request latency, now 3 columns wide, 2 rows tall")
