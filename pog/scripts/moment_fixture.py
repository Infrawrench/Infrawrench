"""Exercise a deep link, a resource burst and the query controls."""
import time


def replay(command, snapshot, wait_ready):
    start = "/moment?at=2026-12-15T10%3A00%3A00.000Z&window="
    def check(step, path, wanted):
        time.sleep(.35)
        for _ in range(3):
            command("settle")
        route, labels = snapshot("org-tool-moment-" + step)
        assert route == path, (step, route)
        assert any(wanted in s for s in labels), (step, labels[-18:])

    check("list", start + "60", "Expand")
    command("click,777,456")
    check("burst", start + "60", "Network policy changed")
    command("click,777,456")
    command("settle")
    command("click,620,185")
    check("narrow", start + "15", "Expand")
    command("click,526,185")
    check("now", "/moment?window=15", "Expand")
