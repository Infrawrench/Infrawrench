import { useGT } from "gt-react";
import { useNavigate } from "@tanstack/react-router";
import {
  AccessReviewIcon,
  BackupsIcon,
  CalendarIcon,
  ChangesIcon,
  CiIcon,
  GitIcon,
  ComplianceIcon,
  DeliveryIcon,
  DomainsIcon,
  EnvironmentDiffIcon,
  EnvironmentsIcon,
  EnvFilesIcon,
  ExpiryIcon,
  FanoutIcon,
  GraphIcon,
  IacIcon,
  IncidentsIcon,
  JitAccessIcon,
  OffboardingIcon,
  LogsIcon,
  MetricAlertIcon,
  PostureIcon,
  QuantumIcon,
  PriceCatalogIcon,
  ProbesIcon,
  HeartbeatsIcon,
  QueryMonitorIcon,
  QuotasIcon,
  RunbookIcon,
  ServicesIcon,
  SlosIcon,
  StatusPagesIcon,
  VulnerabilitiesIcon,
  WallboardIcon,
  useUIStore,
  withoutDisabledProducts,
  type SidebarToolDef,
} from "@infrawrench/ui";
import { WorkflowIcon } from "@infrawrench/ui/workflows";
import { CostsIcon } from "@infrawrench/ui/cost";
import { CostReportsIcon } from "@infrawrench/ui/cost-reports";
import { ResourceReportsIcon } from "@infrawrench/ui/resource-reports";
import { MigrationEstimatesIcon } from "@infrawrench/ui/migration-estimates/MigrationEstimatesIcon";
import { HostingIcon } from "@infrawrench/ui/hosting/icons";
import { CostCanvasesIcon } from "@infrawrench/ui/cost-canvases";
import { KubernetesEfficiencyIcon } from "@infrawrench/ui/k8s-efficiency";
import { InvoicesIcon } from "@infrawrench/ui/invoices";
import {
  accessReviewTabTarget,
  agentsTabTarget,
  backupsTabTarget,
  calendarTabTarget,
  complianceTabTarget,
  costCanvasesTabTarget,
  costReportsTabTarget,
  costsTabTarget,
  dnsTabTarget,
  environmentDiffTabTarget,
  environmentsTabTarget,
  envFilesTabTarget,
  graphTabTarget,
  iacTabTarget,
  invoicesTabTarget,
  jitAccessTabTarget,
  offboardingTabTarget,
  k8sEfficiencyTabTarget,
  migrationEstimatesTabTarget,
  logsTabTarget,
  queryMonitorsTabTarget,
  resourceReportsTabTarget,
  runbooksTabTarget,
  vulnerabilitiesTabTarget,
  wallboardTabTarget,
  workflowsTabTarget,
  navigateToWorkspaceTarget,
  settingsTabTarget,
} from "./workspace-tabs";
import { openExternalUrl } from "./app-shell";
import { useDisabledProducts } from "./disabled-products";
import { useGitForgeLink } from "./git-forge";

/**
 * The org-level tools, one entry per sidebar tile. One list feeds both the
 * sidebar's Apps tree, spotlight and the Home tab, which groups the same entries
 * into products (`PRODUCTS` in `@infrawrench/ui`) by their `key`; a tool
 * added here shows in the launcher at once and on Home once a product claims
 * its key.
 */
export function useOrgTools(): SidebarToolDef[] {
  const gt = useGT();
  const navigate = useNavigate();
  const activeCloudOrgId = useUIStore((s) => s.activeCloudOrgId);
  const disabledProducts = useDisabledProducts();
  const gitForge = useGitForgeLink();

  // Costs and Changes have no local half (spend is collected server-side,
  // change events are recorded by the cloud poller) so the tool count differs
  // between local and org mode; every surface lists whatever it gets.
  const navTools: SidebarToolDef[] = [
    {
      key: "agents",
      label: gt("Agents"),
      icon: <span className="font-mono text-[11px]">&gt;_</span>,
      onClick: () =>
        void navigateToWorkspaceTarget(navigate, agentsTabTarget(), { label: gt("Agents") }),
    },
    {
      key: "workflows",
      label: gt("Workflows"),
      icon: <WorkflowIcon />,
      onClick: () =>
        void navigateToWorkspaceTarget(navigate, workflowsTabTarget(), { label: gt("Workflows") }),
    },
    ...(activeCloudOrgId
      ? [
          {
            key: "costs",
            label: gt("Costs"),
            icon: <CostsIcon />,
            onClick: () =>
              void navigateToWorkspaceTarget(navigate, costsTabTarget(), { label: gt("Costs") }),
          },
          // Cloud-only for the same reason as Costs: a report is an org row
          // over server-collected spend, so local mode has nothing to save or
          // draw. A workspace tab, like Costs.
          {
            key: "cost-reports",
            label: gt("Reports"),
            icon: <CostReportsIcon />,
            onClick: () =>
              void navigateToWorkspaceTarget(navigate, costReportsTabTarget(), {
                label: gt("Reports"),
              }),
          },
          // Cloud-only like Reports: the rows join the cloud's synced inventory
          // with its cost store.
          {
            key: "resource-reports",
            label: gt("Resource reports"),
            icon: <ResourceReportsIcon />,
            onClick: () =>
              void navigateToWorkspaceTarget(navigate, resourceReportsTabTarget(), {
                label: gt("Resource reports"),
              }),
          },
          // Cloud-only: canvases are built by the cloud chat agent over
          // server-collected spend.
          {
            key: "cost-canvases",
            label: gt("Canvases"),
            icon: <CostCanvasesIcon />,
            onClick: () =>
              void navigateToWorkspaceTarget(navigate, costCanvasesTabTarget(), {
                label: gt("Canvases"),
              }),
          },
          // Cloud-only: the report reads server-collected Kubernetes cost.
          {
            key: "k8s-efficiency",
            label: gt("Kubernetes efficiency"),
            icon: <KubernetesEfficiencyIcon />,
            onClick: () =>
              void navigateToWorkspaceTarget(navigate, k8sEfficiencyTabTarget(), {
                label: gt("Kubernetes efficiency"),
              }),
          },
          // Cloud-only for the same reason as Costs: an invoice bills for
          // spend collected server-side, so local mode has neither the
          // customers nor the data. A workspace tab, like Costs and Reports.
          {
            key: "invoices",
            label: gt("Invoices"),
            icon: <InvoicesIcon />,
            onClick: () =>
              void navigateToWorkspaceTarget(navigate, invoicesTabTarget(), {
                label: gt("Invoices"),
              }),
          },
          // Cloud-only for the same reason as Costs: rules are evaluated by
          // the cloud poller against the cloud metric store. Not a workspace
          // tab: same as web, a plain route.
          {
            key: "metric-alerts",
            label: gt("Alerts"),
            icon: <MetricAlertIcon />,
            onClick: () => void navigate({ to: "/metric-alerts" }),
          },
          // Cloud-only for the same reason as Costs: change events are recorded
          // by the cloud poller, and there is no poller in local-only mode.
          // Not a workspace tab: same as web, a plain route.
          {
            key: "changes",
            label: gt("Changes"),
            icon: <ChangesIcon />,
            onClick: () => void navigate({ to: "/changes" }),
          },
          // Cloud-only, unlike Posture next to it: the review joins the org's
          // resource-ownership records and the shared dismissal store, neither
          // of which local mode has, and answering "unowned" for every
          // principal would describe the desktop app rather than the clouds.
          // A workspace-tab kind, so the strip stays in sync with the panel.
          {
            key: "access-review",
            label: gt("Access review"),
            icon: <AccessReviewIcon />,
            onClick: () =>
              void navigateToWorkspaceTarget(navigate, accessReviewTabTarget(), {
                label: gt("Access review"),
              }),
          },
          // Cloud-only for the same reason: policies, approvers and the
          // expiry sweep live in the cloud.
          {
            key: "jit-access",
            label: gt("Just-in-time access"),
            icon: <JitAccessIcon />,
            onClick: () =>
              void navigateToWorkspaceTarget(navigate, jitAccessTabTarget(), {
                label: gt("Just-in-time access"),
              }),
          },
          // Cloud-only: the checklist, the seats and the ownership records it
          // lines up all live in the cloud.
          {
            key: "offboarding",
            label: gt("Offboarding"),
            icon: <OffboardingIcon />,
            onClick: () =>
              void navigateToWorkspaceTarget(
                navigate,
                useUIStore.getState().workspaceTabs.find((tab) => tab.target.kind === "offboarding")
                  ?.target ?? offboardingTabTarget(),
                { label: gt("Offboarding") },
              ),
          },
          // Cloud-only: reconciliation classifies the org's *synced*
          // inventory against an uploaded Terraform state, and local-only mode
          // has no synced inventory.
          {
            key: "iac",
            label: gt("IaC"),
            icon: <IacIcon />,
            onClick: () =>
              void navigateToWorkspaceTarget(navigate, iacTabTarget(), { label: gt("IaC") }),
          },
          // Cloud-only like Changes: probes run in the cloud poller through
          // the egress proxy, and results live in the cloud metric store.
          {
            key: "probes",
            label: gt("Probes"),
            icon: <ProbesIcon />,
            onClick: () => void navigate({ to: "/probes" }),
          },
          // Cloud-only like probes: pings land on the cloud app and the
          // deadline sweep runs in the cloud poller.
          {
            key: "heartbeats",
            label: gt("Heartbeats"),
            icon: <HeartbeatsIcon />,
            onClick: () => void navigate({ to: "/heartbeats" }),
          },
          // Cloud-only: an SLO is evaluated by the cloud poller over the cloud
          // metric store, the probes stance.
          {
            key: "slos",
            label: gt("SLOs"),
            icon: <SlosIcon />,
            onClick: () => void navigate({ to: "/slos" }),
          },
          // Cloud-only: membership and scores are resolved in the cloud, the
          // SLOs stance.
          {
            key: "services",
            label: gt("Services"),
            icon: <ServicesIcon />,
            onClick: () => void navigate({ to: "/services" }),
          },
          // Cloud-only: deploy events and incidents live in the cloud.
          {
            key: "delivery",
            label: gt("Delivery"),
            icon: <DeliveryIcon />,
            onClick: () => void navigate({ to: "/delivery" }),
          },
          // Cloud-only: runs come from the GitHub App's webhooks.
          {
            key: "ci",
            label: gt("CI"),
            icon: <CiIcon />,
            onClick: () => void navigate({ to: "/ci", search: {} }),
          },
          // Cloud-only: projects are deployed by the cloud's control plane.
          {
            key: "hosting",
            label: gt("Hosting"),
            icon: <HostingIcon />,
            onClick: () => void navigate({ to: "/hosting" }),
          },
          // git.infrawrench.com is its own site, so this is a link out, not a
          // tab: the organisation's namespace in the browser, or Settings >
          // Git to claim one. Left out for someone without `git:read`.
          ...(gitForge.status === "unavailable"
            ? []
            : [
                {
                  key: "git",
                  label: gt("Git"),
                  beta: true,
                  icon: <GitIcon />,
                  onClick: () => {
                    if (gitForge.status === "ready" && gitForge.url) {
                      void openExternalUrl(gitForge.url);
                      return;
                    }
                    void navigateToWorkspaceTarget(navigate, settingsTabTarget("git"), {
                      label: gt("Settings"),
                    });
                  },
                },
              ]),
          {
            key: "status-pages",
            label: gt("Status pages"),
            icon: <StatusPagesIcon />,
            onClick: () => void navigate({ to: "/status-pages" }),
          },
          // Cloud-only, and with no local half at all: a quota reading is a
          // live credentialed provider call on a schedule only the poller
          // runs, and the trend needs history only the cloud stores.
          {
            key: "quotas",
            label: gt("Quotas"),
            icon: <QuotasIcon />,
            onClick: () => void navigate({ to: "/quotas" }),
          },
          {
            key: "price-catalog",
            label: gt("Price catalog"),
            icon: <PriceCatalogIcon />,
            onClick: () => void navigate({ to: "/price-catalog" }),
          },
          // Cloud-only: the current side is the cloud's billed spend, and the
          // target is priced with the org's accounts.
          {
            key: "migration-estimates",
            label: gt("Migration estimates"),
            icon: <MigrationEstimatesIcon />,
            onClick: () =>
              void navigateToWorkspaceTarget(navigate, migrationEstimatesTabTarget(), {
                label: gt("Migration estimates"),
              }),
          },
          // Cloud-only for the same reason as Probes: an incident is
          // org-scoped and declaring one composes cloud features.
          {
            key: "incidents",
            label: gt("Incidents"),
            icon: <IncidentsIcon />,
            onClick: () => void navigate({ to: "/incidents" }),
          },
          // Cloud-only: an ephemeral environment is created against org
          // accounts, recorded in org tables and torn down by the cloud lease
          // pass. There is no local half to render.
          {
            key: "environments",
            label: gt("Environments"),
            icon: <EnvironmentsIcon />,
            onClick: () =>
              void navigateToWorkspaceTarget(navigate, environmentsTabTarget(), {
                label: gt("Environments"),
              }),
          },
          // Cloud-only: references resolve against the org's synced
          // resources and secrets, and the file is read from and committed
          // to GitHub through the org's GitHub App.
          {
            key: "env-files",
            label: gt("Environment files"),
            icon: <EnvFilesIcon />,
            onClick: () =>
              void navigateToWorkspaceTarget(navigate, envFilesTabTarget(), {
                label: gt("Environment files"),
              }),
          },
        ]
      : []),
    // Graph has a local half (output references live in the local SQLite)
    // so unlike Costs the tile shows in both modes.
    {
      key: "graph",
      label: gt("Graph"),
      icon: <GraphIcon />,
      onClick: () =>
        void navigateToWorkspaceTarget(navigate, graphTabTarget(), { label: gt("Graph") }),
    },
    // Expiring also has a local half: the feed is computed from stored state
    // and the locally loaded plugins' expiry declarations. Not a workspace
    // tab: same as web and Changes, a plain route.
    {
      key: "expiring",
      label: gt("Expiring"),
      icon: <ExpiryIcon />,
      onClick: () => void navigate({ to: "/expiring" }),
    },
    // Posture also has a local half: findings are computed from stored state
    // and the locally loaded plugins' posture declarations. A plain route,
    // same as Expiring.
    {
      key: "posture",
      label: gt("Posture"),
      icon: <PostureIcon />,
      onClick: () => void navigate({ to: "/posture" }),
    },
    // Quantum readiness has a local half too: the infrastructure inventory is
    // computed from stored state and the plugins' `crypto` flags. Endpoints,
    // settings and the forge link are cloud only and the panel leaves them out.
    {
      key: "crypto",
      label: gt("Quantum readiness"),
      icon: <QuantumIcon />,
      onClick: () => void navigate({ to: "/crypto" }),
    },
    // Vulnerabilities is cloud only (the poller collects scanner findings)
    // but shows in both modes like Backups, so local mode gets the panel's
    // explanation rather than a missing tile. A workspace-tab kind.
    {
      key: "vulnerabilities",
      label: gt("Vulnerabilities"),
      icon: <VulnerabilitiesIcon />,
      onClick: () =>
        void navigateToWorkspaceTarget(navigate, vulnerabilitiesTabTarget(), {
          label: gt("Vulnerabilities"),
        }),
    },
    // Compliance is cloud only (its evidence is org state: the audit log,
    // access decisions, scanner findings) but shows in both modes like
    // Vulnerabilities. A workspace-tab kind that remembers its framework, so
    // the tile returns to the open tab's framework rather than resetting it.
    {
      key: "compliance",
      label: gt("Compliance"),
      icon: <ComplianceIcon />,
      onClick: () =>
        void navigateToWorkspaceTarget(
          navigate,
          useUIStore.getState().workspaceTabs.find((tab) => tab.target.kind === "compliance")
            ?.target ?? complianceTabTarget(),
          { label: gt("Compliance") },
        ),
    },
    // Backups is cloud only: the coverage could be computed locally, but the
    // recovery objectives it is judged against are org state with nowhere to
    // live in a single-machine workspace. A workspace-tab kind so the strip
    // stays in sync with the active panel.
    {
      key: "backups",
      label: gt("Backups"),
      icon: <BackupsIcon />,
      onClick: () =>
        void navigateToWorkspaceTarget(navigate, backupsTabTarget(), { label: gt("Backups") }),
    },
    // The wallboard is cloud only: three of its four sources (incidents, query
    // monitors, sync paging) are org state.
    {
      key: "wallboard",
      label: gt("Wallboard"),
      icon: <WallboardIcon />,
      onClick: () =>
        void navigateToWorkspaceTarget(navigate, wallboardTabTarget(), { label: gt("Wallboard") }),
    },
    // The operations calendar is cloud only for the same reason Backups is:
    // five of its six sources are org state.
    {
      key: "calendar",
      label: gt("Calendar"),
      icon: <CalendarIcon />,
      onClick: () =>
        void navigateToWorkspaceTarget(navigate, calendarTabTarget(), { label: gt("Calendar") }),
    },
    // Runbooks are cloud only: a procedure is a shared document and a run is a
    // record of who did what, so both are org state.
    {
      key: "runbooks",
      label: gt("Runbooks"),
      icon: <RunbookIcon />,
      onClick: () =>
        void navigateToWorkspaceTarget(navigate, runbooksTabTarget(), { label: gt("Runbooks") }),
    },
    // Query monitors are cloud only: the schedule is run by the poller, so a
    // monitor that only existed on one laptop would only run while that laptop
    // was open, which is the opposite of what a monitor is for.
    {
      key: "query-monitors",
      label: gt("Query monitors"),
      icon: <QueryMonitorIcon />,
      onClick: () =>
        void navigateToWorkspaceTarget(navigate, queryMonitorsTabTarget(), {
          label: gt("Query monitors"),
        }),
    },
    // Domains also has a local half: the inventory is computed from stored
    // state and the locally loaded plugins' DNS declarations. A workspace-tab
    // kind (same as Logs), so the strip stays in sync with the active panel.
    {
      key: "dns",
      label: gt("Domains"),
      icon: <DomainsIcon />,
      onClick: () =>
        void navigateToWorkspaceTarget(navigate, dnsTabTarget(), { label: gt("Domains") }),
    },
    // Env diff also has a local half: local mode enumerates both accounts
    // through the plugin, since the local workspace has no synced store to
    // read. Workspace-tab kind so a/b selection survives restart.
    {
      key: "environment-diff",
      label: gt("Env diff"),
      icon: <EnvironmentDiffIcon />,
      onClick: () =>
        void navigateToWorkspaceTarget(navigate, environmentDiffTabTarget(), {
          label: gt("Env diff"),
        }),
    },
    // Fan-out SSH has a local half (local SSH accounts exec through the
    // machine's own ssh machinery) so, like Graph, it shows in both modes.
    // A plain route, same as web.
    {
      key: "ssh-fanout",
      label: gt("Fan-out"),
      icon: <FanoutIcon />,
      onClick: () => void navigate({ to: "/ssh-fanout" }),
    },
    // Logs also has a local half (the in-renderer plugin clients fetch tails
    // directly) so like Graph the tile shows in both modes (saved queries
    // and alerting are the cloud-only part, hidden by the panel locally).
    {
      key: "logs",
      label: gt("Logs"),
      icon: <LogsIcon />,
      onClick: () =>
        void navigateToWorkspaceTarget(navigate, logsTabTarget(), { label: gt("Logs") }),
    },
  ];
  // Apps the organization has turned off take their tools with them, which
  // is what removes them from the Apps tree, Recent, the launcher and Home.
  // Local mode has no organization, so nothing is off.
  return withoutDisabledProducts(navTools, disabledProducts);
}
