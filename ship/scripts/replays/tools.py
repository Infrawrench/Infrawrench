"""Seed and replay each signed-in tool through its own fixture."""

import json


def replay(scene):
    def tool_snapshot(key):
        scene.save(key)
        records=scene.tmp/"requests.jsonl"
        entries=[json.loads(row) for row in records.read_text().splitlines()] if records.is_file() else []
        words=json.loads((scene.tmp/"rendered.json").read_text())
        assert words, f"No labels rendered on {key}"
        if key.startswith(("org-tool-cost-canvases", "org-tool-cost-reports", "org-tool-k8s-efficiency", "org-tool-invoices", "org-tool-price-catalog")):
            assert not any("Could not complete the request." in word for word in words), (
                f"Unexpected missing response on {key}", entries[-6:]
            )
        location=(scene.tmp/"route.txt").read_text()
        (scene.out/(key+".ship.json")).write_text(json.dumps({"route":location,"requests":entries,"labels":words},indent=2))
        return location, words
    if scene.name == "org-tool-wallboard":
        from wallboard_fixture import at
        at(scene.command,0)
    if scene.name == "org-tool-k8s-efficiency":
        scene.wait_ready("EfficiencyList::view")
    if scene.name == "org-tool-cost-canvases":
        scene.wait_ready("CanvasList::view")
    if scene.name == "org-tool-cost-reports":
        scene.wait_ready("CostReportsPanel::view")
    if scene.name == "org-tool-resource-reports":
        scene.wait_ready("ReportList::view")
    if scene.name == "org-tool-migration-estimates":
        scene.wait_ready("EstimateList::view")
        scene.wait_ready("EstimateList::choices")
    if scene.name == "org-tool-services":
        scene.wait_ready("ServiceList::view")
    if scene.name == "org-tool-ssh-fanout":
        scene.wait_ready("SshFanoutPanel::view")
        scene.wait_ready("SshFanoutPanel::keys")
        scene.wait_ready("CommandBar::snippets")
    if scene.name == "org-tool-graph":
        scene.wait_ready("GraphPanel::view")
    if scene.name in ("org-tool-resource-options","org-tool-resource-job"):
        scene.wait_ready("ResourceDetailView::view")
        scene.command("settle")
    if scene.name == "org-tool-resource":
        scene.wait_ready("ResourceDetailView::view")
        scene.wait_ready("ResourceDetailView::relationships")
        scene.wait_ready("MetricChart::plot")
        scene.command("settle")
    if scene.name in ("org-tool-widgets","org-tool-spend","org-tool-cards"):
        if scene.name == "org-tool-spend":
            scene.wait_ready("CostGraphCard::result")
            scene.wait_ready("BudgetDisplay::info")
        scene.wait_ready("InteractivePlot::plot")
        scene.command("settle")
    if scene.name == "org-tool-invoices":
        scene.wait_ready("InvoicesPanel::view", 8)
    if scene.name == "org-tool-price-catalog":
        scene.wait_ready("PriceCatalogPanel::results", 8)
    if scene.name == "org-tool-heartbeats":
        scene.wait_ready("MonitorsPanel::list", 8)
    if scene.name == "org-tool-incidents":
        scene.wait_ready("IncidentList::list", 8)
        scene.wait_ready("IncidentList::pager", 8)
    if scene.name == "org-tool-probes":
        scene.wait_ready("MonitorsPanel::list", 8)
    if scene.name == "org-tool-status-pages":
        scene.wait_ready("StatusPagesPanel::view", 8)
    if scene.name == "org-tool-metric-alerts":
        scene.wait_ready("MetricAlertsPanel::view", 8)
    if scene.name == "org-tool-slos":
        scene.wait_ready("SlosPanel::view", 8)
    if scene.name == "org-tool-query-monitors":
        scene.wait_ready("QueryMonitorsPanel::view", 8)
    if scene.name == "org-tool-wallboard":
        scene.wait_ready("WallboardPanel::data", 8)
    if scene.name == "org-tool-logs":
        scene.wait_ready("LogWorkspace::catalog", 8)
        scene.wait_ready("LogWorkspace::saved", 8)
    if scene.name == "org-tool-runbooks":
        scene.wait_ready("RunbooksPanel::view", 8)
    if scene.name == "org-tool-calendar":
        scene.wait_ready("CalendarPanel::view", 8)
        scene.wait_ready("CalendarPanel::feeds", 8)
    if scene.name == "org-tool-changes":
        scene.wait_ready("ChangesPanel::view", 8)
        scene.wait_ready("ChangesPanel::impacts", 8)
    if scene.name == "org-tool-moment":
        scene.wait_ready("ChangesPanel::view", 8)
        scene.wait_ready("ChangesPanel::impacts", 8)
        scene.command("click,1173,185")
        scene.wait_ready("MomentPanel::view", 8)
        scene.command("input,moment-at,2026-12-15T10:00")
        scene.wait_ready("MomentPanel::view", 8)
    if scene.name == "org-tool-iac":
        scene.wait_ready("IacPanel::view", 8)
    if scene.name == "org-tool-quotas":
        scene.wait_ready("QuotasPanel::view", 8)
        scene.wait_ready("Runway::view", 8)
    if scene.name == "org-tool-dns":
        scene.wait_ready("DnsPanel::view", 8)
    if scene.name in ("org-tool-posture", "org-tool-issues"):
        scene.wait_ready("PosturePanel::view", 8)
        scene.wait_ready("Leaks::view", 8)
    if scene.name == "org-tool-expiring":
        scene.wait_ready("ExpiringPanel::view", 8)
    if scene.name == "org-tool-vulnerabilities":
        scene.wait_ready("VulnerabilitiesPanel::view", 8)
        scene.wait_ready("VulnerabilitiesPanel::settings", 8)
    if scene.name == "org-tool-compliance":
        scene.wait_ready("CompliancePanel::view", 8)
        scene.wait_ready("Schedules::view", 8)
    if scene.name == "org-tool-access-review":
        scene.wait_ready("AccessReviewPanel::view", 8)
    if scene.name == "org-tool-jit-access":
        scene.wait_ready("JitAccessPanel::view", 8)
    if scene.name == "org-tool-offboarding":
        scene.wait_ready("OffboardingPanel::view", 8)
    if scene.name == "org-tool-backups":
        scene.wait_ready("BackupsPanel::view", 8)
    if scene.name == "org-tool-delivery":
        scene.wait_ready("DeliveryMetricsPanel::view", 8)
        scene.wait_ready("History::records", 8)
        scene.wait_ready("MetricChart::plot", 8)
    if scene.name == "org-tool-environment-diff":
        scene.wait_ready("EnvDiffPanel::accounts", 8)
    if scene.name == "org-tool-environments":
        scene.wait_ready("EnvironmentsPanel::view", 8)
    if scene.name == "org-tool-env-files":
        scene.wait_ready("EnvFilesPanel::view", 8)
        scene.wait_ready("EnvFilesPanel::repos", 8)
    if scene.name == "org-tool-ci":
        scene.wait_ready("CiPanel::list", 8)
        scene.wait_ready("Values::values", 8)
        scene.wait_ready("Access::view", 8)
        scene.wait_ready("Pipelines::manual", 8)
        scene.wait_ready("Pipelines::schedules", 8)
        scene.wait_ready("Caches::data", 8)
    if scene.name == "org-tool-agents":
        scene.wait_ready("AgentsPanel::data", 8)
    if scene.name == "org-tool-account":
        scene.wait_ready("AccountDetailView::model", 8)
    tool_snapshot(scene.name)
    if scene.name == "org-tool-issues":
        from issues_fixture import replay
        replay(scene.command, tool_snapshot, scene.tmp / "controls.json", scene.wait_ready)
    if scene.name == "org-tool-account":
        from account_fixture import replay
        replay(scene.command, tool_snapshot, scene.wait_ready, scene.click_button)
    if scene.name == "org-tool-agents":
        from agents_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-ci":
        from ci_fixture import replay
        replay(scene.command, tool_snapshot, scene.wait_ready, scene.click_button)
    if scene.name == "org-tool-env-files":
        from env_files_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-environments":
        from environments_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-environment-diff":
        from environment_diff_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-delivery":
        from delivery_fixture import replay
        replay(scene.command, tool_snapshot, scene.wait_ready, scene.click_button)
    if scene.name == "org-tool-backups":
        from backups_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-offboarding":
        from offboarding_fixture import replay
        replay(scene.command, tool_snapshot, scene.wait_ready, scene.click_button)
    if scene.name == "org-tool-jit-access":
        from jit_access_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-access-review":
        from access_review_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-compliance":
        from compliance_fixture import replay
        replay(scene.command, tool_snapshot, scene.wait_ready, scene.click_button)
    if scene.name == "org-tool-vulnerabilities":
        from vulnerabilities_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-expiring":
        from expiring_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-posture":
        from posture_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-dns":
        from dns_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-quotas":
        from quotas_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-iac":
        from iac_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-moment":
        from moment_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-changes":
        from changes_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-calendar":
        from calendar_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-runbooks":
        from runbooks_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-logs":
        from logs_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-wallboard":
        from wallboard_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-query-monitors":
        from query_monitors_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-slos":
        from slos_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-metric-alerts":
        from metric_alerts_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-status-pages":
        from status_pages_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-probes":
        from probes_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-incidents":
        from incidents_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-heartbeats":
        from heartbeats_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-price-catalog":
        from catalog_fixture import replay
        replay(scene.command, tool_snapshot, scene.wait_ready)
    if scene.name == "org-tool-invoices":
        from invoices_fixture import replay
        replay(scene.command, tool_snapshot, scene.wait_ready)
    if scene.name == "org-tool-cards":
        from cards_fixture import replay
        replay(scene.command, tool_snapshot, scene.wait_ready)
    if scene.name == "org-tool-spend":
        from spend_fixture import replay
        replay(scene.command, tool_snapshot, scene.wait_ready, scene.tmp)
    if scene.name == "org-tool-widgets":
        from widgets_fixture import replay
        replay(scene.command,tool_snapshot,scene.wait_ready)
    if scene.name == "org-tool-k8s-efficiency":
        from efficiency_fixture import replay
        replay(scene.command, tool_snapshot, scene.wait_ready)
    if scene.name == "org-tool-cost-canvases":
        from canvas_fixture import replay
        replay(scene.command, tool_snapshot, scene.wait_ready, scene.out)
    if scene.name == "org-tool-cost-reports":
        from cost_reports_fixture import replay
        replay(scene.command, tool_snapshot, scene.wait_ready)
    if scene.name == "org-tool-resource-reports":
        from reports_fixture import replay
        replay(scene.command, tool_snapshot, scene.wait_ready, scene.click_button)
    if scene.name == "org-tool-migration-estimates":
        from migration_fixture import replay
        replay(scene.command, tool_snapshot, scene.wait_ready)
    if scene.name == "org-tool-services":
        from services_fixture import replay
        replay(scene.command, tool_snapshot, scene.wait_ready, scene.click_button)
    if scene.name == "org-tool-ssh-fanout":
        from fanout_fixture import replay
        replay(scene.command, tool_snapshot, scene.wait_ready)
    if scene.name in ("org-tool-resource-options","org-tool-resource-job"):
        from resource_options import replay
        replay(scene.name,scene.command,tool_snapshot)
    if scene.name == "org-tool-resource":
        from resource_fixture import replay
        replay(scene.command,tool_snapshot)
    if scene.name == "org-tool-graph":
        from graph_fixture import replay
        replay(scene.command,tool_snapshot)
