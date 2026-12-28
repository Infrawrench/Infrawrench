#!/usr/bin/env python3
"""Check desktop registration and the Pog modules that own interaction hooks.

This is a source smoke test. Run compare.py for event and visual verification.
"""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[2]
ELECTRON = ROOT / "app/packages/ui/src"
POG_UI = ROOT / "pog/packages/ui/src"
CORE = ROOT / "pog/packages/ui-core/src"


def registry_errors():
    # Derive the expected set and ordering from Electron. A new page or a
    # tool moved between apps must not fall through a fixed list of checks.
    pages = (ELECTRON / "settings/SettingsSectionBody.tsx").read_text()
    expected = re.findall(r'case "([^"]*)":', pages)
    actual = re.findall(r'SettingsSectionInfo [{] key: "([^"]*)"', (CORE / "settings.pog").read_text())
    if not expected or expected != actual:
        yield f"Settings order differs. Electron {expected}, Pog {actual}"

    registry = (ELECTRON / "products/registry.ts").read_text()
    groups = re.findall(r'id: "([^"]+)",[^{}]*?tools: \[([^\]]*)\]', registry)
    products = (CORE / "products.pog").read_text()
    ids = re.findall(r'ProductInfo [{] id: "([^"]+)"', products)
    if not groups or [name for name, _ in groups] != ids:
        yield f"App order differs. Electron {[name for name, _ in groups]}, Pog {ids}"
    tools = re.findall(r'ToolInfo [{] key: "([^"]+)", productId: "([^"]+)"', products)
    for name, body in groups:
        expected = re.findall(r'"([^"]+)"', body)
        actual = [key for key, owner in tools if owner == name]
        if not expected or expected != actual:
            yield f"{name} tool order differs. Electron {expected}, Pog {actual}"

    desktop = ROOT / "app/packages/desktop/src/routes"
    outlet = (POG_UI / "routes/Outlet.pog").read_text()
    routes = set(re.findall(r'matchPath\("/([^"]+)"', outlet))
    for key, _ in tools:
        if (desktop / f"{key}.tsx").is_file() and key not in routes:
            yield f"No Pog desktop route for {key}"


CHECKS = [
    ("components/readiness/Panel.pog", ["ReadinessPanel", "localInventory", "exportInventory", "<Summary", "<Assets", "<Endpoints", "<Repositories", "<Settings"]),
    ("components/readiness/model.pog", ["getInventory", "accountOptions", "assetPath", "mergePages", "changeDismissal", "localDismissal"]),
    ("components/settings/GitSection.pog", ["GitSettingsSection", "namespaceIssue", "GitUsage", "GitRepositories", '"/git/namespace"', '"/git/settings"']),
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
    ("state/Workspace.pog", ["initI18n(", "loadSavedOrgId("]),
    ("components/settings/actions/Profile.pog", ["setUiLocale("]),
    ("routes/Outlet.pog", ['matchPath("/dashboard/:dashboardId"', 'matchPath("/chat"', 'matchPath("/costs"']),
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
        source = path.read_text()
        missing = [token for token in required if token not in source]
        if missing:
            failures.append(f"{rel} missing {missing}")
    if failures:
        raise SystemExit("\\n".join(failures))
    print(f"Desktop registries and {len(CHECKS)} Pog module checks passed.")


if __name__ == "__main__":
    main()
