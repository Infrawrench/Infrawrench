"""Edit the same synthetic drafts as tracker-settings-replay.cjs in GPUI."""


def replay(scene):
    name = scene.name
    if name in ("settings-jira", "settings-linear"):
        provider = name.removeprefix("settings-")
        edits = [(provider + "-token", "fixture-only")]
        if provider == "jira":
            edits = [
                ("jira-site", "https://fixture.invalid"),
                ("jira-email", "reviewer@example.invalid"),
                *edits,
            ]
        for field, value in edits:
            scene.wait_ready("field:" + field, 6)
            scene.command("input," + field + "," + value)
            scene.command("settle")
        scene.command("check," + provider + "-acknowledge")
        scene.save(name + "-edited")
        for field, value in edits:
            scene.command("expect," + field + "," + value)
    elif name == "settings-github-issues":
        scene.command("check,github-enabled")
        scene.command("settle")
        scene.choose("github-resolution-options", "github-resolution", "none")
        scene.save(name + "-edited")
        scene.command("matches,github-resolution,Do nothing")
    elif name == "settings-pr-checks":
        scene.click_button("Refresh", 1201, 572)
        scene.save(name + "-refreshed")
        assert "No checks have been posted yet." in (
            scene.tmp / "rendered.json"
        ).read_text()
