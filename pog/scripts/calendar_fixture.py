"""Exercise the fixed month's overflow, agenda and calendar subscriptions."""
import time


def replay(command, snapshot, wait_ready):
    def check(step, wanted, absent=None):
        time.sleep(.35)
        for _ in range(4):
            command("settle")
        route, labels = snapshot("org-tool-calendar-" + step)
        assert route == "/calendar", route
        assert any(wanted in item for item in labels), (step, labels[-16:])
        assert not absent or all(absent not in item for item in labels), step

    check("month", "TLS renewal")
    command("click,477,643")
    check("day", "Review term")
    command("click,358,203")
    check("agenda", "Allow emergency fixes")
    command("click,443,203")
    check("feeds", "Platform duty")
    command("input,calendar-name,Operations")
    command("click,504,406")
    command("settle")
    command("click,711,406")
    command("settle")
    command("click,300,574")
    check("revoked", "Old feed")
    command("click,295,203")
    command("settle")
    command("click,376,247")
    check("next", "January 2027", "Review term")
    command("click,328,247")
    check("today", "TLS renewal")
