"""Mirror the local team and role drafts from team-replay.cjs."""


def replay(scene):
    if scene.name == "settings-team":
        scene.wait_ready("field:team-invite-email", 6)
        scene.click_button("Apps", 300, 190)
        scene.command("settle")
        scene.command("route,/settings?section=apps")
        scene.save("team-to-apps")
        scene.click_button("Go back", 92, 16)
        scene.wait_ready("field:team-invite-email", 6)
        scene.command("route,/settings?section=team")
        scene.save("settings-back")
        scene.command("matches,team-invite-role,Member")
        scene.command("matches,team-role-other,Reviewer")
        scene.command("input,team-invite-email,lee@example.test")
        scene.command("settle")
        scene.command("select,team-invite-role,role-reviewer")
        scene.save("settings-team-draft")
        scene.command("expect,team-invite-email,lee@example.test")
        scene.command("matches,team-invite-role,Reviewer")

        scene.click_button("Apps", 300, 190)
        scene.wait_ready("workspace:settings")
        scene.command("route,/settings?section=apps")
        offline = scene.tmp / "team-invitations-offline"
        offline.touch()
        try:
            scene.click_button("Team", 300, 226)
            scene.wait_ready("field:team-invite-email", 6)
            scene.command("input,team-invite-email,lee@example.test")
            scene.command("select,team-invite-role,role-reviewer")
            scene.command("snapshot")
            assert "Could not load invitations" in scene.command("labels")
        finally:
            offline.unlink(missing_ok=True)
        scene.click_button("Retry", 648, 282)
        for _ in range(12):
            scene.command("snapshot")
            if "Retry" not in scene.command("labels"):
                break
        labels = scene.command("labels")
        assert "Could not load invitations" not in labels and "Sam Example" in labels, labels[-20:]
        scene.command("expect,team-invite-email,lee@example.test")
        scene.command("matches,team-invite-role,Reviewer")
    elif scene.name == "settings-roles":
        scene.click_button("New role", 1209, 108)
        scene.wait_ready("field:role-name", 6)
        scene.command("input,role-name,Log reviewers")
        scene.command("settle")
        scene.command("check,role-permission-accounts:read")
        scene.command("settle")
        scene.command("input,role-extra-permission, logs:* ")
        scene.command("settle")
        scene.click_button("Add", 974, 596)
        scene.save("settings-roles-draft")
        scene.command("expect,role-extra-permission,")
        assert "logs:*" in (scene.tmp / "rendered.json").read_text()
        scene.command("key,escape")
        scene.command("settle")

        # A missing role catalog blocks edits, while missing dashboards
        # remove just the optional defaults column.
        scene.click_button("Apps", 300, 190)
        scene.wait_ready("workspace:settings")
        scene.command("route,/settings?section=apps")
        offline = scene.tmp / "role-catalog-offline"
        offline.touch()
        try:
            scene.click_button("Roles", 300, 260)
            scene.wait_ready("workspace:settings")
            scene.command("route,/settings?section=roles")
            scene.command("snapshot")
            labels = scene.command("labels")
            assert "Role permissions unavailable" in labels and "Retry" in labels, labels[-20:]
            assert not {"New role", "Edit", "Delete"}.intersection(labels)
        finally:
            offline.unlink(missing_ok=True)
        hidden = scene.tmp / "role-dashboards-hidden"
        hidden.touch()
        try:
            scene.click_button("Retry", 665, 155)
            scene.wait_ready("workspace:settings")
            denied = scene.tmp / "role-dashboard-denied"
            for _ in range(12):
                scene.command("snapshot")
                if denied.exists() and "Reviewer" in scene.command("labels"):
                    break
            assert denied.exists(), "The dashboard permission check never ran"
            labels = scene.command("labels")
            assert "Reviewer" in labels and "New role" in labels and "Edit" in labels, labels[-20:]
            assert "Retry" not in labels and "Default dashboard" not in labels
        finally:
            hidden.unlink(missing_ok=True)
