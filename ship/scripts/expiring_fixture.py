"""Exercise all expiry groupings and both sort directions without a new request."""
import time


def replay(command, snapshot, wait_ready):
    for name, x, expected, first in [
        ("list", None, "TLS certificates", "Website"),
        ("latest", 1209, "Latest first", "Office"),
        ("account", 403, "4 deadlines", "Office"),
        ("severity", 470, "Within lead time", "Website"),
        ("soonest", 1209, "Soonest first", "Website"),
        ("kind", 347, "TLS certificates", "Website"),
    ]:
        if x:
            command(f"click,{x},221")
            time.sleep(.4)
            command("settle")
        route, labels = snapshot("org-tool-expiring-" + name)
        assert route == "/expiring", route
        assert expected in labels, (name, labels[-60:])
        displayed = [label for label in labels if label in ("Office","Website","Gateway")]
        assert displayed[0] == first, (name, displayed)
        assert "due today" in labels and "auto-delete" in labels
