"""Replay stream selection, filtering and saved workspace controls."""
import time


def replay(command, snapshot, wait_ready):
    def check(step, wanted, excluded=None):
        time.sleep(.45)
        for _ in range(4):
            command("settle")
        route, labels = snapshot("org-tool-logs-" + step)
        assert route == "/logs", route
        assert any(wanted in label for label in labels), (step, labels[-18:])
        assert not excluded or all(excluded not in label for label in labels), step

    check("empty", "Add resources above")
    command("select,logs-add,example::network")
    check("single", "Listening on port")
    command("select,logs-add,cluster:prod:job1")
    check("streams", "Indexer ready")
    command("click,1086,126")
    command("input,log-search,warning -retrying")
    check("search", "1 of 5 lines match")
    command("click,1164,126")
    check("split", "<no lines match")
    command("select,logs-query,ops")
    check("saved", "2 of 5 lines match")
    command("input,log-search,/[/")
    check("invalid", "Listening on port")
    command("click,965,87")
    command("settle")
    command("input,log-search,")
    command("settle")
    command("click,489,162")
    check("removed", "Listening on port", "Indexer ready")
