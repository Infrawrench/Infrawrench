"""Start a fresh native process with its own disposable fixture data."""

import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess as sp

from chat_fixture import ChatServer
from comparison_inputs import HERE, ROOT, products, seed_pins, unique_fields
from replays import replay, window
from replays.scene import Scene


def capture(args, tool_routes, binary, tmp, name, route, section=None, *, record=None):
    dbpath = tmp / "Library/Application Support/Infrawrench/infrawrench.db"
    env = {**os.environ, "HOME": str(tmp), "PATH": "/usr/bin:/bin:/usr/sbin"}
    inspect_controls = args.accessibility or (args.scene and name in ("org-tool-issues", "org-dashboard", "account-new", "org-budget-actions"))
    if inspect_controls:
        env["PARITY_ACCESSIBILITY"] = "1"
    if section is not None:
        env.update(PARITY_FIXTURE="fixture")
        if section:
            route = "/settings?section=" + section
    else:
        env.pop("PARITY_FIXTURE", None)
    if name in ("org-tool-calendar", "org-tool-compliance", "org-tool-jit-access", "settings-access-requests"):
        from wallboard_fixture import START
        env["PARITY_CLOCK"] = str(START)
    if name in tool_routes or name in ("settings-jit-access", "settings-paging"):
        env["PARITY_TOOLS"] = str(tmp)
        tools = json.loads((HERE / "tools.json").read_text(), object_pairs_hook=unique_fields)
        if name in ("org-tool-cost-reports", "org-tool-cost-canvases"):
            # The Electron dashboard client returns no dashboards outside its own fixtures.
            tools["/dashboards"] = []
            if name == "org-tool-cost-canvases":
                settings = json.loads((HERE / "organization.json").read_text(), object_pairs_hook=unique_fields)
                for path in ("/chat/conversations/example", "/chat/spend"):
                    tools[path] = settings[path]
        if name in ("org-tool-spend","org-tool-cards"):
            # Open a dashboard by deep link, before the sidebar list loads.
            tools["/dashboards"] = []
            settings = json.loads((HERE / "organization.json").read_text(), object_pairs_hook=unique_fields)
            for path in ("/alert-email", "/business-metrics", "/cost-scenarios", "/saved-cost-filters"):
                tools[path] = settings[path]
        if name == "org-tool-issues":
            tools.update(json.loads((HERE / "issues.json").read_text(), object_pairs_hook=unique_fields))
        if name == "org-tool-account":
            tools["/accounts"] = [tools["/accounts/example/detail"]["account"]]
        if name == "org-tool-environments":
            tools["/accounts"] = json.loads((HERE / "environment-accounts.json").read_text())
        if name == "org-tool-environment-diff":
            tools["/accounts"] = json.loads((HERE / "comparison-accounts.json").read_text())
        if name in ("org-tool-jit-access", "settings-jit-access"):
            settings = json.loads((HERE / "organization.json").read_text(), object_pairs_hook=unique_fields)
            for path in ("/team/members","/team/roles","/on-call/schedules"):
                tools[path] = settings[path]
        if name == "org-tool-services":
            settings = json.loads((HERE / "organization.json").read_text(), object_pairs_hook=unique_fields)
            for path in ("/on-call/schedules", "/tag-keys"):
                tools[path] = settings[path]
            tools["/accounts"] = []
        (tmp / "tools.json").write_text(json.dumps(tools, ensure_ascii=False))
    if name in ("org-dashboard","org-tool-widgets","org-tool-spend","org-tool-cards"):
        env["PARITY_DASHBOARD"] = "1"
    if name == "settings-currency":
        config = json.loads((HERE / "organization.json").read_text())["/currency"]
        (tmp / "fx.json").write_text(json.dumps(config))
        shutil.copy(HERE / "currency.json", tmp / "currency-fixture.json")
    if name in tool_routes or name in ("agents","local-agents","settings-apps","settings-ssh-keys","settings-api-keys","org-chat","org-chat-list","org-chat-empty","workflows", "workflow-review", "workflow-starter", "org-costs","org-budget-actions","org-cost-sections","org-cost-saved-reports","account-new","org-account-new","workflow-pins"):
        bun = shutil.which("bun")
        assert bun
        env["PATH"] += os.pathsep + str(Path(bun).parent)
    if name == "local-agents":
        env["PARITY_TOOLS"] = str(tmp)
        (tmp / "local-agent-test").touch()
        dbpath = tmp / "Library/Application Support/Infrawrench/ship-accounts.db"
        dbpath.parent.mkdir(parents=True,exist_ok=True)
        with sqlite3.connect(dbpath) as db:
            db.execute("CREATE TABLE local_accounts(id TEXT PRIMARY KEY,plugin_id TEXT,display_name TEXT,created_at TEXT)")
            db.execute("INSERT INTO local_accounts VALUES('ship-local-00000000-0000-4000-8000-000000000001','example','Test cloud','2026-01-01')")
    if name == "workflow-pins":
        seed_pins(dbpath)
    if name in ("workflows", "workflow-review", "workflow-starter"):
        dbpath.parent.mkdir(parents=True, exist_ok=True)
        schema = (ROOT / "app/packages/desktop/src/db/schema.ts").read_text()
        start_sql = schema.index("CREATE TABLE IF NOT EXISTS workflows (")
        end_sql = schema.index(
            ";",
            schema.index(
                "CREATE UNIQUE INDEX IF NOT EXISTS workflow_metrics_workflow_key_idx"
            ),
        )
        with sqlite3.connect(dbpath) as db:
            db.executescript(schema[start_sql : end_sql + 1])
    if name == "workflow-cloud":
        env["CHECK_TRIGGERS"] = "1"
    if name == "restore":
        saved = json.loads((tmp / "policy.json").read_text())
        assert sorted(saved["disabled"]) == sorted(
            p
            for p in products()
            if p != "infrastructure"
        ), saved
    if name == "agents-linked":
        env["CHECK_AGENTS"] = "1"
    if name in ("org-cost-sections", "org-cost-saved-reports"):
        env["PARITY_TOOLS"] = str(tmp)
        tools = json.loads((HERE / "cost-sections.json").read_text(), object_pairs_hook=unique_fields)
        if name == "org-cost-saved-reports":
            tools.update(json.loads((HERE / "cost-saved-reports.json").read_text(), object_pairs_hook=unique_fields))
        (tmp / "tools.json").write_text(json.dumps(tools, ensure_ascii=False))
    if name in ("org-costs", "org-budget-actions", "org-cost-sections", "org-cost-saved-reports"):
        env["BUDGET_EDITOR"] = "1"
    if name in ("allocation", "allocation-readonly", "org-costs", "org-budget-actions", "org-cost-sections", "org-cost-saved-reports"):
        env["ALLOCATION"] = "1"
        shutil.copy(HERE / "allocation.json", tmp / "allocation.json")
        if name == "allocation-readonly":
            env["ALLOCATION_READER"] = "1"
    if name == "roles-readonly":
        env["READ_ONLY"] = "1"
    server = None
    if name == "profile-avatar":
        env["AVATAR"] = "1"
    if name == "org-chat-list":
        shutil.copy(HERE / "chat-list.json", tmp / "chat-list.json")
    if name == "org-chat-empty":
        (tmp / "chat-list.json").write_text('{"conversations":[]}')
    if name == "org-chat":
        env["CHECK_CHAT"] = "1"
        server = ChatServer(tmp)
        env["CHAT_PORT"] = str(server.server_port)
    if name in ("billing-prepaid", "billing-monthly"):
        plans = json.loads((HERE / "billing-plans.json").read_text())
        env["BILLING_PLAN"] = json.dumps(plans[name])
    if name == "account-tree":
        env["PARITY_TOOLS"] = str(tmp)
        shutil.copy(HERE / "account-tree.json", tmp / "tools.json")
    if name == "org-account-new":
        env["CHECK_ADD"] = "1"
    start = "/home" if name in ("settings-general", "org-chat") else route
    if args.scene:
        env["PARITY_LABELS"] = "1"
        if name == "org-tool-moment":
            start = "/changes"
        (tmp / "test-vault").touch()
    try:
        proc = sp.Popen([binary, start, *args.scroller_args], env=env)
        try:
            scene = Scene(name, tmp, args.output, proc, dbpath, server, args.accessibility, inspect_controls, record)
            if args.scene:
                replay(scene, tool_routes)
            else:
                window.replay(scene, section)
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except sp.TimeoutExpired:
                proc.kill()
                proc.wait()
    finally:
        if server is not None:
            server.close()
