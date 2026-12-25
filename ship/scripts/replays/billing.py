"""Billing actions use the synthetic transport, which never returns a URL."""

import json
import time


def replay(scene):
    def rendered():
        return (scene.tmp / "rendered.json").read_text()

    def attempt(label, x, y, path, stage):
        scene.click_button(label, x, y)
        request = scene.tmp / "billing-url"
        message = "Simulated portal stopped" if path == "portal" else "Simulated checkout stopped"
        deadline = time.monotonic() + 6
        while time.monotonic() < deadline:
            scene.command("settle")
            if request.exists() and request.read_text().endswith("/fixture/billing/" + path) and message in rendered():
                break
        else:
            raise AssertionError((label, path, rendered()[-500:]))
        body = json.loads((scene.tmp / "billing-body").read_text())
        assert body == ({"quantity": 3} if path == "capacity/checkout" else {}), (path, body)
        scene.save("billing-" + stage)

    if scene.name == "settings-billing":
        attempt("Upgrade to Pro - $50/seat/month", 582, 284, "checkout", "upgrade-error")
        return
    if scene.name == "billing-monthly":
        for text in ("Refunded", "Expired", "$50.25", "Current period ends:"):
            assert text in rendered(), (text, rendered()[-500:])
        attempt("Manage subscription", 542, 301, "portal", "manage-error")
        return

    def quantity(value, expected):
        scene.command("input,billing-slots," + value)
        scene.command("settle")
        scene.command(f"expect,billing-slots,{expected}")
        assert f"Buy for ${expected * 100} (2 years)" in rendered(), rendered()[-500:]

    scene.wait_ready("field:billing-slots", 8)
    scene.command("expect,billing-slots,1")
    # Repeated clamps should update the field even if its signal is unchanged.
    quantity("26", 25)
    quantity("27", 25)
    scene.save("billing-limit")
    quantity("0", 1)
    quantity("", 1)
    quantity("3.75", 3)
    quantity("3.9", 3)
    scene.save("billing-quantity")
    attempt("Buy for $300 (2 years)", 660, 489, "capacity/checkout", "capacity-error")
    scene.command("expect,billing-slots,3")
    attempt("Invoices & payment methods", 855, 317, "portal", "portal-error")
    attempt("Add monthly seats - $50/seat/month", 593, 317, "checkout", "monthly-offer-error")
