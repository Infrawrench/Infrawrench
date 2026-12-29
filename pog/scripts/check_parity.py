#!/usr/bin/env python3
"""Check desktop registration and the Pog modules that own interaction hooks.

This is a source smoke test. Run compare.py for event and visual verification.
"""
from pathlib import Path
import re

from comparison_inputs import desktop_routes, products, settings_sections, tool_keys

ROOT = Path(__file__).resolve().parents[2]

POG_UI = ROOT / "pog/packages/ui/src"
CORE = ROOT / "pog/packages/ui-core/src"


def registry_errors():
    ids = products()
    tools = tool_keys()
    sections = settings_sections()
    for label, keys in (("products", ids), ("tools", tools), ("settings", sections)):
        if not keys or len(keys) != len(set(keys)):
            yield f"Missing or duplicate {label}: {keys}"
    if "" not in sections:
        yield "General settings need a default section"
    source = (CORE / "products.pog").read_text()
    groups = re.findall(r'ToolInfo\s*\{\s*key:\s*"([^"]+)",\s*productId:\s*"([^"]+)"', source)
    if [key for key, _ in groups] != tools or set(owner for _, owner in groups) != set(ids):
        yield "Every tool needs a registered product and every product needs a tool"
    palette = (POG_UI / "command-palette/order.pog").read_text()
    order = re.findall(r'^\s*"([a-z0-9-]+)",', palette, re.M)
    if sorted(order) != sorted(tools):
        yield f"Check command palette order, missing or extra tools: {set(order) ^ set(tools)}"
    # Git opens the configured forge or its settings, without a /git page.
    for key in set(tools) - set(desktop_routes()) - {"git"}:
        yield f"No Pog desktop route for {key}"


CHECKS = [
    ("components/readiness/Panel.pog", ["ReadinessPanel", "localInventory", "exportInventory", "<Summary", "<Assets", "<Endpoints", "<Repositories", "<Settings"]),
    ("components/readiness/model.pog", ["getInventory", "accountOptions", "assetPath", "mergePages", "changeDismissal", "localDismissal"]),
    ("components/settings/GitSection.pog", ["GitSettingsSection", "namespaceIssue", "GitUsage", "GitRepositories", '"/git/namespace"', '"/git/settings"', 'openForge(url)', 'settingsPath("git")']),
    ("components/settings/CostVisibilitySection.pog", ["CostVisibilitySettingsSection", "principalChoices", "describeVisibility", "savedFilterId", "scopePath", "scopeInput"]),
    ("components/settings/ScopeIds.pog", ["principalChoices", "scopeInput", "scopePath", "scopeAllowed", "encodeUrlComponent"]),
    ("components/settings/ConfigSection.pog", ["ConfigAsCodeSettingsSection", "configAccess", "ConfigChangeGroup", "chooseTextFile", "preview == payload", '"/config/plan"', '"/config/apply"']),
    ("components/settings/TagKeysSection.pog", ["TagKeysSettingsSection", "keyStatus", "moveKey", '"/tag-keys/settings"']),
    ("components/settings/BillingSection.pog", ["BillingSettingsSection","CapacityOptions", "OpenSourcePlan", '"/billing/capacity/checkout"']),
    ("components/settings/TagPolicySection.pog", ["tagBody", "reviseTags", "AccountCompliance", "enforceOnCreate", "Showback"]),
    ("components/settings/AiAttribution.pog", ["AiAttributionSettingsSection", "sourceInput", "metadataSuggestions", "AiCoverage", "source-daily", "ai-source-kind"]),
    ("components/settings/ai/Coverage.pog", ["CoverageTable", "CallerSpend", "matchRate", "statsQuery", "coveragePercent"]),
    ("components/settings/ai/model.pog", ["aiActionAllowed", "selectedLocation", "sortedLocations", "sourceInput", "/ai-attribution/spend"]),
    ("components/settings/NotificationsSection.pog", ["NotificationsSection", "AlertRouting", "MobileChannels", "EventSubscriptions", "AlertsAndDigest"]),
    ("components/settings/notifications/Subscriptions.pog", ["EventSubscriptions", "EventConfirm", "EventHistory", "SigningSecret", "EventForm"]),
    ("components/settings/notifications/eventModel.pog", ["eventOperation", "initialSubscription", "subscriptionProblem", "validExternalUrl", "permittedTypes"]),
    ("components/settings/actions/NotificationEvents.pog", ["currentEventTarget", "deliveriesPath", "redeliver", "finishEvent"]),
    ("components/settings/notifications/Routing.pog", ["AlertRouting", "RuleCard", "routingPayload", "RuleTiming", "Discard changes"]),
    ("components/settings/notifications/rules.pog", ["blankRule", "ruleProblem", "destinationKey", "dropKey"]),
    ("components/settings/notifications/Alerts.pog", ["WeeklyDigest", "alertSetting", "DriftAccounts", "onBlur", "zoneChoices"]),
    ("components/settings/notifications/model.pog", ["normalizedDomain", "notificationAllowed", "deliveryMessage"]),
    ("components/settings/notifications/Email.pog", ["EmailChannels", "updateDomains", "allowedDomains", "/alert-email/suppressions/"]),
    ("components/settings/notifications/Mobile.pog", ["MobileChannels", "mutedTriggers", "/api/push/devices", "/push/preferences"]),
    ("components/settings/IssueTracker.pog", ["TrackerSection", "TrackerChoice", "WebhookSetup"]),
    ("components/settings/GithubIssues.pog", ["GithubIssues", "RepoPicker", "MultiChoice", '"/github-issues/settings"']),
    ("components/settings/CurrencySection.pog", ["CurrencySettingsSection", "ExchangeRates", "month_end"]),
    ("components/settings/currency/Rates.pog", ['"/currency/rates"', 'onAction("PUT"', "ratePath("]),
    ("components/dashboard/GridCard.pog", ["onEditCard(", "onDuplicateCard(", "onRemoveCard(", "dragId=", "onDrop=", "onDragDelta=", "onReorderCards("]),
    ("components/dashboard/BudgetCard.pog", ["onEdit", "onRemove", "onHover", 'role="meter"']),
    ("components/dashboard/CostGraphCard.pog", ["onEdit", "onRemove", "onHover", "InteractivePlot"]),
    ("components/dashboard/CustomGraphCard.pog", ["onEdit", "onRemove", "onHover", "GraphPlot", "onTick"]),
    ("components/dashboard/GraphPlot.pog", ["onHoverPos", "hoveredPoint(", "onKeyDown", 'action("drill"']),
    ("components/dashboard/DashboardDefaultMenu.pog", ["onClickOutside"]),
    ("dialogs/Widgets.pog", ["<BudgetDialog", "<CostGraphConfigModal", "<CardSettings"]),
    ("dialogs/Dashboard.pog", ["<ShareDialog", "<GraphEditor"]),
    ("components/DashboardView.pog", ["<GridCard", "onEditCard", "onDuplicateCard"]),
    ("components/panels/CostsPanel.pog", ["CostGraphCard", "onEditBudget", "costs.groupBy = value", "onNewBudget", "onSection"]),
    ("components/dashboard/periods.pog", ["Month to date"]),
    ("components/AccountDetailView.pog", ["overflow-x-auto", "ResourceTile", "account-resource-search"]),
    ("components/accounts/categories.pog", ['def.text("displayName")', 'def.text("pluralDisplayName")', "matchesResource"]),
    ("components/ResourceTile.pog", ["ariaLabel={resourceLabel(title,", "onClick=", "dragId="]),
    ("components/ResourceDetailView.pog", ["onTitle", "onKeyDown", "detailTabs"]),
    ("components/GlobalTabBar.pog", ["dragId", "onDrop"]),
    ("components/settings/GeneralSection.pog", ["profilePictureUrl", "onSelectLocale(", "onSubmit="]),
    ("components/Sidebar.pog", ["CHAT", "chatSessions", "onNewChat", "onOpenChat"]),
    ("components/panels/ChatPanel.pog", ["<Conversation", "onNewChat", "onOpenChat", "onArchiveChat"]),
    ("components/chat/Conversation.pog", ["readHistory(", "httpPostEvents(", "text_delta", "onSubmit="]),
    ("index.pog", ["<WorkspaceView", "restoreDesktop("]),
    ("state/Workspace.pog", ["setUiLocale(savedLocale)", "loadSavedOrgId("]),
    ("components/settings/actions/Profile.pog", ["setUiLocale("]),
    ("routes/Outlet.pog", ['route == "/dashboard/:dashboardId"', 'route == "/chat"', 'route == "/costs"']),
    ("../../ui-core/src/settings.pog", ['"/audit-logs"', '"/change-freezes"', '"/workflow-approvals"', '"/twilio"', '"/agent-registrations"', '"/currency"']),
    ("../../ui-core/src/settings-api.pog", ['"/alert-rules"', '"/event-subscriptions"', '"/push/preferences"']),
    ("components/settings/AgentsSection.pog", ['"/agent-links"', '"/agent-registrations"', 'credentialAction(']),
]


def main():
    failures = list(registry_errors())
    for rel, required in CHECKS:
        path = POG_UI / rel
        if not path.is_file():
            failures.append(f"Missing module {rel}")
            continue
        source = re.sub(r"\s+", "", path.read_text())
        missing = [token for token in required if re.sub(r"\s+", "", token) not in source]
        if missing:
            failures.append(f"{rel} missing {missing}")
    if failures:
        raise SystemExit("\n".join(failures))
    print(f"Desktop registries and {len(CHECKS)} Pog module checks passed.")


if __name__ == "__main__":
    main()
