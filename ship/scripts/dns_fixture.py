"""Check zone counts and classification filters in the native scene."""


def replay(command, snapshot, wait_ready):
    for name, x, expected, excluded in [
        ("list", None, "Not checked", ""),
        ("dangling", 961, "Check the project name.", "API server"),
        ("owned", 1046, "API server", "Check the project name."),
        ("external", 1128, "mail.example.net", "API server"),
        ("not-analysed", 1208, "page-verification", "mail.example.net"),
        ("all", 909, "API server", ""),
    ]:
        if x:
            command(f"click,{x},332")
            command("settle")
        route, labels = snapshot("org-tool-dns-" + name)
        assert route == "/dns", route
        assert any(expected in label for label in labels), (name, labels[-36:])
        assert not excluded or all(excluded not in label for label in labels), name
