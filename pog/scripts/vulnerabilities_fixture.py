"""Compare resource joins, filters and form states against the synthetic desktop feed."""
import time


def replay(command, snapshot, wait_ready):
    def check(step, expected, missing=""):
        time.sleep(.35)
        command("settle")
        route, labels = snapshot("org-tool-vulnerabilities-" + step)
        assert route == "/vulnerabilities", route
        assert any(expected in label for label in labels), (step, labels[-75:])
        assert not missing or all(missing not in label for label in labels), step

    def act(action):
        command(action)
        command("settle")

    def click(x, y):
        act(f"click,{x},{y}")

    check("list", "DEMO-003")
    click(967, 367)
    check("running", "Exact digest")
    click(967, 367)
    click(1206, 367)
    check("dismiss", "This image repository")
    act("check,vuln-all")
    act("input,vuln-reason,Example exception")
    check("global", "on every artifact")
    click(1205, 438)
    click(317, 558)
    check("dismissed", "Archive only.")
    click(317, 558)
    click(556, 213)
    check("high", "1 of 3", "DEMO-001")
    click(332, 288)
    check("empty", "No findings match")
    click(556, 213)
    check("live", "DEMO-001", "DEMO-002")
    click(282, 288)
    act("check,vuln-fix")
    check("fix", "2 of 3", "DEMO-002")
    act("check,vuln-kev")
    check("kev", "1 of 3", "DEMO-003")
    act("check,vuln-kev")
    act("check,vuln-fix")
    act("select,vuln-account,20000000-0000-4000-8000-000000000033")
    check("account", "DEMO-002", "DEMO-001")
    act("select,vuln-account,")
    act("select,vuln-service,svc-1")
    check("service", "DEMO-001", "DEMO-002")
    act("select,vuln-service,")
    act("input,vuln-search,test-data")
    check("search", "DEMO-003", "DEMO-002")
