"""Account setup and account-tree disclosure controls."""

import json
import sqlite3
import time

from .shared import account_tree


def add(scene):
    generate = "Generate least-privilege AWS IAM policy (JSON)"
    hide = "Hide least-privilege template"

    def labels():
        scene.command("settle")
        return scene.command("labels")

    scene.click_button("Manage accounts", 91, 726)
    scene.save(scene.name)
    scene.click_button("Add account", 945, 356)
    scene.command("snapshot")
    time.sleep(0.8)
    scene.save(scene.name + "-plugins")
    scene.command("input,add-account-plugin-search,no-matching-provider")
    scene.save(scene.name + "-no-matches")
    assert "Amazon Web Services" not in scene.command("labels")
    scene.command("input,add-account-plugin-search,Amazon Web")
    scene.save(scene.name + "-filtered")
    scene.click_button("Amazon Web Services", 640, 461)
    scene.save(scene.name + "-credentials")
    scene.command("scroll,-2800,426")
    scene.save(scene.name + "-policy")
    assert "Resource inventory" in scene.command("labels")
    scene.command("scroll,2800,426")
    scene.command("input,add-account-name,Example account")
    scene.command("input,add-account-field-accessKeyId,fixture-id")
    scene.command("input,add-account-field-secretAccessKey,fixture-only")
    scene.command("expect,add-account-field-accessKeyId,fixture-id")
    scene.command("expect,add-account-field-secretAccessKey,fixture-only")
    scene.command("input,add-account-field-region,Ohio")
    scene.save(scene.name + "-region")
    scene.command("click,492,493")
    scene.click_button("Infrastructure", 493, 612)
    scene.click_button("Observability", 493, 652)
    scene.command("scroll,-2700,426")
    scene.save(scene.name + "-scoped")
    scoped = scene.command("labels")
    assert "Cost reporting" in scoped and "Resource inventory" not in scoped
    assert "Metrics & dashboards" not in scoped
    scene.click_button(generate, 513, 685)
    scene.wait_ready("AccountChecks::template")
    scene.command("scroll,-2700,426")
    scene.save(scene.name + "-template")
    template = "\n".join(scene.command("labels"))
    assert "InfrawrenchCosts" in template and "InfrawrenchResources" not in template
    assert "ce:GetCostAndUsage" in template and "fixture-only" not in template
    scene.click_button(hide, 518, 326)
    collapsed = labels()
    assert generate in collapsed and "Copy" not in collapsed
    scene.command("scroll,-2700,426")
    scene.click_button(generate, 513, 685)
    scene.wait_ready("AccountChecks::template")
    scene.command("scroll,-2700,426")
    assert "InfrawrenchCosts" in "\n".join(labels())
    assert (scene.tmp / "test-vault").is_file()
    account_db = scene.tmp / "Library/Application Support/Infrawrench/native-accounts.db"
    scene.click_button("Add account", 733, 746)
    time.sleep(0.7)
    if scene.name == "org-account-new":
        assert (scene.tmp / "account-denied").exists() and not account_db.exists()
        scene.command("expect,add-account-field-secretAccessKey,fixture-only")
        scene.command("scroll,-2700,426")
        scene.save(scene.name + "-denied")
        denied = "\n".join(scene.command("labels"))
        assert "Check credentials and permissions." in denied
        assert "Account creation failed" not in denied and "fixture-only" not in denied
        scene.click_button("Add account", 733, 746)
        time.sleep(0.7)
        assert (scene.tmp / "account-created").exists() and not account_db.exists()
        assert not list(scene.tmp.glob("account-????????-????-*"))
    else:
        assert (scene.tmp / "test-vault-ready").exists()
        assert account_db.exists()
        with sqlite3.connect(account_db) as db:
            row = db.execute("SELECT id,display_name,plugin_id FROM local_accounts").fetchone()
            assert row and row[1:] == ("Example account","aws")
            assert (scene.tmp / ("account-" + row[0].removeprefix("ship-local-"))).exists()
        assert b"fixture-only" not in account_db.read_bytes()
    scene.click_button("Manage accounts", 91, 726)
    scene.save(scene.name + "-added")
    if scene.name == "account-new":
        cancel_local_removal(scene, account_db, row)


def cancel_local_removal(scene, account_db, saved):
    # Use the synthetic account's own row. Neither a disclosure nor the
    # account name should be activated, since those can start live inventory.
    def button(label, *, card=False):
        scene.command("controls")
        controls = json.loads((scene.tmp / "controls.json").read_text())["controls"]
        matches = [
            item for item in controls
            if item["role"] == "AXButton" and (
                item["label"].startswith(label) and item["rect"]["x"] > 240
                if card else item["label"] == label
            )
        ]
        assert len(matches) == 1, (label, [item["label"] for item in controls])
        return matches[0]

    scene.command("key,escape")
    grid = button("Infrastructure", card=True)
    box = grid["rect"]
    scene.click_button(grid["label"], box["x"] + box["width"]/2, box["y"] + box["height"]/2)
    scene.command("settle")
    scene.command("route,/home?product=infrastructure")
    row = button("Expand resources for Example account")["rect"]
    y = round(row["y"] + row["height"]/2)
    scene.command(f"hover,212,{y}")
    icon = button("Delete account")["rect"]
    x = round(icon["x"] + icon["width"]/2)
    assert 190 < x < 240 and abs(y - icon["y"] - icon["height"]/2) <= 2
    scene.click_button("Delete account", x, y)
    scene.wait_ready("field:confirm-delete-account-input", 5)
    scene.command("hover,1,1")
    scene.save("account-new-delete")
    assert button("Delete account")["disabled"]
    scene.command("input,confirm-delete-account-input,example account")
    assert button("Delete account")["disabled"]
    scene.command("input,confirm-delete-account-input,Example account")
    assert not button("Delete account")["disabled"]
    scene.command("key,escape")
    scene.command("settle")
    scene.command("route,/home?product=infrastructure")
    scene.command("ready,workspace:dialog")
    assert (scene.tmp / "ready").read_text() == "no"
    with sqlite3.connect(account_db) as db:
        assert db.execute("SELECT id,display_name,plugin_id FROM local_accounts").fetchone() == saved


def tree(scene):
    if scene.name == "account-tree":

        def tree_frame(key, x, y):
            scene.command(f"click,{x},{y}")
            if key == "account-detail":
                scene.wait_ready("field:account-resource-search", 10)
            scene.save(key)
            expected = {"account-detail": "/accounts/one", "account-resource": "/resource/one/r1"}
            scene.command("route," + expected.get(key, "/home?product=infrastructure"))
            labels = scene.command("labels")
            assert not {"Error loading resources", "Account not found", "Resource not found"}.intersection(labels), key
            if key in ("account-expanded", "accounts-expanded", "account-detail", "account-resource"):
                assert any("Example project" in label for label in labels), key
            if key in ("accounts-expanded", "account-empty"):
                assert "No resources" in labels, key

        account_tree(scene.out, tree_frame, scene.command, "scene")
