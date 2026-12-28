"""Exercise CI with an isolated organization and synthetic preflight responses."""
import time


def replay(command, snapshot, wait_ready, click_button):
    def act(*actions):
        for action in actions:
            command(action)
            command("settle")
            time.sleep(.14)

    def check(step, label):
        time.sleep(.28)
        command("hover,1,1")
        route, labels = snapshot("org-tool-ci-" + step)
        assert route == ("/ci?run=job-1" if step in ("detail", "zoom", "expand", "job") else "/ci"), route
        assert any(label in x for x in labels), (step, labels[-35:])

    check("values", "RELEASE_TOKEN")
    click_button("Edit", 1171, 532)
    command("settle")
    command("expect,ci-value-name,STAGE")
    check("variable", "STAGE")
    act("select,ci-value-repo,checkout")
    check("scope", "Nothing set in this scope yet.")
    act("select,ci-value-repo,", "scroll,-598,680")
    check("access", "Manage connections")
    act("click,1154,126")
    check("connections", "Run jobs on it")
    act("click,1064,231")
    check("enabled", "Choose at least one kind")
    act("click,995,323")
    check("checked", "Ready")
    act("click,1087,97")
    check("discard", "Keep editing")
    for label, x, y in (("Keep editing", 964, 720), ("Cancel", 1000, 720), ("Edit", 1158, 312)):
        click_button(label, x, y)
        command("settle")
    wait_ready("Grant::draft", 6)
    check("grant", "Outputs jobs may read")
    act("scroll,-120,1130", "click,389,728", "scroll,-2800,700")
    check("runs", "Awaiting approval")
    act("click,1204,182")
    check("manual", "Start run")
    click_button("Start run", 858, 640)
    check("invalid", "Required")
    click_button("Cancel", 773, 650)
    act("click,1196,547")
    check("clear", "This cannot be undone.")
    click_button("Cancel", 705, 472)
    act("click,315,674")
    wait_ready("Detail::view", 8)
    check("detail", "Unit tests")
    act("click,1126,310")
    check("zoom", "120%")
    act("click,1209,310")
    check("expand", "Close")
    act("click,1239,30", "click,408,380")
    check("job", "1 failed")
