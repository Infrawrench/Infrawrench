"""Paired Reference/GPUI organization settings using only simulated settings calls."""

import json
import time
from datetime import datetime, timezone
from pathlib import Path

# Injected into the closed fixture transport. Only the matching synthetic method
# and path can advance a scene. No request bodies or credentials enter the log.
NATIVE_HTTP = """
        if let Some((_, path)) = url.as_ref().split_once("/api/org/fixture")
            && (path.starts_with("/access-requests") || path.starts_with("/on-call/")
                || path.starts_with("/credential-hygiene?"))
            && let Ok(bytes) = std::fs::read(std::path::Path::new(&homeDir()).join("organization-replay.json")) {
            let frame: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            let method = method.as_ref();
            let body = if body.as_ref().is_empty() { serde_json::Value::Null }
                else { serde_json::from_str(body.as_ref()).unwrap() };
            let actual = serde_json::json!({"method":method, "path":path, "body":body});
            if frame["request"] == actual {
                std::fs::write(std::path::Path::new(&homeDir()).join("organization-matched"),"ok").unwrap();
                if method != "GET" {
                    return serde_json::json!({"status":200,"body":"{}"}).to_string();
                }
            }
            if method == "GET" && let Some(reply) = frame["responses"].get(path) {
                return serde_json::json!({"status":200,"body":reply.to_string()}).to_string();
            }
        }
"""


def replay(scene):
    steps = json.loads(Path(__file__).with_name("organization-settings-scenes.json").read_text())
    responses = {}
    matched = scene.tmp / "organization-matched"

    def edit(key, value):
        scene.wait_ready("field:" + key, 8)
        scene.command(f"input,{key},{value}")
        scene.command("settle")
        scene.command(f"expect,{key},{value}")

    def capture(step, expected):
        scene.command("settle")
        scene.save(scene.name + "-" + step)
        text = (scene.tmp / "rendered.json").read_text()
        assert expected in text, (scene.name, step, expected, text[-700:])

    def action(step, button, x, y, expected):
        frame = steps[step]
        responses.update(frame["responses"])
        request = frame["request"]
        if step == "covered":
            for key in ("startsAt", "endsAt"):
                local = datetime.fromisoformat(request["body"][key])
                utc = local.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
                request["body"][key] = utc
                responses["/on-call/overrides"]["overrides"][0][key] = utc
        matched.unlink(missing_ok=True)
        staged = scene.tmp / "organization-pending.json"
        staged.write_text(json.dumps({"request": request, "responses": responses}))
        staged.replace(scene.tmp / "organization-replay.json")
        scene.click_button(button, x, y)
        deadline = time.monotonic() + 6
        while not matched.exists() and time.monotonic() < deadline:
            scene.command("settle")
            time.sleep(0.1)
        assert matched.exists(), (scene.name, step, request["method"], request["path"])
        capture(step, expected)

    if scene.name == "settings-access-requests":
        scene.click_button("Request access", 1172, 225)
        scene.wait_ready("field:access-reason", 8)
        capture("form", "resources:write")
        scene.command("check,access-permission-1")
        scene.click_button("2h", 616, 411)
        edit("access-reason", "Restore the staging database")
        capture("draft", "For how long")
        action("requested", "Request", 516, 456, "Restore the staging database")
        action("withdrawn", "Withdraw", 667, 408, "Inspect staging infrastructure")
        action("approved", "Approve", 510, 408, "Active elevations")
        action("revoked", "End now", 510, 408, "Ended early by Ada Example")
        action("denied", "Deny", 585, 408, "Denied by Ada Example")
    elif scene.name == "settings-on-call":
        scene.click_button("New rotation", 505, 182)
        edit("rotation-zone", "UTC")
        edit("rotation-time", "08:30")
        edit("rotation-days", "2")
        edit("rotation-start", "2027-01-10")
        scene.click_button("Save", 499, 480)
        capture("invalid", "A name is required.")
        edit("rotation-name", "Staging primary")
        scene.click_button("Sam Example", 623, 452)
        scene.click_button("Ada Example", 520, 452)
        scene.command("check,rotation-live")
        capture("draft", "Rotation is live")
        action("created", "Save", 499, 520, "Staging primary")
        scene.click_button("Edit", 1172, 250)
        scene.wait_ready("field:rotation-name", 8)
        scene.command("expect,rotation-name,Staging primary")
        edit("rotation-name", "Weekend primary")
        scene.command("check,rotation-live")
        action("edited", "Save", 499, 480, "Weekend primary")
        action("shifts", "Weekend primary", 530, 250, "Sam Example")
        scene.click_button("Arrange cover", 1091, 250)
        scene.command("select,cover-member,test-profile")
        edit("cover-from", "2027-01-10T09:00")
        edit("cover-until", "2027-01-10T13:30")
        capture("cover", "Save cover")
        action("covered", "Save cover", 1060, 324, "Ada Example")
        action("cancelled", "Cancel", 774, 351, "Sam Example")
        action("deleted", "Delete", 1220, 250, "No rotations yet.")
    elif scene.name == "settings-credential-hygiene":
        for days, x in ((30, 1074), (180, 1162), (365, 1212)):
            step = f"{days}d"
            steps[step] = {
                "request": {"method": "GET", "path": f"/credential-hygiene?windowDays={days}", "body": None},
                "responses": {},
            }
            action(step, step, x, 201, "Nothing to flag.")
