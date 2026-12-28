import time


def replay(command,snapshot,wait_ready):
    pair="/environment-diff?a=prod&b=stage"
    def act(action):
        command(action)
        command("settle")

    def check(step,text,url=pair,missing=""):
        time.sleep(.35)
        command("settle")
        route,labels=snapshot("org-tool-environment-diff-"+step)
        assert route==url,(route,url)
        assert any(text in label for label in labels),(step,labels[-66:])
        assert not missing or all(missing not in label for label in labels),step

    check("pick","Pick two accounts","/environment-diff")
    act("select,environment-a,prod")
    check("first","Pick two accounts","/environment-diff?a=prod")
    act("select,environment-b,stage")
    wait_ready("EnvDiffPanel::view",7)
    check("results","missing from Production",missing="createdAt")
    act("scroll,-2000,700")
    check("changes","No counterpart in Production")
    act("check,environment-identity")
    wait_ready("EnvDiffPanel::view",7)
    act("scroll,-2000,700")
    check("identity","prod-events")
    act("check,environment-identity")
    wait_ready("EnvDiffPanel::view",7)
    act("scroll,2000,700")
    check("hidden","differences hidden",missing="createdAt")
    act("select,environment-a,other")
    check("incompatible","Pick two accounts","/environment-diff?a=other")
    act("select,environment-a,prod")
    act("select,environment-b,stage")
    wait_ready("EnvDiffPanel::view",7)
    check("returned","missing from Production")
