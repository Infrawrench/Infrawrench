"""Foreground macOS event path, driven through the Swift accessibility helper."""

import json
import sqlite3
import subprocess as sp
import time

from PIL import Image, ImageChops

from .shared import account_tree, check_budget, notifications


def replay(scene, section):
    name, tmp, out = scene.name, scene.tmp, scene.out
    dbpath, proc, server = scene.dbpath, scene.proc, scene.server
    time.sleep(0.3)

    def drive(*actions):
        return sp.check_output(
            [tmp / "drive", str(proc.pid), *actions], text=True, timeout=12
        )

    window = drive().splitlines()[0]

    def snap(key):
        time.sleep(0.28)
        for attempt in range(3):
            if proc.poll() is not None:
                raise RuntimeError(
                    f"{key} closed before capture ({proc.returncode})"
                )
            result = sp.run(
                [
                    "screencapture",
                    "-x",
                    "-o",
                    "-l",
                    window,
                    out / (key + ".ship.png"),
                ],
                check=attempt == 2,
            )
            if result.returncode == 0:
                break
            time.sleep(0.4)

    if name == "settings-general":
        drive("click,91,757")
    if name == "org-chat":
        drive("click,61,229")
    if name == "workflow-starter":
        drive("click,456,92")
        time.sleep(0.6)
        drive("click,1165,94")
        time.sleep(1)
        with sqlite3.connect(dbpath) as db:
            assert db.execute("SELECT status FROM workflow_runs").fetchall() == [
                ("success",)
            ]
        snap(name)
        return
    snap(name)
    if name == "workflows":
        drive("click,456,92")
        snap("workflow-editor")
        drive("click,550,139", "click,650,182")
        time.sleep(0.8)
        snap("workflow-cron")
        cron_selection = drive("click,720,176", "key,0,cmd", "ax")
        assert "selection 0 * * * *" in cron_selection, cron_selection
        snap("workflow-cron-selection")
        cleared = drive("key,51", "ax")
        assert "0 * * * *" not in cleared, cleared
        restored = drive("key,6,cmd", "ax")
        assert "0 * * * *" in restored, restored
        drive("click,550,139", "click,550,182")
        selected = drive("click,650,366", "key,0,cmd", "ax")
        assert "selection // Workflow:" in selected, selected
        snap("workflow-selection")
        changed = drive("key,51", "key,0", "key,36", "key,11", "ax")
        assert "a\nb" in changed, changed
        drive("key,1,cmd")
        time.sleep(0.4)
        with sqlite3.connect(dbpath) as db:
            assert (
                db.execute("SELECT source FROM workflows").fetchone()[0] == "a\nb"
            )
        drive("key,0,cmd", "key,51", "key,6,cmd", "key,1,cmd")
        time.sleep(0.3)
        with sqlite3.connect(dbpath) as db:
            assert (
                db.execute("SELECT source FROM workflows").fetchone()[0] == "a\nb"
            )
        drive("click,456,92")
        time.sleep(0.5)
        drive("click,505,504")
        snap("workflow-breakpoint")
        drive("click,1165,94")
        time.sleep(0.9)
        snap("workflow-paused")
        with sqlite3.connect(dbpath) as db:
            assert db.execute("SELECT count(*) FROM workflow_runs").fetchone() == (
                0,
            )
        drive("click,900,139")
        snap("workflow-step")
        drive("click,962,139")
        time.sleep(0.8)
        snap("workflow-result")
        with sqlite3.connect(dbpath) as db:
            run = db.execute("SELECT status,logs FROM workflow_runs").fetchone()
            assert (
                run and run[0] == "success" and "hello from your workflow" in run[1]
            ), run
    if name == "settings-tag-policy":
        drive("click,518,324", "move,382,145")
        snap("tag-add")
    if name == "settings-ai-attribution":
        drive("click,1180,231", "move,620,480")
        snap("ai-source")
        drive("click,1200,226", "click,1180,386", "move,620,480")
        snap("ai-dimension")
    if name == "settings-paging":
        notifications(
            out,
            lambda action: drive(action, "move,382,145"), snap, "ship", tmp
        )
        drive("move,646,428", "scroll,-1800")
        snap("notifications-digest")
    if name == "account-tree":

        def click_and_capture(key, x, y):
            drive(f"click,{x},{y}", "move,620,480")
            snap(key)

        account_tree(out, click_and_capture, drive, "ship")
    if name == "org-chat":
        focused = drive("click,500,774", "ax")
        assert "Message" in focused, focused
        keys = [
            1,
            14,
            45,
            2,
            49,
            46,
            14,
            49,
            0,
            49,
            37,
            31,
            45,
            5,
            49,
            35,
            31,
            14,
            46,
            36,
        ]
        drive(*(f"key,{code}" for code in keys))
        assert server.partial.wait(5)
        assert json.loads((tmp / "message.json").read_text()) == {
            "text": "send me a long poem"
        }
        snap("chat-partial")
        server.resume.set()
        assert server.rendered.wait(5)
        snap("chat-streamed")
        server.finish.set()
        assert server.complete.wait(5)
        time.sleep(0.4)
        snap("chat-poem")
        drive("move,650,420", "scroll,1800")
        snap("chat-top")
    if name == "settings-general":
        email = drive("click,683,347", "ax")
        assert "New email address" in email, email
        snap("profile-email")
        drive("key,53")
        fields = drive("click,580,258", "ax", "key,48", "ax")
        assert (
            "First name Ada selection" in fields
            and "Last name Example selection" in fields
        ), fields
        drive("key,0,cmd", "key,4", "key,34", "click,532,410")
        time.sleep(0.5)
        assert json.loads((tmp / "profile.json").read_text()) == {
            "firstName": "Ada",
            "lastName": "hi",
        }
        (tmp / "offline").touch()
        drive("click,302,191")
        snap("profile-apps")
        drive("click,302,155")
        snap("profile-error")
        (tmp / "offline").unlink()
        drive("click,560,102")
        time.sleep(0.4)
        restored = drive("click,580,258", "ax")
        assert "First name Ada selection" in restored, restored
        snap("profile-retry")
    if name == "org-costs":
        focus = drive("click,1195,569", "ax")
        assert "Budget name" in focus, focus
        snap("new-budget")
        for state, x, y in [
            ("usage", 537, 264),
            ("spend", 437, 264),
            ("cadence", 592, 398),
            ("periods", 718, 398),
            ("monthly", 450, 398),
        ]:
            drive(f"click,{x},{y}")
            if state not in ("monthly", "spend"):
                snap("budget-" + state)
        drive("move,646,428", "scroll,-1500")
        snap("budget-bottom")
        drive("scroll,1500", "click,530,201")
        typed = drive("key,37", "key,31", "key,5", "key,1", "ax")
        assert "logs selection" in typed, typed
        tabbed = drive("key,48", "ax", "key,48,shift", "ax")
        assert "Monthly amount" in tabbed and "Budget name" in tabbed, tabbed
        drive("key,53")
        snap("budget-closed")
        fresh = drive("click,1195,569", "ax")
        assert "Budget name" in fresh and "logs selection" not in fresh, fresh
        drive("key,37", "move,646,428", "scroll,-1500", "click,748,722")
        cancelled = drive("click,1195,569", "ax")
        assert (
            "Budget name" in cancelled and "l selection" not in cancelled
        ), cancelled
        drive(
            "key,37",
            "key,31",
            "key,5",
            "key,1",
            "key,48",
            "key,0,cmd",
            "key,18",
            "key,19",
            "key,47",
            "key,20",
            "key,21",
            "move,646,428",
            "scroll,-1500",
            "click,843,722",
        )
        time.sleep(0.5)
        check_budget(tmp)
    if name == "settings-hosting":
        focus = drive("click,940,301", "ax")
        assert "Auto-suspend idle" in focus, focus
        changed = drive("key,0,cmd", "key,51", "key,18", "key,19", "key,29", "ax")
        assert "120 selection" in changed, changed
        drive("move,970,385", "scroll,-1500")
        snap("hosting-bottom")
        snap("hosting-usage")
        drive("click,693,405", "scroll,1500")
        reset = drive("click,940,301", "ax")
        assert "300 selection" in reset, reset
        snap("hosting-reset")
        assert not (tmp / "hosting.json").exists()
        drive(
            "key,0,cmd",
            "key,51",
            "key,29",
            "key,18",
            "key,19",
            "key,29",
            "move,970,385",
            "scroll,-1500",
            "click,550,405",
        )
        time.sleep(0.5)
        limits = json.loads((tmp / "hosting.json").read_text())
        assert limits["neonSuspendTimeoutSeconds"] == 120, limits
    if name == "settings-roles":
        drive("click,1209,108")
        snap("role-new")
        drive("key,53")
        focused = drive("click,1184,603", "ax")
        assert "Name Reviewer selection" in focused, focused
        snap("role-edit")
        drive("click,295,390", "click,966,655")
        time.sleep(0.5)
        update = json.loads((tmp / "edited-role.json").read_text())
        assert update["name"] == "Reviewer" and update["permissions"] == [
            "resources:read"
        ], update
        drive(
            "click,1209,108",
            "key,37",
            "key,31",
            "key,5",
            "key,1",
            "click,295,390",
            "click,966,655",
        )
        time.sleep(0.5)
        created = json.loads((tmp / "created-role.json").read_text())
        assert created == {
            "name": "logs",
            "description": None,
            "permissions": ["accounts:read"],
        }, created
        drive("click,1224,603")
        snap("role-delete")
        drive("key,53")
        assert not (tmp / "deleted-role").exists()
        snap("role-cancelled")
    if name == "settings-team":
        focused = drive("click,570,210", "ax")
        assert "Invite email address" in focused, focused
        drive("click,302,191")
        snap("team-to-apps")
        drive("click,89,16")
        snap("settings-back")
        result = drive("click,570,210", "ax")
        assert "Invite email address" in result, result
    if name == "crypto" and section is None:
        drive("click,1190,109")
        time.sleep(0.5)
        download = tmp / "Downloads/cbom.cdx.json"
        document = json.loads(download.read_text())
        assert document["bomFormat"] == "CycloneDX" and document["components"] == []
        assert document["metadata"]["component"]["name"] == "Local workspace"
        drive("click,1190,109")
        time.sleep(0.5)
        assert (tmp / "Downloads/cbom.cdx (1).json").is_file()
    if name == "access-review" and section is None:
        drive("click,449,193", "move,700,301")
        snap("review-180")
    if name == "restore":
        for n in reversed(range(6)):
            drive(f"click,1220,{197+n*63}")
            time.sleep(0.35)
        drive("move,345,500", "scroll,-1600")
        snap("restored")
        assert json.loads((tmp / "policy.json").read_text())["disabled"] == []
        for box in [
            (10, 285, 195, 460),
            (250, 120, 420, 780),
            (1200, 190, 1245, 545),
        ]:
            with Image.open(out / "restored.ship.png") as a, Image.open(
                out / "settings-enabled.ship.png"
            ) as b:
                delta = ImageChops.difference(
                    a.convert("L").resize((1280, 820)).crop(box),
                    b.convert("L").resize((1280, 820)).crop(box),
                )
                assert sum(delta.histogram()[16:]) < 30, (
                    "Restored view differs",
                    box,
                )
    if name == "apps":
        drive("move,345,500", "scroll,-1600")
        snap("settings-enabled")
        for n in range(6):
            drive(f"click,1220,{197+n*63}")
            snap("off-" + str(n))
            # Each save must move the corresponding switch thumb.
            before = "settings-enabled" if n == 0 else "off-" + str(n - 1)
            box = (1200, 188 + n * 63, 1245, 208 + n * 63)

            def region(key, box):
                with Image.open(out / (key + ".ship.png")) as img:
                    return img.convert("L").resize((1280, 820)).crop(box)

            assert ImageChops.difference(
                region(before, box), region("off-" + str(n), box)
            ).getbbox(), n
            sidebar = (10, 285, 195, 460)
            assert ImageChops.difference(
                region(before, sidebar), region("off-" + str(n), sidebar)
            ).getbbox(), "Sidebar did not update"
        drive("move,345,500", "scroll,-1600")
        snap("settings-disabled")
        settings = (250, 120, 420, 780)
        assert ImageChops.difference(
            region("settings-enabled", settings),
            region("settings-disabled", settings),
        ).getbbox(), "Settings did not update"
        drive("click,65,135")
        snap("home-disabled")
    if name == "home" and tmp.name == "events":
        events(out, drive, snap)


def events(out, drive, snap):
    result = drive(
        "click,340,169", "key,37", "key,31", "key,5", "key,1", "key,0,cmd", "ax"
    )
    assert "logs selection logs" in result, result
    snap("selection")
    result = drive("key,51", "ax")
    assert "logs" not in result, result
    snap("cleared")
    # Observe both phases of the system caret while the editor is idle.
    samples = []
    for i in range(6):
        snap("caret")
        with Image.open(out / "caret.ship.png") as img:
            samples.append(
                img.convert("L").resize((1280, 820)).crop((282, 155, 291, 181))
            )
    if not any(
        ImageChops.difference(samples[0], sample).getbbox() for sample in samples
    ):
        print("No caret transition detected. Check system blink settings.")
    else:
        print("Caret changed between samples.")
    edit = drive(
        "key,37",
        "key,31",
        "key,5",
        "key,1",
        "key,123,shift",
        "ax",
        "key,51",
        "ax",
        "key,123",
        "key,117",
        "ax",
    )
    assert (
        "logs selection s" in edit
        and "log selection" in edit
        and "lo selection" in edit
    ), edit
    drag = drive(
        "key,0,cmd",
        "key,51",
        "key,37",
        "key,31",
        "key,5",
        "key,1",
        "drag,285,169,40",
        "ax",
    )
    assert "logs selection logs" in drag, drag
    snap("drag-selection")
    undo = drive("key,51", "key,6,cmd", "ax")
    assert "logs selection" in undo, undo
    redo = drive("key,6,shift,cmd", "ax")
    assert "field" in redo and "logs selection" not in redo, redo
    drive("key,0,cmd", "key,51", "click,410,235")
    snap("opened-infrastructure")
    focused = drive("key,40,cmd", "ax")
    assert "Search, or type" in focused, focused
    snap("palette")
    query = drive("key,37", "key,31", "key,5", "key,1", "ax")
    assert "logs selection" in query, query
    snap("palette-search")
    drive("key,36")
    snap("palette-result")
    focused = drive("click,570,86", "ax")
    assert "Search across all streams" in focused, focused
