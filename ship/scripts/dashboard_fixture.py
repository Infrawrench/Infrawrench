"""Exercise dashboard controls through the native renderer and inspect mock API writes."""
import json
import time


def replay(scene):
    command, save, tmp = scene.command, scene.save, scene.tmp
    click = scene.click_button

    def written(file):
        command("snapshot")
        path = tmp / ("dashboard-" + file)
        for _ in range(25):
            if path.exists():
                return json.loads(path.read_text()) if file.endswith(".json") else True
            time.sleep(0.1)
        raise AssertionError("Dashboard did not write " + file)

    scene.wait_ready("workspace:default-dashboard")
    save("org-dashboard")
    command("key,cmd-k")
    command("expect,command-palette-input,")
    save("dashboard-palette")
    command("input,command-palette-input,>")
    command("field-key,command-palette-input,pagedown")
    save("dashboard-actions")
    command("field-key,command-palette-input,pageup")
    def wait_label(text):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            command("snapshot")
            if text in command("labels"):
                return
            time.sleep(0.1)
        raise AssertionError(f"Expected label {text!r}")

    command("input,command-palette-input,>zzzzz")
    save("dashboard-no-actions")
    assert "No actions match “zzzzz”" in command("labels")
    command("input,command-palette-input,zzzzz")
    wait_label("Nothing matches “zzzzz”")
    save("dashboard-no-results")
    assert "Nothing matches “zzzzz”" in command("labels")
    command("input,command-palette-input,Operations")
    wait_label("Star Operations")
    save("dashboard-search")
    command("field-key,command-palette-input,cmd+enter")
    command("route,/dashboard/ops")
    save("dashboard-palette-tab")
    _assert_tabs(tmp, "Operations")
    click("Create new dashboard", 216, 165)
    save("dashboard-new")
    command("input,new-dashboard-name,  Platform  ")
    command("blur,new-dashboard-name")
    assert written("created.json") == {"name":"Platform"}
    save("dashboard-created")
    click("Delete dashboard Platform", 214, 249)
    assert written("removed")
    save("dashboard-removed")
    click("New tab", 137, 49)
    save("dashboard-tabs")
    command("route,/home")
    click("Operations", 96, 221)
    command("route,/dashboard/ops")
    save("dashboard-sidebar-tab")
    _assert_tabs(tmp, "Operations", "Home")
    click("Home", 44, 135)
    command("route,/home")
    command("click,168,49")
    for key, route in [("left", "/dashboard/ops"), ("right", "/home"),
                       ("home", "/dashboard/ops"), ("end", "/home")]:
        command("key," + key)
        command("route," + route)
    _drag_tabs(command, save, tmp)
    command("route,/dashboard/ops")
    click("Default", 884, 116)
    save("dashboard-default")
    command("click,759,185")
    assert written("default.json") == {"dashboardId": "ops"}
    click("★ Default", 884, 116)
    save("dashboard-personal")
    command("click,759,185")
    assert written("clear")
    click("Star Operations", 414, 116)
    save("dashboard-starred")
    assert written("star.json") == {}
    click("Unstar Operations", 414, 116)
    assert written("unstar")
    click("Share", 1166, 116)
    save("dashboard-share")
    command("select,sharing-kind,role")
    command("select,sharing-who,role-admin")
    command("select,sharing-level,editor")
    click("Add", 1026, 473)
    save("dashboard-share-role")
    click("Save", 1023, 548)
    assert written("grants.json") == {
        "orgAccess": "viewer",
        "grants": [
            {"principalKind":"member","principalId":"other","level":"viewer"},
            {"principalKind":"role","principalId":"role-admin","level":"editor"},
        ],
    }
    click("Download PDF", 958, 116)
    assert written("download")
    assert (tmp / "dashboard-download").read_text() == "operations.pdf"
    assert (tmp / "Downloads" / "operations.pdf").read_bytes().startswith(b"%PDF-")
    click("Schedule delivery", 1077, 116)
    save("dashboard-delivery")
    click("New schedule", 833, 414)
    save("dashboard-new-schedule")
    command("expect,delivery-cadence,weekly")
    command("expect,delivery-weekday,1")
    command("expect,delivery-hour,8")
    command("select,delivery-cadence,monthly")
    command("select,delivery-monthday,31")
    command("select,delivery-hour,17")
    command("input,delivery-zone,Europe/London")
    command("check,delivery-slack-slack-team")
    command("check,delivery-teams-teams-ops")
    command("input,delivery-emails,finance@example.com; cfo@example.com")
    command("check,delivery-enabled")
    save("dashboard-month-end")
    click("Create", 796, 664)
    payload = {
        "cadence":"monthly","sendDay":1,"sendDayOfMonth":31,"hour":17,
        "timezone":"Europe/London","slackChannelIds":["slack-team"],
        "teamsWebhookIds":["teams-ops"], "enabled":False,"attachPdf":True,
        "emailRecipients":["finance@example.com","cfo@example.com"],
    }
    assert written("create.json") == payload
    save("dashboard-scheduled")
    click("Edit", 822, 431)
    save("dashboard-edit-schedule")
    command("expect,delivery-monthday,31")
    command("expect,delivery-emails,finance@example.com, cfo@example.com")
    command("select,delivery-cadence,daily")
    command("check,delivery-enabled")
    click("Save", 799, 664)
    assert written("edit.json") == dict(payload, cadence="daily", enabled=True)
    save("dashboard-daily")
    click("Send now", 776, 431)
    assert written("send.json") == {}
    save("dashboard-sent")
    prompt = "Delete this delivery schedule?"
    outcomes = []
    for confirmed in (False, True):
        click("Delete", 857, 443)
        command("snapshot")
        assert prompt in command("labels")
        assert not (tmp / "dashboard-deleted").exists()
        if confirmed:
            save("dashboard-remove-schedule")
            click("Delete", 757, 433)
            assert written("deleted")
        else:
            click("Cancel", 684, 433)
            save("dashboard-schedule-retained")
            assert prompt not in command("labels")
        removed = not json.loads((tmp / "dashboard-notifications.json").read_text())
        assert removed == confirmed
        outcomes.append({"confirmed": confirmed, "removed": removed})
    (scene.out / "dashboard-remove-schedule.ship-popup.json").write_text(json.dumps({
        "kind": "confirm", "prompt": prompt, "outcomes": outcomes,
    }, indent=2))
    save("dashboard-unscheduled")
    click("Close", 865, 366)
    command("double,323,115")
    save("dashboard-rename")
    command("expect,dash-rename-input,Operations")
    command("input,dash-rename-input,Discarded changes")
    command("field-key,dash-rename-input,escape")
    command("settle")
    command("visible,dash-rename-input,no")
    assert not (tmp / "dashboard-rename.json").exists()

    command("double,323,115")
    scene.wait_ready("field:dash-rename-input", 6)
    command("expect,dash-rename-input,Operations")
    command("input,dash-rename-input,  Platform operations  ")
    command("submit,dash-rename-input")
    assert written("rename.json") == {"name":"Platform operations"}
    save("dashboard-renamed")
    _assert_tabs(tmp, "Platform operations")
    click("Delete", 1219, 115)
    assert written("destroyed")
    save("dashboard-after-delete")
    command("route,/home")
    _assert_tabs(tmp, "Home")


def _assert_tabs(tmp, *expected):
    from control_diff import center

    controls = json.loads((tmp / "controls.json").read_text())["controls"]
    tabs = [c for c in controls if c["role"] == "AXRadioButton" and 30 < center(c)[1] < 69]
    actual = tuple(c["label"] for c in sorted(tabs, key=lambda c: center(c)[0]))
    assert actual == expected, (actual, expected)


def _drag_tabs(command, save, tmp):
    """Verify order, cancellation, pinning and closing through the real tab controls."""
    def order(*expected):
        command("snapshot")
        _assert_tabs(tmp, *expected)

    command("drag,166,48,47,48")
    order("Home", "Operations")
    command("route,/home")
    save("dashboard-tabs-reordered")
    command("drag,37,48,144,48")
    order("Operations", "Home")
    command("click,165,48")
    for key in ("shift-tab", "space", "left", "escape"):
        command("key," + key)
    order("Operations", "Home")
    for key in ("space", "left", "enter"):
        command("key," + key)
    order("Home", "Operations")

    # The first drop activates an existing tab. Drop again after closing
    # Operations to exercise creating a pinned tab from the same dashboard.
    command("drag,96,221,430,50")
    command("route,/dashboard/ops")
    order("Home", "Operations")
    command("click,213,49")
    order("Home")
    command("drag,94,221,480,48")
    command("route,/dashboard/ops")
    order("Home", "Operations")
    save("dashboard-tabs-pinned")
    command("click,84,50")
    order("Operations")
