"""Spend, usage, saved filters, thresholds and recipients."""

import json
import time

from .shared import check_budget


def replay(scene):
    scene.click_button("New budget", 1195,569)
    scene.wait_ready("field:budget-title")
    # Panel padding is above a full-size dismiss target.
    scene.command("click,399,80")
    scene.command("expect,budget-title,")
    scene.save("new-budget")
    scene.click_button("Usage quantity", 537,264)
    scene.save("budget-usage")
    scene.click_button("Spend", 437,264)
    scene.click_button("Custom cadence", 592,398)
    scene.save("budget-cadence")
    scene.click_button("Explicit periods", 718,398)
    scene.save("budget-periods")
    scene.click_button("Calendar month", 450,398)
    scene.command("scroll,-1500")
    scene.save("budget-bottom")

    def parse_result():
        result = scene.tmp / "budget-parse"
        result.unlink(missing_ok=True)
        for _ in range(20):
            scene.command("budget-parse")
            if result.exists():
                return result.read_text()
            time.sleep(0.05)
        raise AssertionError("Budget query did not settle")

    query = "provider = 'aws' AND tag['env'] IS SET"
    scene.click_button("Query", 480,391)
    scene.save("budget-query")
    scene.command("input,budget-query,provider =")
    assert "^" in parse_result()
    scene.click_button("Rows", 424,391)
    scene.command("expect,budget-query,provider =")
    scene.save("budget-query-error")
    scene.command("input,budget-query," + query)
    assert not parse_result()
    scene.save("budget-query-valid")
    scene.click_button("Rows", 424,391)
    scene.save("budget-query-rows")
    scene.click_button("Filter values", 822,430)
    scene.save("budget-query-options")
    scene.command("picker-key,backspace")
    scene.command("picker-key,down")
    scene.command("picker-key,enter")
    scene.command("picker-key,home")
    scene.command("picker-key,end")
    scene.command("picker-key,escape")
    scene.click_button("Query", 480,408)
    assert not parse_result()
    scene.command("expect,budget-query," + query)
    scene.click_button("Rows", 424,391)
    scene.click_button("Save these rows as a filter…", 497,381)
    scene.save("budget-name-input")
    scene.command("input,saved-filter-name,Cloud scope")
    scene.click_button("Save filter", 815,393)
    scene.save("budget-filter-saved")
    assert json.loads((scene.tmp / "saved-filter.json").read_text()) == {
        "name":"Cloud scope", "id":"saved-test", "filters":[
            {"dimension":"provider","op":"in","values":["aws"]},
            {"dimension":"tag","tagKey":"env","op":"is_set","values":[]},
        ]
    }
    scene.command("scroll,-1500")
    scene.click_button("Cancel", 748,722)
    scene.save("budget-closed")
    (scene.tmp / "member-picker").touch()
    scene.click_button("New budget", 1195,569)
    scene.wait_ready("field:budget-title")
    scene.command("expect,budget-title,")
    scene.command("input,budget-title,logs")
    scene.command("input,budget-amount,12.34")
    scene.command("scroll,-1500")
    scene.command("input,threshold-low,0")
    scene.command("expect,threshold-low,1")
    scene.command("input,threshold-low,1100")
    scene.command("expect,threshold-low,1000")
    scene.command("input,threshold-low,80")
    scene.command("expect,threshold-kind-low,actual")
    scene.command("matches,threshold-kind-low,Actual spend")
    scene.save("budget-threshold")
    scene.command("select,threshold-kind-low,forecast")
    scene.command("settle")
    scene.command("expect,threshold-kind-low,forecast")
    scene.command("matches,threshold-kind-low,Forecast")
    scene.command("scroll,-1500")
    scene.save("budget-forecast")
    for invalid in ("bad@.example.test", "ada@outside.test"):
        scene.command("input,budget-address," + invalid)
        scene.command("submit,budget-address")
        scene.command("expect,budget-address," + invalid)
    scene.save("budget-domain-error")
    for address in ("ADA@EXAMPLE.TEST", "ada@example.test"):
        scene.command("input,budget-address," + address)
        scene.command("submit,budget-address")
        scene.command("expect,budget-address,")
    scene.save("budget-member")
    scene.command("scroll,-1500")
    scene.command("input,budget-address,external@example.test")
    scene.click_button("Add", 837,662)
    scene.command("expect,budget-address,")
    scene.command("scroll,-1500")
    scene.save("budget-recipients")
    scene.command("matches,budget-saved-filter,Apply saved filter…")
    scene.save("budget-filter-picker")
    scene.command("select,budget-saved-filter,saved-test")
    scene.command("settle")
    scene.save("budget-filter-applied")
    scene.click_button("Query", 480,354)
    scene.command("expect,budget-query,")
    scene.command("input,budget-query,provider = 'stale'")
    assert not parse_result()
    scene.command("input,budget-query,service IN (")
    assert "^" in parse_result()
    scene.command("scroll,-1500")
    scene.click_button("Save", 843,722)
    scene.command("snapshot")
    assert not (scene.tmp / "new-budget.json").exists()
    scene.command("input,budget-query,service IN ('a,b', 'storage') AND virtual_tag['team'] IS NOT SET")
    assert not parse_result()
    scene.command("scroll,-1500")
    scene.click_button("Save", 843,722)
    for _ in range(12):
        scene.command("settle")
        if (scene.tmp / "new-budget.json").exists():
            break
    if not (scene.tmp / "new-budget.json").exists():
        scene.save("budget-save-failed")
    check_budget(scene.tmp, low_type="forecast", filters=[
        {"dimension":"service", "op":"in", "values":["a,b","storage"]},
        {"dimension":"virtual_tag", "tagKey":"team", "op":"is_not_set", "values":[]},
    ])
    assert json.loads((scene.tmp / "new-budget.json").read_text())["savedFilterId"] == "saved-test"
    recipients = json.loads((scene.tmp / "new-budget.json").read_text())[
        "emailRecipients"
    ]
    assert recipients == {
        "userIds": ["ada"],
        "addresses": ["external@example.test"],
    }, recipients
