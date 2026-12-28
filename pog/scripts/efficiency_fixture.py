"""Replay list, editor, currency and category drill-down using native controls."""
import time

def replay(command, snapshot, wait_ready):
    def check(step, expected):
        for _ in range(3):
            time.sleep(.12)
            command("settle")
        route, labels = snapshot("org-tool-k8s-efficiency-" + step)
        assert route.startswith("/k8s-efficiency"), route
        assert any(expected in label for label in labels), (step, labels[-16:])

    command("click,1198,109")
    wait_ready("EfficiencyDialog::draft", 8)
    check("new", "New efficiency report")
    command("click,325,675")
    check("filter", "Choose values")
    command("click,834,731")
    command("settle")
    command("click,351,220")
    wait_ready("EfficiencyDetail::view", 8)
    wait_ready("InteractivePlot::plot", 6)
    check("detail", "All efficiency reports")
    command("click,392,291")
    time.sleep(.7)
    check("usd", "US$392")
    command("scroll,-4000,565")
    command("settle")
    command("click,305,664")
    command("settle")
    command("scroll,-4000,565")
    check("expanded", "US$112")
    command("scroll,4000,565")
    command("settle")
    command("click,644,207")
    wait_ready("EfficiencyDialog::draft", 8)
    check("edit", "Edit efficiency report")
