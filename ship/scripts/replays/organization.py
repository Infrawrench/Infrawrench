"""Cost policy, allocation, git, config, approvals and notification settings."""

import json
import shutil
import time

from PIL import Image, ImageChops

from comparison_inputs import HERE
from .shared import notifications


def replay(scene):
    if scene.name == "settings-cost-visibility":
        scene.click_button("Add a scope", 512, 274)
        scene.save("scope-new")
        scene.click_button("Save scope", 520, 710)
        assert not (scene.tmp / "scope.json").exists()
        scene.choose("scope-roles", "scope-principal", "role-admin")
        scene.save("scope-role")
        scene.choose("scope-kinds", "scope-kind", "member")
        scene.command("matches,scope-principal,Choose…")
        scene.choose("scope-members", "scope-principal", "other")
        scene.save("scope-member")
        scene.command("select,scope-kind,api_key")
        scene.command("settle")
        scene.command("matches,scope-principal,Choose…")
        scene.choose("scope-keys", "scope-principal", "test-key")
        scene.save("scope-key")
        scene.command("select,scope-kind,role")
        scene.command("settle")
        scene.command("matches,scope-principal,Choose…")
        scene.command("select,scope-principal,role-admin")
        scene.choose("scope-filters", "scope-filter", "filter-a")
        scene.save("scope-filter")
        assert not (scene.tmp / "scope.json").exists()
        scene.click_button("Save scope", 530, 688)
        time.sleep(0.6)
        scene.save("scope-saved")
        assert json.loads((scene.tmp / "scope.json").read_text()) == {
            "principalKind": "role",
            "principalId": "role-admin",
            "accountIds": [],
            "costCentreIds": [],
            "savedFilterId": "filter-a",
        }
        scene.click_button("Edit", 1139, 219)
        scene.save("scope-edit")
        scene.command("visible,scope-principal,no")
        scene.command("matches,scope-filter,Production")
        with Image.open(scene.out / "scope-saved.scene.png") as closed, Image.open(
            scene.out / "scope-edit.scene.png"
        ) as opened:
            delta = ImageChops.difference(closed, opened).resize((1280, 820))
            assert (
                delta.crop((460, 390, 1220, 730))
                .convert("L")
                .point(lambda x: 255 if x > 12 else 0)
                .histogram()[255]
                > 3000
            ), "Saving should close the scope editor"
        scene.click_button("Cancel", 611, 700)
        shutil.copy(HERE / "allocation.json", scene.tmp / "allocation.json")
        scene.click_button("Remove", 1181, 219)
        time.sleep(0.6)
        assert (
            (scene.tmp / "removed-scope")
            .read_text()
            .endswith("/cost-visibility/role/role-admin")
        )
        assert not (scene.tmp / "scope.json").exists()
        scene.save("scope-removed")
        scene.click_button("Add a scope", 512, 274)
        scene.wait_ready("field:scope-principal", 6)
        scene.command("select,scope-principal,role-admin")
        scene.command("check,scope-centre-platform")
        scene.command("check,scope-account-example")
        scene.save("scope-targets")
        scene.click_button("Save scope", 530, 742)
        scene.save("scope-retry")
        combined = {"principalKind":"role", "principalId":"role-admin",
                    "costCentreIds":["platform"], "accountIds":["example"], "savedFilterId":None}
        assert json.loads((scene.tmp / "scope-rejected.json").read_text()) == combined
        assert not (scene.tmp / "scope.json").exists()
        scene.command("scroll,-1500")
        scene.save("scope-retry-bottom")
        scene.click_button("Save scope", 530, 682)
        scene.save("scope-combined")
        assert json.loads((scene.tmp / "scope.json").read_text()) == combined
    if scene.name == "settings-git":
        claim = scene.tmp / "git-claim.json"
        scene.command("expect,git-namespace,")
        for slug in [
            "invalid name",
            "-invalid",
            "settings",
            "my-org.git",
            "a..b",
            "short",
        ]:
            scene.command("input,git-namespace," + slug)
            scene.command("submit,git-namespace")
        scene.save("git-short")
        assert not claim.exists()
        scene.command("input,git-namespace,example-team")
        scene.command("submit,git-namespace")
        time.sleep(0.6)
        assert json.loads(claim.read_text()) == {"slug": "example-team"}
        scene.save("git-claimed")
        scene.command("input,git-namespace,renamed-team")
        scene.save("git-rename")
        scene.command("submit,git-namespace")
        time.sleep(0.6)
        assert json.loads(claim.read_text()) == {"slug": "renamed-team"}
        scene.save("git-renamed")
        scene.command("expect,git-default-visibility,private")
        scene.choose("git-options", "git-default-visibility", "public")
        time.sleep(0.6)
        assert json.loads((scene.tmp / "git-visibility.json").read_text()) == {
            "defaultVisibility": "public"
        }
        scene.save("git-public")
        scene.click_button("Upgrade", 1190, 482)
        time.sleep(0.6)
        scene.save("git-upgrade")
    if scene.name == "settings-config":
        assert not (scene.tmp / "export-url").exists()
        scene.command("expect,config-import-input,")
        scene.command("input,config-section-budgets,false")
        scene.click_button("Download infrawrench.json", 565, 362)
        time.sleep(0.5)
        selected = (
            (scene.tmp / "export-url").read_text().split("?sections=")[1].split(",")
        )
        assert "budgets" not in selected and len(selected) == 10, selected
        assert json.loads((scene.tmp / "Downloads/infrawrench.json").read_text()) == {
            "version": 1,
            "budgets": [],
        }
        scene.command("input,config-import-input,[]")
        scene.click_button("Preview changes", 990, 687)
        time.sleep(0.3)
        assert not (scene.tmp / "plan.json").exists()
        scene.save("config-error")
        scene.command(
            'input,config-import-input,{"version":1,"budgets":[{"name":"Monthly"}]}'
        )
        scene.save("config-input")
        scene.click_button("Preview changes", 990, 687)
        time.sleep(0.5)
        scene.save("config-preview")
        assert json.loads((scene.tmp / "plan.json").read_text()) == {
            "document": {"version": 1, "budgets": [{"name": "Monthly"}]},
            "mode": "merge",
        }

        # A different draft cannot use the old plan, even after reverting.
        scene.command('input,config-import-input,{"version":1}')
        scene.command("scroll,-1500")
        scene.command("click,535,763")
        assert not (scene.tmp / "apply.json").exists()
        scene.command(
            'input,config-import-input,{"version":1,"budgets":[{"name":"Monthly"}]}'
        )
        scene.command("scroll,-1500")
        scene.command("click,535,763")
        assert not (scene.tmp / "apply.json").exists()
        scene.click_button("Preview changes", 990, 687)
        time.sleep(0.5)
        scene.command("input,config-prune,true")
        scene.command("scroll,-1500")
        scene.command("click,535,763")
        assert not (scene.tmp / "apply.json").exists()
        scene.click_button("Preview changes", 990, 687)
        time.sleep(0.5)
        replacement = json.loads((scene.tmp / "plan.json").read_text())
        assert replacement["mode"] == "replace"
        scene.command("scroll,-1500")
        scene.click_button("Apply 1 change", 535, 763)
        time.sleep(0.5)
        assert json.loads((scene.tmp / "apply.json").read_text()) == replacement
        scene.command("scroll,1500")
        scene.save("config-applied")
    if scene.name == "settings-tag-keys":
        scene.command("input,hide-pattern,*")
        scene.command("submit,hide-pattern")
        scene.command("expect,hide-pattern,*")
        scene.command("input,hide-pattern,env")
        scene.command("submit,hide-pattern")
        scene.command("expect,hide-pattern,")
        scene.command("input,tag-search,ENV")
        scene.save("tag-keys-hidden")
        scene.click_button("Save tag keys", 1190, 408)
        time.sleep(0.5)
        assert json.loads((scene.tmp / "key-settings.json").read_text()) == {
            "preferred": ["owner"],
            "hidden": ["aws:*", "env"],
        }
    if scene.name == "allocation-readonly":
        scene.command("click,1180,732")
        assert not (scene.tmp / "swap.json").exists()
    if scene.name == "allocation":
        scene.click_button("Move rule down", 1181, 650)
        scene.command("snapshot")
        scene.save("allocation-swapped")
        assert json.loads((scene.tmp / "swap.json").read_text()) == {"aId":"first","bId":"second"}
        scene.command("select,allocation-tag,owner")
        scene.command("settle")
        scene.command("scroll,-1500")
        scene.wait_ready("field:allocation-value", 6)
        scene.save("allocation-keys")
        scene.command("input,allocation-value,discarded")
        scene.command("select,allocation-tag,")
        scene.command("settle")
        scene.command("select,allocation-virtual-key,team")
        scene.command("settle")
        scene.command("scroll,-1500")
        scene.wait_ready("field:allocation-virtual-value", 6)
        scene.save("allocation-selected")
        scene.command("select,allocation-virtual-value,ops")
        scene.command("settle")
        scene.command("matches,allocation-virtual-value,Operations")
        scene.save("allocation-match")
        scene.click_button("Add rule", 920, 764)
        scene.command("snapshot")
        scene.command("scroll,-1500")
        scene.save("allocation-added")
        assert json.loads((scene.tmp / "add.json").read_text()) == {
            "costCentreId": "eng", "priority": 6,
            "match": {"virtualTagKey":"team", "virtualTagValue":"ops"},
        }
        scene.click_button("Remove", 1200, 676)
        scene.command("snapshot")
        scene.save("allocation-removed")
        assert json.loads((scene.tmp / "removed.json").read_text())["id"] == "created"
    if scene.name == "settings-tag-policy":
        scene.command("drag,1272,190,1210,790")
        scene.save("tag-dragged")
        scene.command("drag,1272,720,1210,100")
        scene.save("tag-restored")
        # AppKit fades the thumb independently of the content. Compare all
        # content pixels after the drag and verify the field values below.
        def content(key):
            with Image.open(scene.out / (key + ".scene.png")) as frame:
                return frame.crop((0, 0, frame.width - round(frame.width * 12 / 1280), frame.height)).convert("RGB")
        original = content("settings-tag-policy")
        assert ImageChops.difference(original, content("tag-dragged")).getbbox(), "Scrollbar did not move"
        assert not ImageChops.difference(original, content("tag-restored")).getbbox(), "Scrollbar did not return to top"
        scene.command("expect,tag-key-saved-0,owner")
        scene.command("expect,tag-values-saved-0,ops, platform")
        scene.command("click,518,324")
        scene.save("tag-add")
        scene.command("input,tag-key-new-0,rejected")
        scene.command("input,tag-values-new-0,prod, staging")
        scene.command("click,1020,370")
        scene.command("click,1184,370")
        time.sleep(0.5)
        assert not (scene.tmp / "tags.json").exists()
        scene.command("expect,tag-key-new-0,rejected")
        scene.command("expect,tag-values-new-0,prod, staging")
        scene.save("tag-error")
        scene.command("input,tag-key-new-0,env")
        scene.command("click,1184,425")
        time.sleep(0.5)
        policy = json.loads((scene.tmp / "tags.json").read_text())
        assert policy == {
            "requiredTags": [
                {"key": "owner", "allowedValues": ["ops", "platform"]},
                {"key": "env", "allowedValues": ["prod", "staging"]},
            ],
            "enforceOnCreate": True,
        }, policy
        scene.command("expect,tag-key-saved-1,env")
        scene.command("expect,tag-values-saved-1,prod, staging")
        scene.save("tag-saved")
        scene.command("click,1200,320")
        scene.command("click,1175,326")
        time.sleep(0.5)
        policy["requiredTags"].pop()
        assert json.loads((scene.tmp / "tags.json").read_text()) == policy
        scene.command("expect,tag-key-saved-0,owner")
        scene.save("tag-resaved")
    if scene.name == "settings-approvals":
        scene.click_button("Deny", 1217, 211)
        time.sleep(0.5)
        decision = (scene.tmp / "decision").read_text()
        assert decision.endswith(
            "/api/org/fixture/workflow-approvals/review-17/deny"
        ), decision
        scene.save("approvals-empty")
    if scene.name == "settings-hosting":
        scene.wait_ready("field:hosting-neonSuspendTimeoutSeconds", 6)
        scene.command("scroll,-1500")
        scene.save("hosting-usage")
        scene.command("scroll,1500")
        scene.command("input,hosting-neonSuspendTimeoutSeconds,120")
        scene.command("check,hosting-awsSnapStartEnabled")
        scene.command("scroll,-1500")
        scene.save("hosting-bottom")
        scene.click_button("Reset to defaults", 693, 405)
        scene.command("scroll,1500")
        saved = scene.tmp / "hosting.json"
        assert not saved.exists()
        scene.command("expect,hosting-neonSuspendTimeoutSeconds,300")
        scene.save("hosting-reset")
        scene.command("select,hosting-neonMinCu,4")
        scene.command("submit,hosting-neonSuspendTimeoutSeconds")
        scene.command("snapshot")
        assert "Neon minimum compute cannot exceed maximum compute" in scene.command("labels")
        scene.save("hosting-invalid")
        assert not saved.exists()
        scene.command("select,hosting-neonMaxCu,8")
        scene.command("input,hosting-neonSuspendTimeoutSeconds,0120")
        scene.command("input,hosting-neonMonthlyBudgetCents,12.34")
        scene.command("check,hosting-awsSnapStartEnabled")
        scene.command("scroll,-1500")
        scene.click_button("Save hosting limits", 550, 405)
        for _ in range(12):
            scene.command("snapshot")
            if saved.exists() and "Hosting limits saved." in scene.command("labels"):
                break
        limits = json.loads(saved.read_text())
        assert limits["neonMinCu"] == 4 and limits["neonMaxCu"] == 8
        assert limits["neonSuspendTimeoutSeconds"] == 120
        assert limits["neonMonthlyBudgetCents"] == 1234
        assert limits["awsSnapStartEnabled"] is False
        assert limits["monthlyHostingBudgetCents"] is None
        scene.command("scroll,1500")
        scene.command("snapshot")
        assert "Hosting limits saved." in scene.command("labels")
        scene.command("expect,hosting-neonSuspendTimeoutSeconds,120")
        scene.save("hosting-saved")
    if scene.name == "settings-currency":
        scene.command("check,currency-auto")
        time.sleep(0.5)
        assert json.loads((scene.tmp / "currency.json").read_text()) == {
            "displayCurrency": "USD",
            "autoRates": True,
        }
        def fx():
            return json.loads((scene.tmp / "fx.json").read_text())

        def bottom(key):
            scene.command("snapshot")
            scene.command("scroll,-2200")
            scene.save(key)

        scene.command("check,currency-month_end")
        scene.save("currency-automatic")
        assert fx()["autoRates"] and fx()["rateBasis"] == "month_end"
        bottom("currency-rates")
        scene.command("input,rate-from,eur")
        scene.command("expect,rate-from,EUR")
        scene.command("input,rate-value,1.085")
        scene.command("input,rate-start,2026-01-01")
        scene.command("input,rate-until,2025-12-31")
        bottom("currency-range")
        scene.command("click,1110,628")
        scene.command("snapshot")
        assert not fx()["rates"]
        scene.command("input,rate-until,2026-01-31")
        scene.command("click,1110,628")
        bottom("currency-added")
        assert fx()["rates"] == [{
            "id":"rate-1","fromCurrency":"EUR","toCurrency":"USD",
            "effectiveFrom":"2026-01-01","effectiveTo":"2026-01-31","rate":"1.085"
        }]
        scene.click_button("Edit",1171,557)
        scene.command("expect,rate-from,EUR")
        scene.command("input,rate-from,gbp")
        scene.command("input,rate-value,99")
        bottom("currency-edit")
        scene.click_button("Save rate",1115,636)
        bottom("currency-error")
        assert (scene.tmp / "rejected.json").exists()
        assert [r["id"] for r in fx()["rates"]] == ["rate-1"]
        scene.command("expect,rate-from,GBP")
        scene.command("input,rate-value,1.27")
        scene.click_button("Save rate",1115,636)
        bottom("currency-moved")
        assert [r["fromCurrency"] for r in fx()["rates"]] == ["GBP"]
        kept = fx()["rates"]
        scene.click_button("Remove",1216,557)
        bottom("currency-confirm")
        labels = scene.command("labels")
        prompts = [text for text in labels if text.startswith("Delete the ")]
        assert len(prompts) == 1 and "Delete rate" in labels and "Cancel" in labels, prompts
        prompt = prompts[0]
        assert "GBP → USD" in prompt and "2026-01-01" in prompt, prompt
        scene.click_button("Cancel",1145,560)
        scene.command("snapshot")
        assert "Delete rate" not in scene.command("labels")
        assert fx()["rates"] == kept
        outcomes = [{"confirmed": False, "rates": len(fx()["rates"])}]
        scene.command("scroll,-2200")
        scene.click_button("Remove",1216,557)
        scene.command("snapshot")
        scene.command("scroll,-2200")
        scene.command("settle")
        assert prompt in scene.command("labels")
        scene.click_button("Delete rate",1208,560)
        bottom("currency-removed")
        assert not fx()["rates"]
        outcomes.append({"confirmed": True, "rates": len(fx()["rates"])})
        (scene.out / "currency-confirm.ship-popup.json").write_text(json.dumps({
            "kind": "confirm", "prompt": prompt, "outcomes": outcomes,
        }, indent=2))
        scene.click_button("Upload CSV…",513,719)
        bottom("currency-preview")
        assert (scene.tmp / "dry-run.json").exists() and not fx()["rates"]
        scene.command("click,690,770")
        scene.command("snapshot")
        assert not (scene.tmp / "applied.json").exists()
        scene.command("check,currency-skip-invalid")
        scene.command("click,690,770")
        bottom("currency-imported")
        assert fx()["rates"][0]["id"] == "imported"
    if scene.name == "settings-paging":
        notifications(scene.out, scene.command, scene.save, "scene", scene.tmp, scene.click_button)
        scene.command("scroll,-1800")
        scene.save("notifications-digest")
        scene.command("matches,digest-zone,UTC")
        scene.command("expect,/quotas/settingsthreshold,80")
        scene.command("input,/quotas/settingsthreshold,75")
        scene.command("submit,/quotas/settingsthreshold")
        time.sleep(0.6)
        assert json.loads((scene.tmp / "quota.json").read_text()) == {
            "threshold": 0.75
        }
        scene.command("scroll,-1800")
        scene.command("select,digest-zone,Europe/London")
        time.sleep(0.6)
        assert json.loads((scene.tmp / "digest.json").read_text()) == {
            "timezone": "Europe/London"
        }
        scene.command("scroll,-1800")
        scene.command("input,digest-recipient,alerts@example.test")
        scene.command("submit,digest-recipient")
        time.sleep(0.6)
        assert json.loads((scene.tmp / "add-recipient.json").read_text()) == {
            "email": "alerts@example.test"
        }
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            scene.command("snapshot")
            labels = scene.command("labels")
            if not any("Loading Notifications" in item for item in labels) and any("Resource drift alerts" in item for item in labels):
                break
            time.sleep(0.1)
        scene.command("scroll,1900")
        scene.click_button("change timeline", 673, 312)
        scene.command("settle")
        scene.command("route,/changes")
        scene.wait_ready("ChangesPanel::view", 8)
        scene.wait_ready("ChangesPanel::impacts", 8)
        scene.save("notifications-changes")
