"""Profile, team, app, provider and security controls."""

from datetime import datetime, timezone
import json
import re
import time

from PIL import Image, ImageChops

from comparison_inputs import products as product_ids
from . import app_shortcuts


def replay(scene):
    if scene.name == "local-agents":
        # The marker arms an isolated in-memory provider and the local SSH
        # transport stub. Never accept a review outside that synthetic scene.
        assert (scene.tmp / "local-agent-test").is_file()
        scene.command("input,agent-name,Local review")
        scene.command("input,agent-repo,https://example.invalid/demo.git")
        scene.save("local-agents-start")
        scene.click_button("Create", 1210, 183)
        scene.wait_ready("AgentsPanel::review", 10)
        scene.save("local-agents-trust")
        labels = scene.command("labels")
        assert "Unknown SSH host key" in labels and "vm.example.invalid:22" in labels, labels[-16:]
        scene.click_button("Trust and continue", 635, 496)
        scene.command("settle")
        scene.wait_ready("AgentsPanel::review", 8)
        scene.save("local-agents-transfer")
        assert "Copy Codex preferences?" in scene.command("labels")
        scene.click_button("Skip", 850, 500)
        scene.command("settle")
        scene.wait_ready("field:agent-name", 8)
        for _ in range(30):
            scene.command("ready,AgentsPanel::nativeJob")
            if (scene.tmp / "ready").read_text() == "no":
                break
            time.sleep(0.15)
        scene.save("local-agents-ready")
        labels = scene.command("labels")
        assert (scene.tmp / "provisioned").is_file() and "Local review" in labels and "Ready" in labels, labels[-25:]
        scene.command("expect,agent-name,")
        scene.command("expect,agent-repo,")
        deleted = scene.tmp / "deleted"

        def deletions():
            return len(deleted.read_text().splitlines()) if deleted.is_file() else 0

        def open_delete():
            scene.click_button("Delete", 1222, 295)
            scene.wait_ready("workspace:dialog", 5)
            scene.command("snapshot")
            labels = scene.command("labels")
            title = next(text for text in labels if text.startswith("Delete agent "))
            detail = next(text for text in labels if text.startswith("This destroys its VM"))
            return title + " " + detail

        prompt = open_delete()
        scene.save("local-agents-delete")
        scene.click_button("Cancel", 741, 457)
        scene.command("settle")
        scene.save("local-agents-cancelled")
        assert "Local review" in scene.command("labels") and deletions() == 0
        outcomes = [{"confirmed": False, "deleteRequests": deletions()}]
        assert open_delete() == prompt
        scene.click_button("Delete", 809, 457)
        for _ in range(35):
            scene.command("snapshot")
            if deleted.is_file() and "No agent VMs yet." in scene.command("labels"):
                break
            time.sleep(0.1)
        scene.save("local-agents-empty")
        assert deletions() == 1 and "No agent VMs yet." in scene.command("labels")
        outcomes.append({"confirmed": True, "deleteRequests": deletions()})
        (scene.out / "local-agents-delete.ship-popup.json").write_text(json.dumps({
            "kind": "confirm", "prompt": prompt, "outcomes": outcomes,
        }, indent=2))
    if scene.name == "settings-api-keys":
        scene.command("click,1195,108")
        scene.wait_ready("field:access-key-name", 5)
        scene.save(scene.name+"-create")
        scene.command("input,api-key-scopes,costs:write")
        scene.save(scene.name+"-filter")
        scene.command("click,640,557")
        scene.wait_ready("KeyEditor::failure", 5)
        scene.save(scene.name+"-validation")
    if scene.name == "settings-ssh-keys":
        for step, position, close in [("import","1088,118","870,240"),("generate","1200,118","838,310"),("lend","1071,229","687,539")]:
            scene.command("click,"+position)
            scene.wait_ready("field:access-key-name", 5)
            scene.save(scene.name+"-"+step)
            scene.command("click," + close)
            scene.command("settle")
            scene.command("ready,workspace:dialog")
            assert (scene.tmp / "ready").read_text() == "no", "Settings dialog stayed open after " + step
    if scene.name == "settings-apps":

        def region(key, box):
            with Image.open(scene.out / f"{key}.scene.png") as img:
                return img.convert("L").resize((1280, 820)).crop(box)

        def changed(before, after, box):
            return sum(
                ImageChops.difference(
                    region(before, box), region(after, box)
                ).histogram()[16:]
            )

        products = [
            p
            for p in product_ids()
            if p != "infrastructure"
        ]
        assert len(products) == 6
        sidebar = (10, 285, 195, 460)
        settings = (250, 120, 420, 780)
        def capture_apps(key):
            scene.save(key)
            scene.command("scroll,-1600,345")
            scene.save(key + "-end")
            assert changed(key, key + "-end", settings) > 50, key
            scene.command("scroll,1600,345")
            scene.command("settle")

        capture_apps("settings-enabled")
        previous = "settings-enabled"
        for i, product in enumerate(products):
            scene.command(f"click,1220,{197+i*63}")
            key = f"off-{i}"
            capture_apps(key)
            assert sorted(
                json.loads((scene.tmp / "policy.json").read_text())["disabled"]
            ) == sorted(products[: i + 1]), product
            assert changed(previous, key, sidebar) > 50, product
            assert (
                changed(previous, key, (1200, 188 + i * 63, 1245, 208 + i * 63))
                > 10
            ), product
            if product != "observability":
                assert changed(previous + "-end", key + "-end", settings) > 50, product
            previous = key
        scene.click_button("Home", 70, 135)
        scene.command("settle")
        scene.save("home-disabled")
        scene.command("route,/home")
        scene.click_button("Go back", 92, 16)
        scene.wait_ready("workspace:settings")
        scene.command("route,/settings?section=apps")
        for i in reversed(range(len(products))):
            scene.command(f"click,1220,{197+i*63}")
            time.sleep(0.4)
        capture_apps("apps-restored")
        assert json.loads((scene.tmp / "policy.json").read_text())["disabled"] == []
        assert changed("settings-enabled", "apps-restored", sidebar) < 30
        assert changed("settings-enabled", "apps-restored", settings) < 30
        assert changed("settings-enabled-end", "apps-restored-end", settings) < 30
        app_shortcuts.replay(scene)
    if scene.name == "settings-general":
        offline = scene.tmp / "offline"
        offline.touch()
        try:
            scene.click_button("Apps", 302, 191)
            scene.wait_ready("workspace:settings")
            scene.command("route,/settings?section=apps")
            scene.save("profile-apps")
            scene.click_button("General", 302, 155)
            scene.wait_ready("workspace:settings")
            scene.save("profile-error")
            labels = scene.command("labels")
            assert "Unavailable" in labels and "Retry" in labels and "Save changes" not in labels
        finally:
            offline.unlink(missing_ok=True)
        scene.click_button("Retry", 560, 102)
        scene.wait_ready("field:profile-first-name", 6)
        scene.save("profile-retry")
        scene.command("expect,profile-first-name,Ada")
        scene.command("expect,profile-last-name,Example")
        scene.command("click,532,410")
        assert not (scene.tmp / "profile.json").exists()
        scene.command("input,profile-last-name,Example-Smith")
        scene.command("click,532,410")
        time.sleep(0.7)
        assert json.loads((scene.tmp / "profile.json").read_text()) == {
            "firstName": "Ada",
            "lastName": "Example-Smith",
        }
        scene.command("expect,profile-last-name,Example-Smith")
        scene.save("profile-saved")
        scene.command("input,profile-last-name,Example")
        scene.command("click,532,410")
        time.sleep(0.7)
        scene.command("expect,profile-last-name,Example")
        scene.command("scroll,-2500")
        scene.save("profile-security")
        scene.click_button("Delete account", 532, 760)
        scene.wait_ready("field:confirm-delete-input")
        scene.save("profile-delete")
        scene.command("input,confirm-delete-input,wrong@example.test")
        scene.command("settle")
        scene.command("submit,confirm-delete-input")
        scene.command("settle")
        assert not (scene.tmp / "unexpected-deletion").exists()
        scene.command("expect,confirm-delete-input,wrong@example.test")
        scene.command("key,escape")
        scene.command("settle")
        scene.click_button("Add authenticator app", 1120, 164)
        scene.wait_ready("field:totp-code")
        scene.save("profile-enroll")
        scene.command("input,totp-code,0a1b2c3d4e5f6")
        scene.command("expect,totp-code,012345")
        scene.command("key,escape")
        for _ in range(50):
            scene.command("settle")
            if (scene.tmp / "cancelled-setup").exists():
                break
        assert (scene.tmp / "cancelled-setup").exists(), "Provisional factor was left behind"
        scene.command("scroll,2500")
        scene.command("settle")
        scene.click_button("Change email", 683, 347)
        scene.wait_ready("field:change-email-address", 6)
        scene.save("profile-email")
        scene.command("input,change-email-address,test@example.test")
        scene.click_button("Send confirmation code", 625, 505)
        scene.wait_ready("field:change-email-code", 6)
        scene.save("profile-confirmation")
        scene.command("expect,change-email-code,")
        scene.click_button("Use a different address", 640, 517)
        scene.wait_ready("field:change-email-address", 6)
        scene.command("expect,change-email-address,test@example.test")
        scene.command("key,escape")
        assert json.loads((scene.tmp / "email.json").read_text()) == {
            "newEmail": "test@example.test"
        }
        # A rejected code keeps the dialog open. A successful confirmation
        # refreshes the address without unloading unsaved name edits.
        scene.wait_ready("field:profile-first-name", 6)
        scene.command("input,profile-first-name,Unsaved draft")
        scene.click_button("Change email", 683, 347)
        scene.wait_ready("field:change-email-address", 6)
        scene.command("input,change-email-address,test@example.test")
        scene.command("submit,change-email-address")
        scene.wait_ready("field:change-email-code", 6)
        scene.command("input,change-email-code,000000")
        scene.command("submit,change-email-code")
        for _ in range(10):
            scene.command("snapshot")
            if "Code rejected" in scene.command("labels"):
                break
        assert "Code rejected" in scene.command("labels")
        confirmed = scene.tmp / "email-confirmed.json"
        assert not confirmed.exists()
        scene.command("input,change-email-code,01 2 345")
        scene.command("expect,change-email-code,012345")
        scene.command("submit,change-email-code")
        scene.wait_ready("field:profile-first-name", 6)
        scene.command("expect,profile-first-name,Unsaved draft")
        scene.command("snapshot")
        labels = scene.command("labels")
        assert "test@example.test" in labels and "Verified" in labels
        assert "Code rejected" not in labels and "Confirm new email" not in labels
        assert json.loads(confirmed.read_text()) == {"email": "test@example.test"}
        assert json.loads((scene.tmp / "profile.json").read_text())["firstName"] == "Ada"
    if scene.name == "settings-ai-attribution":
        scene.click_button("Add source", 1180, 231)
        def editor_closed():
            for _ in range(24):
                scene.command("snapshot")
                if "Cancel" not in scene.command("labels"):
                    return
                time.sleep(0.15)
            raise AssertionError("AI attribution editor remained open after successful write")

        scene.save("ai-source")
        scene.command("matches,ai-source-kind,Choose a source…")
        scene.choose("ai-options", "ai-source-kind", "litellm::litellm")
        scene.command("matches,ai-source-kind,LiteLLM")
        scene.save("ai-proxy")
        scene.click_button("Cancel", 1200, 226)
        scene.click_button("Add dimension", 1180, 386)
        scene.save("ai-dimension")
        scene.command("input,dimension-label,Cost Center")
        scene.save("ai-slug")
        scene.command("expect,dimension-key,cost-center")
        scene.command("input,dimension-key,TEAM")
        time.sleep(0.3)
        scene.command("expect,dimension-key,team")
        scene.command("input,dimension-metadata,custom")
        scene.command("submit,dimension-metadata")
        scene.command("expect,dimension-metadata,")
        scene.click_button("Team", 591, 458)
        scene.command("expect,dimension-label,Team")
        time.sleep(0.3)
        scene.command("expect,dimension-key,team")
        scene.save("ai-team")
        scene.click_button("Save", 521, 676)
        time.sleep(0.5)
        dimension = json.loads((scene.tmp / "dimension.json").read_text())
        assert dimension == {
            "label": "Team",
            "key": "team",
            "metadataKeys": ["team", "team_id", "user_api_key_team_alias"],
        }, dimension
        editor_closed()
        scene.click_button("Add source", 1180, 231)
        scene.command("matches,ai-source-kind,Choose a source…")
        scene.command("select,ai-source-kind,litellm::litellm")
        scene.command("expect,source-key,")
        scene.command("input,source-url,https://proxy.example.test")
        scene.command("input,source-key,fixture-only")
        scene.command("input,source-lookback,31")
        scene.command("click,535,640")
        time.sleep(0.4)
        assert not (scene.tmp / "source.json").exists()
        scene.command("input,source-lookback,14")
        scene.command("check,source-daily")
        scene.save("ai-proxy-ready")
        scene.click_button("Add source", 535, 640)
        time.sleep(0.5)
        source = json.loads((scene.tmp / "source.json").read_text())
        assert source == {
            "kind": "litellm", "name": "LiteLLM", "sourceKindId": "litellm",
            "location": {}, "accountId": None, "enabled": False,
            "lookbackDays": 14, "baseUrl": "https://proxy.example.test",
            "apiKey": "fixture-only",
        }, source
        editor_closed()
    if scene.name == "roles-readonly":
        labels = scene.command("labels")
        assert "Reviewer" in labels and any("Default dashboard:" in x for x in labels), labels[-25:]
        assert not {"New role", "Edit", "Delete"}.intersection(labels)
        if scene.inspect_controls:
            controls = json.loads((scene.out / "roles-readonly.accessibility.json").read_text())
            assert not any(field["label"].startswith("Default dashboard for ") for field in controls["fields"])
    if scene.name == "settings-roles":
        scene.click_button("Delete", 1224, 603)
        scene.save("role-delete")
        prompts = [text for text in scene.command("labels") if text.startswith("Delete the role")]
        assert prompts == ['Delete the role "Reviewer"? This cannot be undone.'], prompts
        scene.command("key,escape")
        scene.save("role-cancelled")
        assert prompts[0] not in scene.command("labels")
        deletes = int((scene.tmp / "deleted-role").exists())
        assert deletes == 0
        (scene.out / "role-delete.ship-popup.json").write_text(json.dumps({
            "kind": "confirm", "prompt": prompts[0],
            "outcomes": [{"confirmed": False, "deleteRequests": deletes}],
        }, indent=2))
        scene.click_button("Edit",1184,603)
        scene.save("role-edit")
        scene.command("expect,role-name,Reviewer")
        scene.command("check,role-permission-accounts:read")
        scene.command("click,966,655")
        time.sleep(0.5)
        update = json.loads((scene.tmp / "edited-role.json").read_text())
        assert update["name"] == "Reviewer" and update["permissions"] == [
            "resources:read"
        ], update
        scene.command("click,1209,108")
        scene.save("role-new")
        scene.command("input,role-name,logs")
        scene.command("check,role-permission-accounts:read")
        scene.command("click,966,655")
        time.sleep(0.5)
        created = json.loads((scene.tmp / "created-role.json").read_text())
        assert created == {
            "name": "logs",
            "description": None,
            "permissions": ["accounts:read"],
        }, created
    if scene.name in ("settings-team", "settings-roles"):
        from .team import replay as replay_team
        replay_team(scene)
    if scene.name in ("settings-cost-centres", "settings-virtual-tags", "settings-cost-exports", "settings-billing-rules", "settings-custom-cost-sources"):
        from cost_settings_fixture import replay as replay_cost_settings
        replay_cost_settings(scene)

    if scene.name in ("settings-bastions", "settings-session-recordings", "settings-audit-log", "settings-ssh-host-keys"):
        from .access_settings import replay as replay_access_settings
        replay_access_settings(scene)

    if scene.name in ("settings-access-requests", "settings-on-call", "settings-credential-hygiene"):
        from organization_settings_fixture import replay as replay_organization_settings
        replay_organization_settings(scene)

    if scene.name in ("settings-jira", "settings-linear", "settings-github-issues", "settings-pr-checks"):
        from .tracker_settings import replay as replay_tracker_settings
        replay_tracker_settings(scene)

    if scene.name in ("settings-billing", "billing-prepaid", "billing-monthly"):
        from . import billing
        return billing.replay(scene)
    if scene.name == "settings-freezes":
        scene.click_button("Declare freeze", 1195, 110)
        scene.save("freeze-new")
        scene.click_button("Declare freeze", 1170, 372)
        scene.save("freeze-required")
        assert not (scene.tmp / "freeze.json").exists()
        scene.command("input,freeze-title,Release")
        scene.command("input,freeze-reason,Maintenance")
        scene.command("input,freeze-start,2030-01-03T09:30")
        scene.save("freeze-filled")
        scene.click_button("Declare freeze", 1170, 394)
        time.sleep(0.6)
        scene.save("freeze-scheduled")
        stamp = datetime(2030, 1, 3, 9, 30).astimezone(timezone.utc)
        assert json.loads((scene.tmp / "freeze.json").read_text()) == {
            "name": "Release",
            "reason": "Maintenance",
            "startsAt": stamp.strftime("%Y-%m-%dT%H:%M:%S.000Z"),
        }
        scene.click_button("End now", 1205, 248)
        time.sleep(0.6)
        scene.save("freeze-ended")
        assert (scene.tmp / "ended").exists()
        scene.click_button("Delete", 1205, 248)
        time.sleep(0.6)
        scene.save("freeze-deleted")
        assert not (scene.tmp / "freeze.json").exists()
    if scene.name == "agents-linked":
        scene.click_button("Edit scopes",1102,294)
        scene.save("agents-edit")
        scene.command("input,agent-provider-aws,true")
        scene.save("agents-limited")
        scene.click_button("Save",519,466)
        time.sleep(0.6)
        assert json.loads((scene.tmp / "agent-edit.json").read_text()) == {
            "providers": ["aws"],
            "scopes": ["resources:read"],
        }
