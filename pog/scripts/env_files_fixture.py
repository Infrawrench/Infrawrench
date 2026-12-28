"""Drive the synthetic repository and reference editor without saving a file."""
import time


def replay(command,snapshot,wait_ready):
    def act(*actions):
        for action in actions:
            command(action)
            command("settle")
            time.sleep(.18)
    def check(step,expected,missing=""):
        time.sleep(.32)
        command("settle")
        route,labels=snapshot("org-tool-env-files-"+step)
        assert route=="/env-files",route
        assert any(expected in label for label in labels),(step,labels[-42:])
        assert not missing or all(missing not in label for label in labels),step

    check("blank","No variables yet.")
    act("click,1062,109")
    check("import","Cancel")
    act("click,764,555","select,env-files-repo,42:example/checkout","click,1079,205")
    check("opened","example/checkout · main")
    time.sleep(.6)
    check("described","Connection URL")
    act("click,468,361")
    check("scope","Overrides shared")
    act("click,681,361")
    check("rename","Rename environment")
    act("click,754,463","click,1024,109")
    check("download","Download .env")
    act("click,742,462","click,385,361","click,545,663")
    check("resources","Postgres · Database")
    act("click,479,426")
    check("outputs","Sensitive")
    act("click,480,440")
    check("changed","unsaved changes")
    act("click,1130,109")
    check("commit","Open pull request")
    act("click,690,512","click,462,307")
    check("file","Download .infraenv")
    act("click,435,307","click,574,361","input,env-files-environment-name,production")
    check("duplicate","already an environment")
    act("input,env-files-environment-name,preview","click,848,463")
    check("new","preview","Cancel")
