"""Preview a revert with one conflict. Never send an apply request."""
import time


def replay(command, snapshot, wait_ready):
    def check(step, wanted, absent=""):
        time.sleep(.25)
        for _ in range(3):
            command("settle")
        route, labels = snapshot("org-tool-changes-" + step)
        assert route == "/changes", route
        assert any(wanted in s for s in labels), (step, labels[-21:])
        assert not absent or all(absent not in s for s in labels)

    check("list","Annotate cost graph")
    command("click,1168,241")
    check("diff","Billing")
    command("click,1221,241")
    wait_ready("RevertDialog::preview", 7)
    check("preview","This field is editable.")
    command("click,804,557")
    command("settle")
    command("click,1168,241")
    command("settle")
    command("select,changes-kind-filter,updated")
    wait_ready("ChangesPanel::impacts", 7)
    check("kind","Payments network","Hide diff")
