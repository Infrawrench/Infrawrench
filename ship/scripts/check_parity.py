#!/usr/bin/env python3
"""Check desktop registration and the Ship modules that own interaction hooks.

This is a source smoke test. Run compare.py for event and visual verification.
"""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[2]
ELECTRON = ROOT / "app/packages/ui/src"
SHIP_UI = ROOT / "ship/packages/ui/src"
CORE = ROOT / "ship/packages/ui-core/src"


def registry_errors():
    # Derive the expected set and ordering from Electron. A new page or a
    # tool moved between apps must not fall through a fixed list of checks.
    pages = (ELECTRON / "settings/SettingsSectionBody.tsx").read_text()
    expected = re.findall(r'case "([^"]*)":', pages)
    actual = re.findall(r'SettingsSectionInfo [{] key: "([^"]*)"', (CORE / "settings.ship").read_text())
    if not expected or expected != actual:
        yield f"Settings order differs. Electron {expected}, Ship {actual}"

    registry = (ELECTRON / "products/registry.ts").read_text()
    groups = re.findall(r'id: "([^"]+)",[^{}]*?tools: \[([^\]]*)\]', registry)
    products = (CORE / "products.ship").read_text()
    ids = re.findall(r'ProductInfo [{] id: "([^"]+)"', products)
    if not groups or [name for name, _ in groups] != ids:
        yield f"App order differs. Electron {[name for name, _ in groups]}, Ship {ids}"
    tools = re.findall(r'ToolInfo [{] key: "([^"]+)", productId: "([^"]+)"', products)
    for name, body in groups:
        expected = re.findall(r'"([^"]+)"', body)
        actual = [key for key, owner in tools if owner == name]
        if not expected or expected != actual:
            yield f"{name} tool order differs. Electron {expected}, Ship {actual}"

    desktop = ROOT / "app/packages/desktop/src/routes"
    outlet = (SHIP_UI / "routes/Outlet.ship").read_text()
    routes = set(re.findall(r'matchPath\("/([^"]+)"', outlet))
    for key, _ in tools:
        if (desktop / f"{key}.tsx").is_file() and key not in routes:
            yield f"No Ship desktop route for {key}"


CHECKS = [
    ("components/readiness/Panel.ship", ["ReadinessPanel", "localInventory", "exportInventory", "<Summary", "<Assets", "<Endpoints", "<Repositories", "<Settings"]),
    ("components/readiness/model.ship", ["getInventory", "accountOptions", "assetPath", "mergePages", "changeDismissal", "localDismissal"]),
    ("components/settings/GitSection.ship", ["GitSettingsSection", "namespaceIssue", "GitUsage", "GitRepositories", '"/git/namespace"', '"/git/settings"']),
    ("components/settings/CostVisibilitySection.ship", ["CostVisibilitySettingsSection", "principalChoices", "describeVisibility", "savedFilterId", "scopePath", "scopeInput"]),
    ("components/settings/ScopeIds.ship", ["principalChoices", "scopeInput", "scopePath", "scopeAllowed", "encodeUrlComponent"]),
    ("components/settings/ConfigSection.ship", ["ConfigAsCodeSettingsSection", "configAccess", "ConfigChangeGroup", "chooseTextFile", "preview == payload", '"/config/plan"', '"/config/apply"']),
    ("components/settings/TagKeysSection.ship", ["TagKeysSettingsSection", "keyStatus", "moveKey", '"/tag-keys/settings"']),
    ("components/settings/BillingSection.ship", ["BillingSettingsSection","CapacityOptions", "OpenSourcePlan", '"/billing/capacity/checkout"']),
    ("components/settings/TagPolicySection.ship", ["tagBody", "reviseTags", "AccountCompliance", "enforceOnCreate", "Showback"]),
    ("components/settings/AiAttribution.ship", ["AiAttributionSettingsSection", "sourceInput", "metadataSuggestions", "AiCoverage", "source-daily", "ai-source-kind"]),
    ("components/settings/ai/Coverage.ship", ["CoverageTable", "CallerSpend", "matchRate", "statsQuery", "coveragePercent"]),
    ("components/settings/ai/model.ship", ["aiActionAllowed", "selectedLocation", "sortedLocations", "sourceInput", "/ai-attribution/spend"]),
    ("components/settings/NotificationsSection.ship", ["NotificationsSection", "AlertRouting", "MobileChannels", "EventSubscriptions", "AlertsAndDigest"]),
    ("components/settings/notifications/Subscriptions.ship", ["EventSubscriptions", "EventConfirm", "EventHistory", "SigningSecret", "EventForm"]),
    ("components/settings/notifications/eventModel.ship", ["eventOperation", "initialSubscription", "subscriptionProblem", "validExternalUrl", "permittedTypes"]),
    ("components/settings/actions/NotificationEvents.ship", ["currentEventTarget", "deliveriesPath", "redeliver", "finishEvent"]),
    ("components/settings/notifications/Routing.ship", ["AlertRouting", "RuleCard", "routingPayload", "RuleTiming", "Discard changes"]),
    ("components/settings/notifications/rules.ship", ["blankRule", "ruleProblem", "destinationKey", "dropKey"]),
    ("components/settings/notifications/Alerts.ship", ["WeeklyDigest", "alertSetting", "DriftAccounts", "onBlur", "zoneChoices"]),
    ("components/settings/notifications/model.ship", ["normalizedDomain", "notificationAllowed", "deliveryMessage"]),
    ("components/settings/notifications/Email.ship", ["EmailChannels", "updateDomains", "allowedDomains", "/alert-email/suppressions/"]),
    ("components/settings/notifications/Mobile.ship", ["MobileChannels", "mutedTriggers", "/api/push/devices", "/push/preferences"]),
    ("components/settings/IssueTracker.ship", ["TrackerSection", "TrackerChoice", "WebhookSetup"]),
    ("components/settings/GithubIssues.ship", ["GithubIssues", "RepoPicker", "MultiChoice", '"/github-issues/settings"']),
    ("components/settings/CurrencySection.ship", ["CurrencySettingsSection", "ExchangeRates", "month_end"]),
    ("components/settings/currency/Rates.ship", ['"/currency/rates"', 'onAction("PUT"', "ratePath("]),
    ("components/dashboard/GridCard.ship", ["onEditCard(", "onDuplicateCard(", "onRemoveCard(", "dragId=", "onDrop=", "onDragDelta=", "onReorderCards("]),
    ("components/dashboard/BudgetCard.ship", ["onEdit", "onRemove", "onHover", 'role="meter"']),
    ("components/dashboard/CostGraphCard.ship", ["onEdit", "onRemove", "onHover", "InteractivePlot"]),
    ("components/dashboard/CustomGraphCard.ship", ["onEdit", "onRemove", "onHover", "GraphPlot", "onTick"]),
    ("components/dashboard/GraphPlot.ship", ["onHoverPos", "hoveredPoint(", "onKeyDown", 'action("drill"']),
    ("components/dashboard/DashboardDefaultMenu.ship", ["onClickOutside"]),
    ("dialogs/Widgets.ship", ["<BudgetDialog", "<CostGraphConfigModal", "<CardSettings"]),
    ("dialogs/Dashboard.ship", ["<ShareDialog", "<GraphEditor"]),
    ("components/DashboardView.ship", ["<GridCard", "onEditCard", "onDuplicateCard"]),
    ("components/panels/CostsPanel.ship", ["CostGraphCard", "onEditBudget", "costs.groupBy = value", "onNewBudget", "onSection"]),
    ("components/dashboard/periods.ship", ["Month to date"]),
    ("components/AccountDetailView.ship", ["overflow-x-auto", "ResourceTile", "account-resource-search"]),
    ("components/accounts/categories.ship", ['def.text("displayName")', 'def.text("pluralDisplayName")', "matchesResource"]),
    ("components/ResourceTile.ship", ["ariaLabel={resourceLabel(title,", "onClick=", "dragId="]),
    ("components/ResourceDetailView.ship", ["onTitle", "onKeyDown", "detailTabs"]),
    ("components/GlobalTabBar.ship", ["dragId", "onDrop"]),
    ("components/settings/GeneralSection.ship", ["profilePictureUrl", "onSelectLocale(", "onSubmit="]),
    ("components/Sidebar.ship", ["CHAT", "chatSessions", "onNewChat", "onOpenChat"]),
    ("components/panels/ChatPanel.ship", ["<Conversation", "onNewChat", "onOpenChat", "onArchiveChat"]),
    ("components/chat/Conversation.ship", ["readHistory(", "httpPostEvents(", "text_delta", "onSubmit="]),
    ("index.ship", ["<WorkspaceView", "restoreDesktop("]),
    ("state/Workspace.ship", ["initI18n(", "loadSavedOrgId("]),
    ("components/settings/actions/Profile.ship", ["setUiLocale("]),
    ("routes/Outlet.ship", ['matchPath("/dashboard/:dashboardId"', 'matchPath("/chat"', 'matchPath("/costs"']),
    ("../../ui-core/src/settings.ship", ['"/audit-logs"', '"/change-freezes"', '"/workflow-approvals"', '"/twilio"', '"/agent-registrations"', '"/currency"']),
    ("../../ui-core/src/settings-api.ship", ['"/alert-rules"', '"/event-subscriptions"', '"/push/preferences"']),
    ("components/settings/AgentsSection.ship", ['"/agent-links"', '"/agent-registrations"', 'credentialAction(']),
]


def main():
    failures = list(registry_errors())
    for rel, required in CHECKS:
        path = SHIP_UI / rel
        if not path.is_file():
            failures.append(f"Missing module {rel}")
            continue
        source = path.read_text()
        missing = [token for token in required if token not in source]
        if missing:
            failures.append(f"{rel} missing {missing}")
    if failures:
        raise SystemExit("\\n".join(failures))
    print(f"Desktop registries and {len(CHECKS)} Ship module checks passed.")


if __name__ == "__main__":
    main()
