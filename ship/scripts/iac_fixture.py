"""Replay the read-only reconciliation states using the mock transport."""
import time


def replay(command, snapshot, wait_ready):
    def click(x,y):
        command(f"click,{x},{y}")
        command("settle")

    def check(step, expected, excluded=""):
        time.sleep(.2)
        command("settle")
        route, labels=snapshot("org-tool-iac-"+step)
        assert route=="/iac",route
        assert any(expected in s for s in labels),(step,labels[-35:])
        assert not excluded or all(excluded not in s for s in labels)

    check("list","Coverage gaps")
    click(803,531)
    check("diff","Legacy")
    click(727,531)
    click(860,292)
    check("filtered","Standby","Payments network")
    click(860,292)
    click(337,375)
    check("selected","Generate import blocks (2)")
    click(536,383)
    wait_ready("ImportPlan::result",7)
    check("plan","No import ID available")
    click(362,577)
    click(423,383)
    click(1180,107)
    check("upload","State document")

    # A hidden draft must survive reopening this workspace's form. Use
    # synthetic pasted text only, leaving the picker and submit button alone.
    draft = '{"version":4,"resources":[]}'
    command("input,iac-label,Local sample")
    command("settle")
    command("input,iac-document," + draft)
    command("settle")
    click(1220,107)
    command("visible,iac-document,no")
    click(1220,107)
    wait_ready("field:iac-document",7)
    command("visible,iac-document,yes")
    command("expect,iac-label,Local sample")
    command("expect,iac-document," + draft)
    command("input,iac-document,")
    command("settle")
    command("input,iac-label,")
    command("settle")
