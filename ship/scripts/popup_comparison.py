"""Compare platform-owned menus and prompts separately from renderer pixels."""

from html import escape
import json
from urllib.parse import quote

# The menu isn't drawn into capturePage() or render_to_image(). Link its
# interaction record to the stable frame containing the originating control.
ORIGINS = {
    "dashboard-remove-schedule": "dashboard-sent",
    "scope-roles": "scope-new", "scope-filters": "scope-role",
    "scope-kinds": "scope-role", "scope-members": "scope-member",
    "scope-keys": "scope-key", "github-resolution-options": "settings-github-issues",
    "ai-options": "ai-source", "chat-models": "org-chat-list",
    "currency-confirm": "currency-edit", "role-delete": "settings-roles",
    "git-options": "git-renamed",
    "local-agents-delete": "local-agents-ready",
    "budget-name-filter": "budget-name-filter", "budget-threshold-menu": "budget-threshold-menu",
    "cost-export-layout": "settings-cost-exports-new", "billing-adjustment": "settings-billing-rules-invalid",
    "workflow-trigger-menu": "workflow-editor", "workflow-presets": "workflow-cron",
    "workflow-cloud-menu": "workflow-cloud", "workflow-repos": "workflow-repo-selected",
    "workflow-secret-confirm": "workflow-secret-rotate", "workflow-local-confirm": "workflow-local-result",
    "workflow-budgets": "workflow-budget", "workflow-budget-measures": "workflow-forecast",
}


def compare(out):
    sides = ("electron", "ship")
    inputs = {
        side: {f.name.removesuffix(f".{side}-popup.json"): f for f in out.glob(f"*.{side}-popup.json")}
        for side in sides
    }
    results = {}
    for name in sorted(set().union(*inputs.values())):
        files = {side: entries[name] for side, entries in inputs.items() if name in entries}
        records = [json.loads(path.read_text()) for path in files.values()]
        kind = records[0]["kind"]
        fields = {
            "select": ("kind", "before", "options", "after"),
            "confirm": ("kind", "prompt", "outcomes"),
            "prompt": ("kind", "prompt", "outcomes"),
        }[kind]
        differences = []
        if len(records) == 2:
            a, b = records
            differences = [key for key in fields if key not in a or key not in b or a[key] != b[key]]
            status = "different" if differences else "matched"
        else:
            status = "unpaired"
        results[name] = {
            "kind": kind, "status": status, "differences": differences,
            "files": {side: path.name for side, path in files.items()},
        }
    return results


def links(out, screen):
    return "".join(
        f' · <a href="#popup-{name}">System control · {name}</a>'
        for name, origin in ORIGINS.items()
        if screen == origin and any(out.glob(f"{name}.*-popup.json"))
    )


def section(out):
    menus = compare(out)
    (out / "system-controls.json").write_text(json.dumps(menus, indent=2))
    if not menus:
        return ""
    matches = sum(row["status"] == "matched" for row in menus.values())
    items = []
    for name, row in menus.items():
        files = " · ".join(
            f'<a href="{quote(file)}">{side.capitalize()}</a>'
            for side, file in row["files"].items()
        )
        details = ", ".join(row["differences"])
        status = row["status"] + (" on " + details if details else "")
        items.append(
            f'<li id="popup-{escape(name)}">{escape(name)} · {status} · {files}</li>'
        )
    return (
        f'<details><summary>{matches} of {len(menus)} system control records matched</summary>'
        '<p>Menus compare labels, values, order, disabled options and selections before and after each action. '
        'Prompts compare text and outcomes. These records are separate from image scores. '
        '<a href="system-controls.json">Download results</a></p>'
        f'<ul>{"".join(items)}</ul></details>'
    )
