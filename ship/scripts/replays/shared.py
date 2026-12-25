"""Checks used by hidden GPUI scenes and macOS event replays."""

import json
import time

from PIL import Image, ImageChops

from comparison_inputs import NOTIFICATIONS


def notifications(out, click, save, suffix, tmp, click_button=None):
    def wait_loaded(expected=None):
        if suffix != "scene":
            return
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            click("snapshot")
            labels = click("labels")
            loading = any("Loading Notifications" in item for item in labels)
            if not loading and (expected is None or any(expected in item for item in labels)):
                return
            time.sleep(0.1)
        raise AssertionError(f"Notifications view did not finish loading (expected={expected!r})")

    seen = set()
    for key, (x, y) in NOTIFICATIONS.items():
        wait_loaded()
        click(f"click,{x},{y}")
        wait_loaded("Resource drift alerts" if key == "alerts" else None)
        name = "notifications-" + key
        save(name)
        with Image.open(out / f"{name}.{suffix}.png") as im:
            panel = (
                im.resize((1280, 820))
                .crop((705, 300, 1240, 730))
                .convert("L")
                .resize((48, 48))
                .tobytes()
            )
            assert panel not in seen, f"{name} did not open a distinct panel"
            seen.add(panel)
        if key == "email" and suffix == "scene":
            click("input,email-domain,invalid domain")
            click("submit,email-domain")
            click("expect,email-domain,invalid domain")
            click("input,email-domain,@Partner.Example")
            click("submit,email-domain")
            click("expect,email-domain,")
            save("email-domain-added")
            if click_button:
                click_button("Save", 740, 728)
            else:
                click("click,740,728")
            time.sleep(0.6)
            assert json.loads((tmp / "email-settings.json").read_text()) == {
                "externalPolicy": "member-domains",
                "allowedDomains": ["partner.example"],
            }
        if key == "mobile":
            payload = tmp / "push.json"
            payload.unlink(missing_ok=True)
            click("check,notify-push-syncIncidents" if suffix == "scene" else "click,725,443")
            for _ in range(40):
                if payload.exists():
                    break
                time.sleep(0.05)
            assert (
                payload.exists()
            ), "Sync failures checkbox did not update push preferences"
            assert json.loads(payload.read_text())["mutedTriggers"] == ["syncIncidents"]
            time.sleep(0.3)


def account_tree(out, click_and_capture, drive, suffix):
    # Locate the arrow from the fixture itself. Sidebar sections above this
    # tree can change height, but only the disclosure icons occupy this column.
    with Image.open(out / f"account-tree.{suffix}.png") as image:
        strip = image.convert("L").resize((1280,820))
        rows = [y for y in range(270,342) if strip.crop((19,y,29,y+1)).getextrema()[1]>105]
        assert rows and rows[-1]-rows[0]>=35, "Expected two visible disclosure arrows"
        center = (rows[0]+rows[-1]-32)//2
    click_and_capture("account-expanded",24,center)
    click_and_capture("accounts-expanded",24,center+60)
    click_and_capture("account-empty",24,center)
    click_and_capture("accounts-closed",24,center+32)
    click_and_capture("account-detail",52,center)
    drive(f"click,24,{center}")
    click_and_capture("account-resource",94,center+28)
    check_account_tree(out,suffix,center)


def check_account_tree(out, suffix="ship", center=291):
    def changed(first, second, box):
        def region(key):
            with Image.open(out / f"{key}.{suffix}.png") as image:
                return image.convert("L").resize((1280, 820)).crop(box)

        delta = ImageChops.difference(region(first), region(second))
        return sum(delta.histogram()[12:])

    # Compare frames with the same hover state so a row highlight cannot
    # masquerade as a change of direction.
    panel = (260, 80, 1120, 450)
    for key in (
        "account-expanded",
        "accounts-expanded",
        "account-empty",
        "accounts-closed",
    ):
        assert (
            changed("account-tree", key, panel) < 30
        ), f"Arrow navigated away in {key}"
    assert changed("account-tree", "accounts-expanded", (18, center-6, 30, center+6)) > 5
    assert changed("account-tree", "account-expanded", (35, center+17, 197, center+90)) > 150
    assert changed("account-tree", "account-empty", (35, center+42, 197, center+73)) > 100
    assert changed("account-tree", "accounts-closed", (10, center-16, 197, center+90)) < 30
    assert changed("account-tree", "account-detail", panel) > 500
    assert changed("account-detail", "account-resource", panel) > 500


def check_budget(tmp, low_type="actual", filters=None):
    payload = json.loads((tmp / "new-budget.json").read_text())
    assert payload["amountCents"] == 1234 and payload["name"] == "logs", payload
    assert payload["thresholds"] == [
        {"type": low_type, "percent": 80},
        {"type": "actual", "percent": 100},
    ], payload
    assert (
        payload["currency"] == "USD"
        and payload["filters"] == (filters or [])
        and "period" not in payload
    ), payload
