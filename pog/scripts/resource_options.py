def replay(name, command, snapshot):
    def check(step, action, expected, missing=""):
        if action:
            command(action)
        command("settle")
        command("settle")
        _, labels = snapshot(name+"-"+step)
        assert any(expected in text for text in labels), (step, labels[-25:])
        assert not missing or not any(missing in text for text in labels), (step, labels[-25:])

    if name.endswith("-job"):
        check("job", "", "Heartbeat")
        check("watch", "click,478,224", "No heartbeat watches")
        check("watch-editor", "click,343,344", "Create heartbeat")
        return
    check("overview", "", "Boot disk", "SUPPRESSED")
    check("records", "click,798,224", "192.0.2.1")
    check("record", "click,317,348", "Save changes")
    command("click,520,529")
    command("settle")
    check("schedule", "click,424,224", "No transition scheduled")
    check("timing", "click,359,385", "Edit sleep schedule")
