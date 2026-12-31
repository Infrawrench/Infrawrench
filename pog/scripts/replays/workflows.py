"""Workflow authoring, execution, review, secrets and dashboard pins."""

import json
import sqlite3
import time

from comparison_inputs import PIN_EXAMPLE, ROOT


def confirm_secret_removal(scene, key, y, removed):
    expected = 'Delete workflow secret "stripe.apiKey"? It will be unassigned from workflows.'
    outcomes = []
    for confirmed in (False, True):
        scene.click_button("Delete workflow secret stripe.apiKey", 870, y)
        scene.wait_ready("workspace:dialog")
        scene.save(key)
        prompts = [label for label in scene.command("labels") if label.startswith('Delete workflow secret "')]
        assert prompts == [expected], prompts
        assert not removed()
        if scene.inspect_controls:
            tree = json.loads((scene.out / f"{key}.accessibility.json").read_text())
            buttons = {c["label"] for c in tree["controls"] if c["role"] == "AXButton"}
            assert buttons == {"Cancel", "Confirm deletion"}, buttons
        if confirmed:
            scene.click_button("Confirm deletion", 768, 434)
        else:
            scene.command("key,escape")
        scene.command("settle")
        time.sleep(0.6)
        scene.command("snapshot")
        assert expected not in scene.command("labels")
        outcomes.append({"confirmed": confirmed, "removed": removed()})
        assert outcomes[-1]["removed"] == confirmed
    (scene.out / f"{key}.pog-popup.json").write_text(json.dumps({
        "kind": "confirm", "prompt": prompts[0], "outcomes": outcomes,
    }, indent=2))


def pins(scene):
    scene.save(scene.name)
    scene.command("drag,354,188,86,193")
    time.sleep(0.8)
    scene.save("workflow-pins-dropped")
    with sqlite3.connect(scene.dbpath) as db:
        assert db.execute("SELECT dashboard_id,workflow_id FROM dashboard_workflow_pins").fetchall() == [("dashboard-home",PIN_EXAMPLE)]
    def open_pinned():
        scene.command("click,81,193")
        scene.command("snapshot")
        time.sleep(0.8)
    open_pinned()
    scene.save("workflow-pin")
    scene.command("click,440,206")
    scene.command("snapshot")
    time.sleep(1)
    scene.command("snapshot")
    scene.save("workflow-pin-run")
    with sqlite3.connect(scene.dbpath) as db:
        assert db.execute("SELECT status FROM workflow_runs").fetchall() == [("success",)]
        assert dict(db.execute("SELECT key,value FROM workflow_metrics")) == {"jobs":"4","healthy":"false"}
    scene.command("click,355,205")
    scene.command("snapshot")
    scene.save("workflow-pin-open")
    scene.command("expect,wf-edit-name,Release counter")
    labels = (scene.tmp/"rendered.json").read_text()
    assert "= 4" in labels and "= false" in labels, "Pinned workflow metrics are stale"
    scene.command("expect,wf-key-m0,jobs")
    scene.command("expect,wf-unit-m0,queued")
    scene.command("select,wf-kind-m0,string")
    scene.command("settle")
    scene.command("expect,wf-kind-m0,string")
    scene.command("select,wf-kind-m0,number")
    scene.command("settle")
    scene.command("expect,wf-kind-m0,number")
    open_pinned()
    scene.command("click,485,191")
    scene.command("snapshot")
    time.sleep(0.8)
    scene.command("snapshot")
    scene.save("workflow-pin-removed")
    with sqlite3.connect(scene.dbpath) as db:
        assert db.execute("SELECT count(*) FROM dashboard_workflow_pins").fetchone() == (0,)
        assert db.execute("SELECT count(*) FROM workflows WHERE deleted_at IS NULL").fetchone() == (1,)
        assert db.execute("SELECT status FROM workflow_runs").fetchall() == [("success",)]


def starter(scene):
    def run_starter():
        with sqlite3.connect(scene.dbpath) as runs:
            prior, = runs.execute("SELECT coalesce(max(rowid),0) FROM workflow_runs").fetchone()
            scene.command("click,1165,94")
            deadline = time.monotonic() + 12
            while time.monotonic() < deadline:
                row = runs.execute("SELECT status,error FROM workflow_runs WHERE rowid>?",(prior,)).fetchone()
                if row:
                    assert row[0] == "success", row
                    scene.command("settle")
                    return
                time.sleep(0.1)
            scene.save("workflow-starter-timeout")
            raise AssertionError("The starter did not finish")
    scene.command("click,456,92")
    scene.wait_ready("field:wf-secret-name", 10)
    run_starter()
    with sqlite3.connect(scene.dbpath) as db:
        assert db.execute(
            "SELECT status FROM workflow_runs"
        ).fetchall() == [("success",)]
    scene.save(scene.name)
    assert (scene.tmp / "test-vault").is_file()
    scene.command("expect,wf-secret-name,")
    scene.command("input,wf-secret-name,bad..key")
    scene.command("input,wf-secret-value,first-test-value")
    scene.command("click,938,286")
    scene.save("workflow-local-invalid")
    scene.command("expect,wf-secret-name,bad..key")
    with sqlite3.connect(scene.dbpath) as db:
        assert db.execute("SELECT count(*) FROM ship_workflow_secrets").fetchone() == (0,)
        scene.command("input,wf-secret-name,stripe.apiKey")
        scene.command("click,938,286")
        scene.save("workflow-local-added")
        scene.command("expect,wf-secret-value,")
        secret, = db.execute("SELECT id FROM ship_workflow_secrets WHERE name='stripe.apiKey'").fetchone()
        version = scene.tmp / ("version-" + secret)
        assert (scene.tmp / "test-vault-ready").exists()
        assert version.read_text() == "0"
        assert db.execute("SELECT * FROM ship_workflow_assignments").fetchall() == []
        scene.command("click,1110,94")
        time.sleep(0.6)
        wid, = db.execute("SELECT id FROM workflows").fetchone()
        assert db.execute("SELECT * FROM ship_workflow_assignments").fetchall() == [(wid, secret)]
        scene.command(f"input,wf-source-{wid},infra.log(infra.secrets.stripe.apiKey); await infra.output(infra.secrets.stripe.apiKey.length);")
        run_starter()
        scene.save("workflow-local-result")
        result = db.execute("SELECT status,logs,output FROM workflow_runs ORDER BY rowid DESC LIMIT 1").fetchone()
        assert result[0] == "success" and json.loads(result[2]) == len("first-test-value"), result
        assert "first-test-value" not in result[1] and "[REDACTED]" in result[1]
        scene.command("click,792,318")
        scene.command("input,wf-secret-replacement,replacement-test-value")
        scene.command("click,966,318")
        time.sleep(0.6)
        assert version.read_text() == "1"
        run_starter()
        saved = db.execute("SELECT status,output FROM workflow_runs ORDER BY rowid DESC LIMIT 1").fetchone()
        assert saved == ("success", str(len("replacement-test-value"))), saved
        confirm_secret_removal(scene, "workflow-local-confirm", 318, lambda: not version.exists())
        for table in ("ship_workflow_secrets", "ship_workflow_assignments"):
            assert db.execute(f"SELECT count(*) FROM {table}").fetchone() == (0,)


def replay(scene):
    if scene.name == "workflow-review":
        scene.command("click,456,92")
        scene.command("snapshot")
        time.sleep(0.4)
        with sqlite3.connect(scene.dbpath) as db:
            new_id, = db.execute("SELECT id FROM workflows").fetchone()
            account_path = scene.tmp / "Library/Application Support/Infrawrench/native-accounts.db"
            with sqlite3.connect(account_path) as accounts:
                accounts.executescript("""
                            CREATE TABLE IF NOT EXISTS local_accounts (
                              id TEXT PRIMARY KEY,plugin_id TEXT,display_name TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
                            INSERT INTO local_accounts(id,plugin_id,display_name) VALUES
                              ('ship-local-064d6562-51fb-4165-9809-39bb08d40733','aws','Parity AWS');
                        """)
            scene.command(f"input,wf-source-{new_id},// 🌍\ninfra.accounts.")
            scene.command(f"suggest,wf-source-{new_id}")
            scene.wait_ready("WorkflowsPanel::feedback", 10)
            scene.command("check-suggestions")
            assert not (scene.tmp/"vault-read").exists()
            assert not db.execute("SELECT source FROM workflows WHERE id=?", (new_id,)).fetchone()[0].startswith("// 🌍")
            for kind, program, error in [
                ("network",'await fetch("https://api.example.org/health", {headers:{Authorization:"Bearer synthetic"}});',"Network request declined"),
                ("provider", 'const a=infra.accounts.aws.getByName("Parity AWS"); await Object.values(a).find(g=>g && typeof g.list==="function").list();',"Provider request declined")
            ]:
                prior = db.execute("SELECT COALESCE(max(rowid),0) FROM workflow_runs").fetchone()[0]
                scene.command(f"input,wf-source-{new_id},{program}")
                time.sleep(0.35)
                scene.command("click,1165,94")
                scene.wait_ready("workspace:workflow-question", 10)
                scene.save("workflow-review-" + kind)
                scene.command("key,escape")
                deadline = time.monotonic() + 6
                run = None
                while time.monotonic() < deadline:
                    run = db.execute("SELECT status,error FROM workflow_runs WHERE workflow_id=? AND rowid>? ORDER BY rowid DESC LIMIT 1", (new_id, prior)).fetchone()
                    if run:
                        break
                    time.sleep(0.1)
                if not run:
                    scene.save("workflow-review-stuck")
                    raise AssertionError("Escape did not close "+kind)
                status, reason = run
                assert status == "failure" and error in json.loads(reason)["message"], (kind,status,reason)
                assert not (scene.tmp / "vault-read").exists()
        return
    if scene.name == "workflows":
        def schedule_preview():
            # The headless window only draws when commanded. Start the
            # debounce by drawing the edited draft, then wait for its result.
            result = scene.tmp / "preview.json"
            result.unlink(missing_ok=True)
            deadline = time.monotonic() + 8
            while time.monotonic() < deadline:
                scene.command("workflow-preview")
                if result.exists():
                    return json.loads(result.read_text())
            raise AssertionError("Workflow schedule preview did not resolve")

        scene.command("click,456,92")
        scene.command("snapshot")
        scene.wait_ready("field:wf-secret-name", 6)
        scene.command("expect,wf-secret-name,")
        scene.save("workflow-editor")
        scene.command("input,workflow-list-search,no-such-workflow")
        scene.save("workflow-search-empty")
        scene.command("input,workflow-list-search, Untitled ")
        scene.save("workflow-search-match")
        scene.command("input,workflow-list-search,")
        scene.choose("workflow-trigger-menu", "wf-trigger", "cron")
        preview = schedule_preview()
        assert preview.get("preview", "").startswith("Runs hourly. Next:"), preview
        assert preview["preview"].endswith("(UTC)"), preview
        scene.save("workflow-cron")
        scene.choose("workflow-presets", "wf-preset", "*/5 * * * *")
        scene.command("expect,workflow-cron,*/5 * * * *")
        scene.command("input,workflow-cron,0 9 * * 1-5")
        scene.command("input,workflow-zone,Unknown/Zone")
        preview = schedule_preview()
        assert preview.get("error") == 'Unknown timezone "Unknown/Zone"', preview
        scene.save("workflow-invalid-zone")
        scene.command("click,1110,94")
        scene.command("snapshot")
        with sqlite3.connect(scene.dbpath) as db:
            trigger = db.execute("SELECT trigger FROM workflows").fetchone()[0]
            assert json.loads(trigger)["kind"] == "manual", trigger
        scene.command("input,workflow-zone,Europe/London")
        preview = schedule_preview()
        assert "Europe/London" in preview.get("preview", ""), preview
        assert preview["preview"].count("09:00") == 3, preview
        scene.save("workflow-preview")
        # Verify that the new editor persisted the actual starter.
        with sqlite3.connect(scene.dbpath) as db:
            wid, source = db.execute("SELECT id,source FROM workflows").fetchone()
        template = (ROOT / "pog/packages/ui-core/src/workflows/repository.pog").read_text()
        literal = template.split("func workflowStarter() string {", 1)[1].strip().splitlines()[0]
        expected = json.loads(literal.removeprefix("return "))
        assert source == expected, "Persisted workflow differs from workflowStarter"
        scene.command(f"input,wf-source-{wid},{source}await infra.output({{ trigger: infra.event.kind }});")
        scene.command("click,1224,249")
        scene.save("workflow-metrics")
        scene.command("click,1110,94")
        time.sleep(0.6)
        scene.save("workflow-saved")
        with sqlite3.connect(scene.dbpath) as db:
            trigger, defs, scheduled = db.execute(
                "SELECT trigger,metric_defs,next_run_at FROM workflows"
            ).fetchone()
            assert json.loads(trigger) == {
                "kind": "cron",
                "expression": "0 9 * * 1-5",
                "timezone": "Europe/London",
            }, trigger
            assert scheduled
            assert json.loads(defs)[0]["key"] == "metric1", defs
            db.execute(
                "UPDATE workflows SET next_run_at='2020-01-01T00:00:00Z'"
            )
            db.commit()
            deadline = time.monotonic() + 7
            while time.monotonic() < deadline:
                cron = db.execute(
                    "SELECT status,output FROM workflow_runs WHERE trigger_source='cron'"
                ).fetchone()
                if cron and cron[0] == "success":
                    break
                time.sleep(0.1)
            assert cron and cron[0] == "success", cron
            assert json.loads(cron[1]) == {"trigger": "cron"}
        time.sleep(0.4)
        scene.save("workflow-scheduled")
        scene.command("select,wf-trigger,manual")
        scene.command("click,1110,94")
        time.sleep(0.6)
        scene.command("click,1165,94")
        time.sleep(1)
        scene.save("workflow-result")
        with sqlite3.connect(scene.dbpath) as db:
            assert db.execute(
                "SELECT next_run_at FROM workflows"
            ).fetchone() == (None,)
            run = db.execute(
                "SELECT status,logs,output FROM workflow_runs WHERE trigger_source='manual'"
            ).fetchone()
            assert run and run[0] == "success", run
            assert (
                json.loads(run[1])[0]["message"] == "hello from your workflow"
            )
            assert json.loads(run[2]) == {"trigger": "manual"}
            wid = db.execute("SELECT id FROM workflows").fetchone()[0]
            scene.command(f"input,wf-source-{wid},infra.missingMethod()")
            scene.command("hover,820,139")
            scene.command("click,820,139")
            scene.command("hover,1,1")
            time.sleep(0.8)
            scene.save("workflow-check")
            assert db.execute(
                "SELECT count(*) FROM workflow_runs"
            ).fetchone() == (2,)
            assert (
                "missingMethod"
                not in db.execute("SELECT source FROM workflows").fetchone()[0]
            )
            scene.command(f"input,wf-source-{wid},throw Error('fixture failure')")
            time.sleep(0.3)
            scene.command("click,1165,94")
            time.sleep(1)
            scene.save("workflow-error")
            failure = db.execute(
                "SELECT status,error FROM workflow_runs ORDER BY rowid DESC LIMIT 1"
            ).fetchone()
            assert (
                failure[0] == "failure"
                and "fixture failure" in json.loads(failure[1])["message"]
            ), failure
            scene.command("click,1242,772")
            scene.save("workflow-older-logs")
            scene.command("click,565,613")
            scene.save("workflow-history-collapsed")
            frames = [
                (scene.out / f"workflow-{stage}.scene.png").read_bytes()
                for stage in ("error", "older-logs", "history-collapsed")
            ]
            assert (
                len(set(frames)) == 3
            ), "History controls did not change the view"
            scene.command(
                f"input,wf-source-{wid},infra.log('working'); while (true) {{}}"
            )
            time.sleep(0.3)
            scene.command("click,1165,94")
            time.sleep(0.7)
            scene.save("workflow-running")
            scene.command("click,1165,94")
            time.sleep(0.6)
            scene.save("workflow-canceled")
            assert db.execute(
                "SELECT status FROM workflow_runs ORDER BY rowid DESC LIMIT 1"
            ).fetchone() == ("canceled",)
            scene.command("click,456,92")
            time.sleep(0.5)
            assert db.execute("SELECT count(*) FROM workflows").fetchone() == (
                2,
            )
            scene.save("workflow-new")
            new_id, = db.execute("SELECT id FROM workflows ORDER BY rowid DESC LIMIT 1").fetchone()
            scene.command(f"input,wf-source-{new_id},const a = 3;\nconst b = 4;\n\ninfra.log(a);\nawait infra.output(a+b);")
            scene.command("gutter:4")
            scene.save("workflow-breakpoint")
            scene.command("click,1165,94")
            time.sleep(0.7)
            scene.save("workflow-paused")
            scene.command("click,1115,94")
            scene.save("workflow-step")
            scene.command("click,1050,94")
            time.sleep(0.6)
            scene.save("workflow-resumed")
            assert db.execute(
                "SELECT status FROM workflow_runs ORDER BY rowid DESC LIMIT 1"
            ).fetchone() == ("success",)
            scene.command("gutter:4")
            scene.command(
                f"input,wf-source-{new_id},const n=await infra.prompt({{kind:'number',message:'How many replicas?'}}); await infra.output(n+1);"
            )
            time.sleep(0.3)
            scene.command("click,1165,94")
            time.sleep(0.8)
            scene.save("workflow-question")
            scene.command("input,workflow-answer,6")
            scene.command("submit,workflow-answer")
            time.sleep(0.8)
            scene.save("workflow-answered")
            assert db.execute(
                "SELECT status,output FROM workflow_runs ORDER BY rowid DESC LIMIT 1"
            ).fetchone() == ("success", "7")
            scene.click_button("Delete", 1234, 94)
            scene.save("workflow-confirm")
            assert 'Delete workflow "Untitled workflow"? This cannot be undone.' in scene.command("labels")
            scene.click_button("Cancel", 659, 428)
            scene.command("settle")
            assert db.execute(
                "SELECT count(*) FROM workflows WHERE deleted_at IS NULL"
            ).fetchone() == (2,)
            scene.click_button("Delete", 1234, 94)
            scene.wait_ready("workspace:dialog")
            scene.click_button("Confirm deletion", 768, 428)
            scene.command("settle")
            scene.save("workflow-deleted")
            assert db.execute("SELECT count(*) FROM workflows WHERE deleted_at IS NULL").fetchone() == (1,)
            assert db.execute("SELECT deleted_at IS NOT NULL FROM workflows WHERE id=?", (new_id,)).fetchone() == (1,)
            scene.command("route,/workflows")
    if scene.name == "workflow-cloud":
        scene.save("workflow-cloud-list")
        scene.command("click,325,254")
        scene.save("workflow-cloud")
        scene.command("expect,wf-edit-name,Cloud workflow")
        change = scene.tmp / "cloud-save.json"

        def save_assignments(expected):
            change.unlink(missing_ok=True)
            scene.command("click,1110,163")
            time.sleep(0.6)
            payload = change.read_text()
            assert "test-value" not in payload and "stripe.apiKey" not in payload
            assert json.loads(payload).get("secretIds") == expected

        scene.command("input,wf-secret-name,bad..key")
        scene.command("input,wf-secret-value,first-test-value")
        scene.command("click,938,355")
        scene.save("workflow-secret-invalid")
        assert not (scene.tmp / "secret-created").exists()
        scene.command("input,wf-secret-name,REFUSED")
        scene.command("click,938,355")
        scene.save("workflow-secret-refused")
        assert (scene.tmp / "secret-refused").exists() and not (scene.tmp / "secret-set").exists()
        scene.command("expect,wf-secret-value,")
        scene.command("input,wf-secret-value,first-test-value")
        scene.command("input,wf-secret-name,stripe.apiKey")
        scene.command("click,938,355")
        scene.save("workflow-secret-added")
        scene.command("expect,wf-secret-value,")
        assert (scene.tmp / "secret-set").exists()
        save_assignments(["existing", "added"])
        scene.command("click,517,386")
        save_assignments(["added"])
        scene.command("click,792,411")
        scene.save("workflow-secret-rotate")
        scene.command("input,wf-secret-replacement,second-test-value")
        scene.command("click,966,411")
        time.sleep(0.6)
        assert (scene.tmp / "secret-rotated").exists()
        confirm_secret_removal(scene, "workflow-secret-confirm", 411, (scene.tmp / "secret-deleted").exists)
        save_assignments([])
        scene.command("click,1246,89")
        scene.save("workflow-decision")
        # Run must return to its normal position despite the failed refetch.
        assert (scene.tmp / "inbox-refresh-failed").exists()
        assert (scene.tmp / "decision").read_text().endswith("/workflow-approvals/review-17/deny")
        scene.command("click,1165,94")
        time.sleep(0.5)
        scene.save("workflow-cloud-result")
        scene.command("click,1242,772")
        scene.save("workflow-cloud-logs")
        assert (scene.tmp / "cloud-run").read_text() == "debug"
        assert json.loads((scene.tmp / "cloud-save.json").read_text()) == {
            "source": "infra.log(42)"
        }
        scene.choose("workflow-cloud-menu", "wf-trigger", "git")
        scene.choose("workflow-repos", "wf-repository", "example/site")
        scene.command("expect,wf-branch,trunk")
        scene.save("workflow-repo-selected")
        scene.command("input,wf-branch,release")
        scene.command("input,wf-signing-secret,first-fixture-signature")
        scene.command("click,1110,94")
        time.sleep(0.7)
        scene.save("workflow-git")
        change = scene.tmp / "cloud-save.json"
        git = json.loads(change.read_text())
        assert git.get("trigger") == {
            "kind": "git",
            "provider": "github",
            "repo": "example/site",
            "installationId": 17,
            "branch": "release",
            "events": ["push"],
        }, git
        signing = scene.tmp / "signing-action"
        assert signing.read_text() == "set"
        signed = scene.tmp / "cloud-workflow.json"
        assert json.loads(signed.read_text())["hasWebhookSecret"] is True
        assert "fixture-signature" not in signed.read_text()
        signing.unlink()
        scene.click_button("Replace", 586, 211)
        scene.command("expect,wf-signing-secret,")
        scene.command("input,wf-signing-secret,second-fixture-signature")
        scene.command("click,1110,94")
        time.sleep(0.7)
        assert signing.read_text() == "rotate"
        signing.unlink()
        scene.click_button("Replace", 586, 211)
        scene.command("expect,wf-signing-secret,")
        scene.command("input,wf-signing-secret,discard-me")
        scene.click_button("Cancel", 805, 211)
        scene.command("click,1110,94")
        time.sleep(0.6)
        assert not signing.exists()
        assert json.loads(signed.read_text())["hasWebhookSecret"] is True
        assert "trigger" not in json.loads(change.read_text())
        scene.click_button("Remove", 653, 211)
        scene.save("workflow-signing-remove")
        assert not signing.exists()
        scene.command("click,1110,94")
        time.sleep(0.6)
        assert signing.read_text() == "clear"
        assert json.loads(signed.read_text())["hasWebhookSecret"] is False
        scene.command("expect,wf-signing-secret,")
        git = json.loads(change.read_text())
        scene.command("select,wf-trigger,budget")
        scene.save("workflow-budget")
        scene.choose("workflow-budgets", "wf-budget", "00000000-0000-4000-8000-000000000002")
        scene.command("input,wf-percent,0")
        scene.command("click,1110,94")
        time.sleep(0.4)
        assert json.loads(change.read_text()) == git
        scene.command("input,wf-percent,80")
        scene.choose("workflow-budget-measures", "wf-budget-measure", "forecast")
        scene.command("click,1110,94")
        time.sleep(0.7)
        scene.command("expect,wf-percent,80")
        scene.save("workflow-forecast")
        budget = json.loads(change.read_text())
        assert budget.get("trigger") == {
            "kind": "budget",
            "budgetId": "00000000-0000-4000-8000-000000000002",
            "percent": 80,
            "metric": "forecast",
        }, budget
        scene.command("input,wf-edit-name,Renamed")
        scene.command("click,1110,94")
        time.sleep(0.6)
        renamed = json.loads(change.read_text())
        assert (
            renamed.get("name") == "Renamed" and "trigger" not in renamed
        ), renamed
        assert not (
            scene.tmp / "Library/Application Support/Infrawrench/infrawrench.db"
        ).exists()
