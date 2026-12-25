import json
from pathlib import Path

steps = ("ready", "search", "tag", "plugin", "type", "all", "snippet", "preview", "cancel",
         "results", "outlier", "raw", "return")


def replay(command, snapshot, wait_ready):
    fixtures = json.loads(Path(__file__).with_name("tools.json").read_text())
    key = fixtures["/ssh-keys"][0]["id"]
    snippet = fixtures["/ssh-fanout/snippets"]["snippets"][0]

    def check(step, action, expected):
        if action:
            command(action)
        command("settle")
        command("settle")
        route, labels = snapshot("org-tool-ssh-fanout-" + step)
        assert route == "/ssh-fanout", route
        assert any(expected in label for label in labels), (step, labels[-22:])

    toggle = "click,824,144"
    check("ready", None, "0 of 5 selected")
    check("search", "input,search-hosts,REPORTING.example", "reporting.example")
    command("click,310,190")
    command("input,search-hosts,")
    check("tag", "select,fanout-tag,production", "1 of 5 selected")
    command(toggle)
    command("select,fanout-tag,")
    check("plugin", "select,fanout-plugin,ssh", "2 of 5 selected")
    command("select,fanout-plugin,")
    check("type", "select,fanout-type,instance", "Archive")
    command("select,fanout-type,")
    check("all", toggle, "4 of 5 selected")
    check("snippet", "select,fanout-insert," + snippet["id"], "4 of 5 selected")
    command("expect,fanout-command," + snippet["command"])
    command("select,fanout-key," + key)
    command("input,fanout-user,deploy")
    check("preview", "click,321,536", "Run on 4 hosts?")
    check("cancel", "click,434,640", "Run command…")
    command("click,321,536")
    command("settle")
    command("click,322,640")
    wait_ready("SshFanoutPanel::results", 5)
    check("results", None, "4 hosts · 3 succeeded")
    check("outlier", None, "Host key not trusted.")
    check("raw", "click,1217,148", "Hide output")
    command("click,1217,148")
    check("return", "click,306,97", "4 of 5 selected")
