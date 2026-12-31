"""Select the hidden native replay without touching the active macOS window."""

import time

from . import accounts, budget, chat, organization, settings, tools, workflows


def replay(scene, tool_routes):
    # GPUI initializes hover from the host pointer, even in hidden windows.
    time.sleep(0.5)
    scene.command("hover,1,1")
    scene.command("settle")
    # Seasonal content changes the workspace origin. Exercise Dismiss with a
    # real click before comparing screens recorded without the announcement.
    if "New Year’s giveaway" in scene.command("labels"):
        if scene.name == "settings-team":
            target = scene.tmp / "browser-target"
            for title, x, path in (("New Year’s giveaway", 78, "/#entry"), ("Rules", 1128, "/rules")):
                scene.click_button(title, x, 90)
                scene.command("settle")
                assert target.read_text() == "https://newyears2026.infrawrench.com" + path
                target.unlink()
        scene.click_button("Dismiss giveaway", 1240, 90)
        scene.command("settle")
        assert "New Year’s giveaway" not in scene.command("labels"), scene.name
    name = scene.name
    if name == "settings-general":
        scene.command("click,91,757")
    elif name == "org-chat":
        scene.command("click,61,229")
        scene.wait_ready("Conversation::view", 8)
        scene.wait_ready("Conversation::spend", 8)

    # These flows own the first screenshot. All other routes share the
    # initial navigation and capture before replaying additional events.
    if name in tool_routes:
        return tools.replay(scene)
    if name == "org-dashboard":
        from dashboard_fixture import replay as dashboard
        return dashboard(scene)
    if name == "workflow-pins":
        return workflows.pins(scene)
    if name == "workflow-starter":
        return workflows.starter(scene)
    if name in ("account-new", "org-account-new"):
        return accounts.add(scene)
    if name in ("allocation", "allocation-readonly"):
        scene.command("scroll,-1500")
    if name == "local-agents":
        scene.wait_ready("AgentsPanel::data", 10)
        scene.wait_ready("field:agent-name", 4)
    if name in ("settings-ssh-keys", "settings-api-keys"):
        scene.wait_ready("workspace:settings")
    scene.save(name)

    if name == "home":
        from . import home
        return home.replay(scene)
    if name == "access-review":
        scene.click_button("180d", 449, 193)
        scene.command("settle")
        scene.save("review-180")
    if name == "costs":
        from . import cost_sections
        return cost_sections.local(scene)
    if name == "org-budget-actions":
        from . import budget_actions
        return budget_actions.replay(scene)
    if name == "org-cost-saved-reports":
        from . import cost_saved_reports
        return cost_saved_reports.replay(scene)
    if name == "org-cost-sections":
        from . import cost_sections
        return cost_sections.replay(scene)
    if name == "org-costs":
        return budget.replay(scene)
    if name in ("org-chat", "org-chat-list", "org-chat-empty"):
        return chat.replay(scene)
    if name in ("workflow-review", "workflows", "workflow-cloud"):
        return workflows.replay(scene)
    if name == "account-tree":
        return accounts.tree(scene)
    if name == "org-savings":
        scene.command("redirect,/costs")
    settings.replay(scene)
    organization.replay(scene)
