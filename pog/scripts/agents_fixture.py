"""Exercise the Agents defaults and session controls without a live VM."""
import time


def replay(command, snapshot, wait_ready):
    def act(*actions):
        for action in actions:
            command(action)
            command("settle")
            time.sleep(.16)

    def check(step, label):
        time.sleep(.25)
        command("hover,1,1")
        route, labels = snapshot("org-tool-agents-" + step)
        assert route == "/agents", route
        assert any(label in x for x in labels), (step, labels[-32:])

    check("list", "Retry setup")
    act("click,995,112")
    check("defaults", "Save defaults")
    act("click,999,432", "click,1040,504")
    check("t3", "Add policy")
    act("scroll,-335,1057", "click,1035,373")
    check("service", "T3 Code access")
    act("click,1010,449")
    check("tailnet", "MagicDNS")
    act("scroll,-145,1040", "click,1178,454")
    wait_ready("Policy::validation", 6)
    check("policy", "Name shown to users")
    act("input,policy-organization,Ocean Farm", "click,944,63")
    check("json", "Save policy")
    act("click,838,736", "click,995,112", "scroll,1550,1050", "click,1138,502")
    check("nibblets", "Link to this organization")
    act("click,995,112")
    check("scopes", "Resources (read)")
    act("input,agent-link,false")
    check("unlinked", "Link to this organization")
    act("click,1150,278")
    check("reconciled", "Fetched agent/retry.")
