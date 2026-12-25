"""Exercise the saved dashboard using the same choices as spend-replay.cjs."""
import json
import time


def replay(command, snapshot, wait_ready, tmp):
    def settle():
        # Wait through query, layout worker, ResizeObserver and image decode.
        for _ in range(4):
            command("settle")
            time.sleep(.16)

    def check(step, label):
        settle()
        route, labels = snapshot("org-tool-spend-" + step)
        assert route == "/dashboard/spend", (step, route)
        assert any(label in t for t in labels), (step, labels[-16:])

    command("select,cost-drill-wg-w-spend,aws")
    check("drill", "All")
    command("click,298,230")
    settle()
    command("click,327,436")
    check("annotation", "Add annotation")
    command("check,annotation-multiple")
    command("input,annotation-note,Changed data retention")
    check("period", "Last day")
    command("click,91,300")
    command("settle")
    command("click,702,193")
    wait_ready("field:chart-chartType")
    check("edit", "Cost basis")
    command("expect,chart-title,Cloud providers")
    command("expect,chart-from,2026-12-01")
    command("expect,chart-to,2026-12-07")
    command("select,chart-xAxis,region")
    settle()
    command("expect,chart-groupBy,provider")
    command("click,91,300")
    command("settle")
    command("click,455,495")
    wait_ready("field:budget-title")
    check("budget", "Parent budget")
    command("expect,budget-title,Application services")
    command("expect,budget-amount,1000")
    command("click,91,300")
    command("settle")
    command("scroll,-4500,425")
    check("lower", "Last week")

    # Focus the outer card through its heading, away from nested graph and
    # resize controls. Exercise the actual key dispatcher and the fixture POST.
    order = tmp / "spend-order.json"
    widgets = json.loads((tmp / "tools.json").read_text())["/dashboards/spend"]["widgets"]
    expected = [{"kind": "widget", "id": w["id"]} for w in sorted(widgets, key=lambda w: w["gridX"])]
    assert expected[0]["id"] == "w-spend"

    def key(value, position=None):
        command("key," + value)
        command("settle")
        labels = [s for s in command("labels") if s.startswith("Moving Cloud providers")]
        if position is None:
            assert not labels, (value, labels)
        else:
            assert any(f"position {position} of {len(expected)}" in s for s in labels), (value, labels)

    command("scroll,4500,425")
    settle()
    command("click,350,201")
    command("settle")
    key("space", 1)
    key("down", 3)
    key("escape")
    assert not order.exists(), "Cancellation must not persist"
    key("enter", 1)
    key("down", 3)
    key("space")
    settle()
    expected.insert(2, expected.pop(0))
    assert json.loads(order.read_text()) == {"cards": expected}
