def replay(command, snapshot):
    def check(name, action, text="", count=1):
        if action:
            command(action)
            command("settle")
            command("settle")
        route, labels = snapshot("org-tool-graph-" + name)
        if text:
            assert sum(text in label for label in labels) == count, (name, labels[-25:])
        if name == "open":
            assert route == "/resource/example/network?plugin=aws&type=vpc", route
        else:
            assert route == "/graph", route

    check("ready", None, "2 identical resources")
    check("selected", "click,342,319", "2 dependent resources highlighted")
    check("escape", "key,escape", "Reference or provider link")
    check("explicit", "check,graph-inferred", "worker (Instance)", 0)
    check("restored", "check,graph-inferred", "2 identical resources")
    check("ungrouped", "check,graph-group", "worker (Instance)", 2)
    check("grouped", "check,graph-group", "2 identical resources")
    check("stack", "click,620,319", "Show all 2")
    check("expanded", "click,1019,182", "Nothing depends on this resource")
    check("cleared", "click,1232,182", "Regroup")
    check("regrouped", "click,1107,182", "2 identical resources")
    check("picked", "click,342,319", "Open resource")
    check("open", "click,342,319")
