import { useNavigate } from "@tanstack/react-router";
import { DashboardDefaultMenu, IssueIndicator, ShareDialog, StarButton } from "@infrawrench/ui";
import { createWebDashboardDefaultClient } from "../lib/dashboard-default-client";
import { createWebSharingClient } from "../lib/cost-client";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useGT } from "gt-react";
import {
  DroppableDashboardArea,
  DashboardGridCard,
  DASHBOARD_GRID_STYLE,
  useDashboardGridColumns,
  KpiWidgetCard,
  KpiWidgetConfigModal,
  TextWidgetCard,
  TextWidgetConfigModal,
  SortableContext,
  rectSortingStrategy,
  SparklineChart,
  cardOrderIndex,
  dashboardCardId,
  moveDashboardCard,
  orderDashboardCards,
  useUIStore,
  useDataString,
  type DashboardCardKind,
  formatErrorMessage,
  ShowcaseLines,
  toast,
  DashboardAddMenu,
  DashboardExportActions,
  CloseIcon,
  ResourceTypeIcon,
} from "@infrawrench/ui";
import {
  buildResourceShowcase,
  omitLiveShowcaseStats,
  type ProbeStatus,
  type ShowcaseField,
} from "@infrawrench/plugin-base";
import { WorkflowDashboardCard, type WorkflowDashboardCardData } from "@infrawrench/ui/workflows";
import {
  BudgetConfigModal,
  BudgetPickerModal,
  BudgetWidgetCard,
  CostCollectionNotice,
  CostGraphCard,
  CostGraphConfigModal,
  DEFAULT_BUDGET_INPUT,
  budgetWithStatusToInput,
  DEFAULT_COST_GRAPH_CONFIG,
  RealizedSavingsCard,
  RealizedSavingsWidgetConfigModal,
  type BudgetInput,
  type BudgetWithStatus,
  type CostAccountStatus,
  type CostApi,
  type CostGraphConfig,
  type DashboardWidget,
} from "@infrawrench/ui/cost";
import {
  CostReportPickerModal,
  CostReportWidgetCard,
  type CostReport,
  type CostReportWidgetConfig,
} from "@infrawrench/ui/cost-reports";
import { CostCanvasWidgetCard } from "@infrawrench/ui/cost-canvases";
import type { CostCanvasWidgetConfig } from "@infrawrench/client-core";
import { createWebCostCanvasesClient } from "@/lib/cost-canvases-client";
import {
  CustomGraphCard,
  CustomGraphEditorModal,
  CustomGraphPickerModal,
  type CustomGraphCheckResult,
  type CustomGraphDetail,
  type CustomGraphRenderRequest,
  type CustomGraphRenderResult,
  type CustomGraphSummary,
  type CustomGraphWidgetConfig,
  type CustomGraphsClient,
  useStableGT,
} from "@infrawrench/ui";
import {
  DEFAULT_KPI_WIDGET_CONFIG,
  DEFAULT_REALIZED_SAVINGS_WIDGET_CONFIG,
  DEFAULT_TEXT_WIDGET_CONFIG,
  type DashboardCardSize,
  type DashboardWidgetKind,
  type KpiWidgetConfig,
  type TextWidgetConfig,
  type DashboardPin,
  type DashboardWorkflowPin,
  type RealizedSavingsWidgetConfig,
} from "@infrawrench/client-core";
import { apiGet, apiPost, apiDelete, apiPatch, apiPut } from "@/lib/api";
import { createWebCostApi } from "@/lib/cost-client";
import { createWebDashboardExportClient } from "@/lib/dashboard-export-client";
import { usePermissions } from "@/auth/permissions-context";
import { useOrgId } from "@/lib/useOrgId";
import { SpotlightSearch } from "./SpotlightSearch";

/** A pinned workflow, with the run status narrowed to what the card renders. */
export interface WorkflowPin extends Omit<DashboardWorkflowPin, "lastStatus"> {
  lastStatus: "success" | "failure" | "running" | "pending" | null;
}

type PinnedResource = DashboardPin;

interface PinDetail {
  pinId: string;
  resourceId: string;
  gridX: number;
  gridY: number;
  gridW: number;
  gridH: number;
  displayName: string;
  pluginId: string;
  pluginLogoSvg: string;
  iconKey?: string;
  showcase?: ShowcaseField[];
  pluginDisplayName: string;
  resourceTypeId: string;
  accountId: string;
  fieldsJson: unknown;
  outputsJson: unknown;
  status: ProbeStatus;
}

/**
 * One card in the grid, whichever table it came from. Resource pins, workflow
 * pins, and widgets are dragged as a single sequence, so they have to be
 * merged into one list before rendering.
 */
type DashboardCard =
  | { kind: "resource"; id: string; gridX: number; pin: PinnedResource }
  | { kind: "workflow"; id: string; gridX: number; workflowPin: WorkflowPin }
  | { kind: "widget"; id: string; gridX: number; widget: DashboardWidget };

interface DashboardViewProps {
  dashboardId: string;
  dashboardName: string;
  isHome?: boolean | undefined;
  pins: PinnedResource[];
  workflowPins?: WorkflowPin[] | undefined;
  widgets?: DashboardWidget[] | undefined;
}

export function DashboardView({
  dashboardId,
  dashboardName: initialName,
  isHome = false,
  pins: initialPins,
  workflowPins: initialWorkflowPins,
  widgets: initialWidgets,
}: DashboardViewProps) {
  const gt = useGT();
  // For memos whose gt() calls are lazy: useGT()'s identity changes every
  // render, and a client rebuilt every render re-fires its consumers' effects.
  const lazyGt = useStableGT();
  const gtData = useDataString();
  const navigate = useNavigate();
  const orgId = useOrgId();
  const [pins, setPins] = useState(initialPins);
  const [workflowPins, setWorkflowPins] = useState<WorkflowPin[]>(initialWorkflowPins ?? []);
  const [widgets, setWidgets] = useState<DashboardWidget[]>(initialWidgets ?? []);
  const [spotlightMode, setSpotlightMode] = useState<"pin" | null>(null);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [costModal, setCostModal] = useState<{ widget: DashboardWidget | null } | null>(null);
  const [savingsModal, setSavingsModal] = useState<{ widget: DashboardWidget | null } | null>(null);
  const [kpiModal, setKpiModal] = useState<{ widget: DashboardWidget | null } | null>(null);
  const [textModal, setTextModal] = useState<{ widget: DashboardWidget | null } | null>(null);
  const grid = useDashboardGridColumns();
  const [budgetModal, setBudgetModal] = useState<{ widget: DashboardWidget | null } | null>(null);
  const [budgetPickerOpen, setBudgetPickerOpen] = useState(false);
  const [reportPickerOpen, setReportPickerOpen] = useState(false);
  const [graphPickerOpen, setGraphPickerOpen] = useState(false);
  const [graphEditorId, setGraphEditorId] = useState<string | null>(null);
  const [graphReload, setGraphReload] = useState(0);
  const [budgets, setBudgets] = useState<Map<string, BudgetWithStatus>>(new Map());
  const [reports, setReports] = useState<Map<string, CostReport>>(new Map());
  const [costStatus, setCostStatus] = useState<CostAccountStatus[]>([]);
  const [dashboardName, setDashboardName] = useState(initialName);
  const [editingName, setEditingName] = useState(false);
  const [sharingOpen, setSharingOpen] = useState(false);
  const sharingClient = useMemo(() => createWebSharingClient(orgId), [orgId]);

  const bumpDashboardPins = useUIStore((s) => s.bumpDashboardPins);

  useEffect(() => {
    setPins(initialPins);
  }, [initialPins]);

  useEffect(() => {
    setWorkflowPins(initialWorkflowPins ?? []);
  }, [initialWorkflowPins]);

  useEffect(() => {
    setWidgets(initialWidgets ?? []);
  }, [initialWidgets]);

  const cards = useMemo(
    () =>
      orderDashboardCards<DashboardCard>([
        ...pins.map((pin) => ({
          kind: "resource" as const,
          id: pin.resourceId,
          gridX: pin.gridX,
          pin,
        })),
        ...workflowPins.map((workflowPin) => ({
          kind: "workflow" as const,
          id: workflowPin.workflowId,
          gridX: workflowPin.gridX,
          workflowPin,
        })),
        ...widgets.map((widget) => ({
          kind: "widget" as const,
          id: widget.id,
          gridX: widget.gridX,
          widget,
        })),
      ]),
    [pins, workflowPins, widgets],
  );
  // The reorder listener is registered once; a ref keeps it off the card list
  // without going stale.
  const cardsRef = useRef(cards);
  cardsRef.current = cards;

  // The same client the Costs panel and the Cost reports page build on, not a
  // subset: the graph editor's scenario, saved-filter and unit-cost pickers
  // render only when their loader is present, so a hand-rolled literal here
  // takes them away from every cost card opened on a dashboard.
  const costApi: CostApi = useMemo(() => createWebCostApi(orgId), [orgId]);
  const canvasClient = useMemo(() => createWebCostCanvasesClient(orgId), [orgId]);

  // PDF export and scheduled delivery. Managing schedules is
  // `org:settings:write`; without it the dialog lists them read-only.
  const { has } = usePermissions();
  const canManageDelivery = has("org:settings:write");
  const exportClient = useMemo(
    () => createWebDashboardExportClient(orgId, canManageDelivery),
    [orgId, canManageDelivery],
  );
  const defaultClient = useMemo(() => createWebDashboardDefaultClient(orgId), [orgId]);

  const customGraphsClient: CustomGraphsClient = useMemo(
    () => ({
      list: () => apiGet<CustomGraphSummary[]>(`/api/org/${orgId}/custom-graphs`),
      get: (graphId: string) =>
        apiGet<CustomGraphDetail>(`/api/org/${orgId}/custom-graphs/${graphId}`),
      render: (graphId: string, request: CustomGraphRenderRequest) =>
        apiPost<CustomGraphRenderResult>(
          `/api/org/${orgId}/custom-graphs/${graphId}/render`,
          request,
        ),
      create: (body) => apiPost<CustomGraphDetail>(`/api/org/${orgId}/custom-graphs`, body),
      update: (graphId, body) =>
        apiPut<CustomGraphDetail>(`/api/org/${orgId}/custom-graphs/${graphId}`, body),
      remove: async (graphId) => {
        await apiDelete(`/api/org/${orgId}/custom-graphs/${graphId}`);
      },
      check: (source) =>
        apiPost<CustomGraphCheckResult>(`/api/org/${orgId}/custom-graphs/check`, { source }),
      // Plain text, so it skips the JSON-parsing apiFetch helpers.
      typings: async () => {
        const res = await fetch(`/api/org/${orgId}/custom-graphs/typings`, {
          credentials: "include",
        });
        if (!res.ok) throw new Error(lazyGt("Failed to load graph typings"));
        return res.text();
      },
    }),
    [orgId, lazyGt],
  );

  const refetchBudgets = useCallback(async () => {
    try {
      const rows = await apiGet<BudgetWithStatus[]>(`/api/org/${orgId}/budgets`);
      setBudgets(new Map(rows.map((b) => [b.id, b])));
    } catch (e) {
      // Budget cards render blank without their row, so a swallow here looks
      // exactly like "this budget has no data".
      toast.error(gt("Couldn't load budgets"), {
        description: e instanceof Error ? e.message : String(e),
      });
    }
  }, [orgId]);

  const hasBudgetWidgets = widgets.some((w) => w.kind === "budget");
  useEffect(() => {
    if (hasBudgetWidgets) void refetchBudgets();
  }, [hasBudgetWidgets, refetchBudgets]);

  // Cost-report cards store only a reportId, so the dashboard resolves them the
  // way it resolves budgets: one list fetch, not one fetch per card.
  const loadAllReports = useCallback(
    () => apiGet<CostReport[]>(`/api/org/${orgId}/cost-reports`),
    [orgId],
  );

  const refetchReports = useCallback(async () => {
    try {
      setReports(new Map((await loadAllReports()).map((r) => [r.id, r])));
    } catch (e) {
      // A report card with no row renders as "unavailable", which is
      // indistinguishable from the report actually being gone, so say so.
      toast.error(gt("Couldn't load cost reports"), {
        description: e instanceof Error ? e.message : String(e),
      });
    }
  }, [loadAllReports]);

  const hasReportWidgets = widgets.some((w) => w.kind === "cost_report");
  useEffect(() => {
    if (hasReportWidgets) void refetchReports();
  }, [hasReportWidgets, refetchReports]);

  // Any cost surface on the dashboard is only as good as the collection
  // behind it, so pull the per-account state once and let the notice decide
  // whether there is anything worth saying.
  const hasCostWidgets = widgets.some(
    (w) =>
      w.kind === "cost_graph" ||
      w.kind === "cost_report" ||
      w.kind === "budget" ||
      w.kind === "cost_canvas" ||
      w.kind === "kpi",
  );
  useEffect(() => {
    if (!hasCostWidgets) return;
    let cancelled = false;
    costApi
      .loadCostStatus()
      .then((rows) => {
        if (!cancelled) setCostStatus(rows);
      })
      .catch(() => {
        /* the notice is advisory: a failed status fetch stays silent */
      });
    return () => {
      cancelled = true;
    };
  }, [hasCostWidgets, costApi]);

  async function handleRemoveWidget(widgetId: string) {
    try {
      await apiDelete(`/api/org/${orgId}/dashboards/widgets/${widgetId}`);
      setWidgets((prev) => prev.filter((w) => w.id !== widgetId));
    } catch (e) {
      toast.error(gt("Couldn't remove widget"), {
        description: e instanceof Error ? e.message : String(e),
      });
    }
  }

  async function saveCostWidget(
    widget: DashboardWidget | null,
    title: string,
    config: CostGraphConfig,
  ) {
    if (widget) {
      const updated = await apiPatch<DashboardWidget>(
        `/api/org/${orgId}/dashboards/widgets/${widget.id}`,
        { title, config },
      );
      setWidgets((prev) => prev.map((w) => (w.id === widget.id ? { ...w, ...updated } : w)));
    } else {
      const created = await apiPost<DashboardWidget>(`/api/org/${orgId}/dashboards/widgets`, {
        dashboardId,
        kind: "cost_graph",
        title,
        config,
      });
      setWidgets((prev) => [...prev, created]);
    }
  }

  /** Create or update a widget whose config the dashboard owns outright (KPI, text). */
  async function saveOwnedWidget(
    kind: DashboardWidgetKind,
    widget: DashboardWidget | null,
    title: string,
    config: KpiWidgetConfig | TextWidgetConfig,
  ) {
    if (widget) {
      const updated = await apiPatch<DashboardWidget>(
        `/api/org/${orgId}/dashboards/widgets/${widget.id}`,
        { title, config },
      );
      setWidgets((prev) => prev.map((w) => (w.id === widget.id ? { ...w, ...updated } : w)));
    } else {
      const created = await apiPost<DashboardWidget>(`/api/org/${orgId}/dashboards/widgets`, {
        dashboardId,
        kind,
        title,
        config,
      });
      setWidgets((prev) => [...prev, created]);
    }
  }

  /** Persist a card's new span; the grid already shows it. */
  async function resizeWidget(widgetId: string, size: DashboardCardSize) {
    setWidgets((prev) =>
      prev.map((w) => (w.id === widgetId ? { ...w, gridW: size.w, gridH: size.h } : w)),
    );
    try {
      await apiPatch(`/api/org/${orgId}/dashboards/widgets/${widgetId}`, {
        gridW: size.w,
        gridH: size.h,
      });
    } catch (e) {
      toast.error(gt("Couldn't resize card"), {
        description: e instanceof Error ? e.message : String(e),
      });
    }
  }

  /**
   * Copy a card in place. The server opens the slot after the original by
   * moving every later card along one, so the local copy does the same.
   */
  async function duplicateWidget(widget: DashboardWidget) {
    try {
      const created = await apiPost<DashboardWidget>(
        `/api/org/${orgId}/dashboards/widgets/${widget.id}/duplicate`,
        {},
      );
      const shift = <T extends { gridX: number }>(card: T): T =>
        card.gridX >= created.gridX ? { ...card, gridX: card.gridX + 1 } : card;
      setPins((prev) => prev.map(shift));
      setWorkflowPins((prev) => prev.map(shift));
      setWidgets((prev) => [...prev.map(shift), created]);
    } catch (e) {
      toast.error(gt("Couldn't duplicate card"), {
        description: e instanceof Error ? e.message : String(e),
      });
    }
  }

  /** A realized savings card holds only a view choice; the report is the org's. */
  async function saveSavingsWidget(
    widget: DashboardWidget | null,
    value: { title: string; grouping: RealizedSavingsWidgetConfig["grouping"]; months: number },
  ) {
    const config: RealizedSavingsWidgetConfig = {
      version: 1,
      grouping: value.grouping,
      months: value.months,
    };
    if (widget) {
      const updated = await apiPatch<DashboardWidget>(
        `/api/org/${orgId}/dashboards/widgets/${widget.id}`,
        { title: value.title, config },
      );
      setWidgets((prev) => prev.map((w) => (w.id === widget.id ? { ...w, ...updated } : w)));
    } else {
      const created = await apiPost<DashboardWidget>(`/api/org/${orgId}/dashboards/widgets`, {
        dashboardId,
        kind: "realized_savings",
        title: value.title,
        config,
      });
      setWidgets((prev) => [...prev, created]);
    }
    setSavingsModal(null);
  }

  async function saveBudgetWidget(widget: DashboardWidget | null, input: BudgetInput) {
    if (widget) {
      const budgetId = (widget.config as { budgetId: string }).budgetId;
      await apiPut(`/api/org/${orgId}/budgets/${budgetId}`, input);
    } else {
      const budget = await apiPost<{ id: string }>(`/api/org/${orgId}/budgets`, input);
      const created = await apiPost<DashboardWidget>(`/api/org/${orgId}/dashboards/widgets`, {
        dashboardId,
        kind: "budget",
        title: input.name,
        config: { version: 1, budgetId: budget.id },
      });
      setWidgets((prev) => [...prev, created]);
    }
    await refetchBudgets();
  }

  const loadAllBudgets = useCallback(
    () => apiGet<BudgetWithStatus[]>(`/api/org/${orgId}/budgets`),
    [orgId],
  );

  /** Add a card for a custom graph; a just-created one opens its editor too. */
  async function addCustomGraphWidget(graph: CustomGraphSummary, created: boolean) {
    const widget = await apiPost<DashboardWidget>(`/api/org/${orgId}/dashboards/widgets`, {
      dashboardId,
      kind: "custom_graph",
      title: graph.name,
      config: { version: 1, graphId: graph.id },
    });
    setWidgets((prev) => [...prev, widget]);
    if (created) setGraphEditorId(graph.id);
  }

  /** Show a saved cost report on this dashboard. */
  async function addReportWidget(report: CostReport) {
    const created = await apiPost<DashboardWidget>(`/api/org/${orgId}/dashboards/widgets`, {
      dashboardId,
      kind: "cost_report",
      title: report.name,
      config: { version: 1, reportId: report.id },
    });
    setWidgets((prev) => [...prev, created]);
    await refetchReports();
  }

  /** Show a budget that already exists on this dashboard. */
  async function addExistingBudget(budget: BudgetWithStatus) {
    const created = await apiPost<DashboardWidget>(`/api/org/${orgId}/dashboards/widgets`, {
      dashboardId,
      kind: "budget",
      title: budget.name,
      config: { version: 1, budgetId: budget.id },
    });
    setWidgets((prev) => [...prev, created]);
    await refetchBudgets();
  }

  const refetchWorkflowPins = useCallback(async () => {
    try {
      const res = await apiGet<{ workflowPins?: WorkflowPin[] }>(
        `/api/org/${orgId}/dashboards/${dashboardId}`,
      );
      setWorkflowPins(res.workflowPins ?? []);
    } catch {
      /* keep stale data on transient failure */
    }
  }, [orgId, dashboardId]);

  async function handleUnpinWorkflow(workflowId: string) {
    try {
      await apiPost(`/api/org/${orgId}/dashboards/workflow-unpin`, { dashboardId, workflowId });
      setWorkflowPins((prev) => prev.filter((p) => p.workflowId !== workflowId));
    } catch (e) {
      toast.error(gt("Couldn't unpin workflow"), {
        description: e instanceof Error ? e.message : String(e),
      });
    }
  }

  async function handleRunWorkflow(workflowId: string) {
    try {
      await apiPost(`/api/org/${orgId}/workflows/${workflowId}/run`, {});
      await refetchWorkflowPins();
    } catch (e) {
      toast.error(gt("Workflow run failed"), {
        description: e instanceof Error ? e.message : String(e),
      });
    }
  }

  const handleReorder = useCallback(
    (e: Event) => {
      const { activeCardId, overCardId } = (e as CustomEvent).detail as {
        activeCardId: string;
        overCardId: string;
      };
      // Cards from all three tables share one sequence, so a drag renumbers
      // every card and the new index becomes each card's gridX.
      const next = moveDashboardCard(cardsRef.current, activeCardId, overCardId);
      if (next === cardsRef.current) return;
      const indexOf = cardOrderIndex(next);
      const gridXFor = (kind: DashboardCardKind, id: string, fallback: number) =>
        indexOf.get(dashboardCardId(kind, id)) ?? fallback;

      setPins((prev) =>
        prev.map((p) => ({ ...p, gridX: gridXFor("resource", p.resourceId, p.gridX) })),
      );
      setWorkflowPins((prev) =>
        prev.map((w) => ({ ...w, gridX: gridXFor("workflow", w.workflowId, w.gridX) })),
      );
      setWidgets((prev) => prev.map((w) => ({ ...w, gridX: gridXFor("widget", w.id, w.gridX) })));

      void apiPost(`/api/org/${orgId}/dashboards/${dashboardId}/reorder`, {
        cards: next.map(({ kind, id }) => ({ kind, id })),
      });
    },
    [dashboardId, orgId],
  );

  useEffect(() => {
    window.addEventListener("iw:dashboard-card-reorder", handleReorder);
    return () => window.removeEventListener("iw:dashboard-card-reorder", handleReorder);
  }, [handleReorder]);

  async function handleUnpin(pinId: string, resourceId: string) {
    try {
      await apiPost(`/api/org/${orgId}/dashboards/unpin`, { dashboardId, resourceId });
      setPins((prev) => prev.filter((p) => p.pinId !== pinId));
    } catch (e) {
      console.error("Failed to unpin:", e);
      toast.error(gt("Couldn't unpin"), {
        description: e instanceof Error ? e.message : String(e),
      });
    }
  }

  async function saveName(name: string) {
    const trimmed = name.trim() || gt("Dashboard");
    setDashboardName(trimmed);
    setEditingName(false);
    try {
      await apiPost(`/api/org/${orgId}/dashboards/${dashboardId}/rename`, { name: trimmed });
    } catch (e) {
      console.error("Failed to rename:", e);
      toast.error(gt("Couldn't rename dashboard"), {
        description: e instanceof Error ? e.message : String(e),
      });
    }
  }

  async function deleteDashboard() {
    if (isHome) return;
    try {
      await apiDelete(`/api/org/${orgId}/dashboards/${dashboardId}`);
      void navigate({ to: "/org/$orgId", params: { orgId } });
    } catch (e) {
      console.error("Failed to delete:", e);
      toast.error(gt("Couldn't delete dashboard"), {
        description: e instanceof Error ? e.message : String(e),
      });
    }
  }

  // One set of handlers for both "+" tiles (the empty dashboard's and the grid's).
  const addMenuHandlers = {
    onPickResource: () => {
      setAddMenuOpen(false);
      setSpotlightMode("pin");
    },
    onPickCostGraph: () => {
      setAddMenuOpen(false);
      setCostModal({ widget: null });
    },
    onPickBudget: () => {
      setAddMenuOpen(false);
      setBudgetModal({ widget: null });
    },
    onPickExistingBudget: () => {
      setAddMenuOpen(false);
      setBudgetPickerOpen(true);
    },
    onPickSavedReport: () => {
      setAddMenuOpen(false);
      setReportPickerOpen(true);
    },
    onPickCustomGraph: () => {
      setAddMenuOpen(false);
      setGraphPickerOpen(true);
    },
    onPickRealizedSavings: costApi.getRealizedSavings
      ? () => {
          setAddMenuOpen(false);
          setSavingsModal({ widget: null });
        }
      : undefined,
    onPickKpi: costApi.evaluateDashboardKpi
      ? () => {
          setAddMenuOpen(false);
          setKpiModal({ widget: null });
        }
      : undefined,
    onPickText: () => {
      setAddMenuOpen(false);
      setTextModal({ widget: null });
    },
    onClose: () => setAddMenuOpen(false),
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="px-8 pt-8 pb-4 border-b border-border/50 flex items-center justify-between">
        <div>
          {editingName ? (
            <input
              ref={(el) => el?.focus()}
              aria-label={gt("Dashboard name")}
              defaultValue={dashboardName}
              onBlur={(e) => void saveName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void saveName(e.currentTarget.value);
                if (e.key === "Escape") setEditingName(false);
              }}
              className="text-2xl font-semibold bg-transparent border-b border-accent text-on-surface focus:outline-none"
            />
          ) : (
            <div className="flex items-center gap-2">
              <h1
                className="text-2xl font-semibold text-on-surface cursor-default hover:text-on-surface"
                onDoubleClick={() => setEditingName(true)}
                title={gt("Double-click to rename")}
              >
                {dashboardName}
              </h1>
              {dashboardId && (
                <StarButton starRef={{ kind: "dashboard", id: dashboardId }} name={dashboardName} />
              )}
              <button
                type="button"
                onClick={() => setEditingName(true)}
                aria-label={gt("Rename dashboard")}
                className="text-xs text-on-surface-faint hover:text-on-surface-muted transition-colors px-2 py-1 rounded hover:bg-surface-overlay"
              >
                {gt("Rename")}
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1">
          {dashboardId && (
            <DashboardDefaultMenu
              dashboardId={dashboardId}
              client={defaultClient}
              // The sidebar marks (and links home to) the resolved default.
              onChanged={() => bumpDashboardPins()}
            />
          )}
          <DashboardExportActions
            dashboardId={dashboardId}
            dashboardName={dashboardName}
            client={exportClient}
          />
          {dashboardId && (
            <button
              type="button"
              onClick={() => setSharingOpen(true)}
              title={gt("Share dashboard")}
              className="text-xs text-on-surface-faint hover:text-on-surface-muted transition-colors px-2 py-1 rounded hover:bg-surface-overlay"
            >
              {gt("Share")}
            </button>
          )}
          {sharingOpen && (
            <ShareDialog
              client={sharingClient}
              target={{ objectType: "dashboard", objectId: dashboardId, name: dashboardName }}
              onClose={() => setSharingOpen(false)}
            />
          )}
          {!isHome && (
            <button
              type="button"
              onClick={() => void deleteDashboard()}
              title={gt("Delete dashboard")}
              className="text-xs text-on-surface-faint hover:text-danger transition-colors px-2 py-1 rounded hover:bg-red-500/10"
            >
              {gt("Delete")}
            </button>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-auto px-8 py-6">
        <CostCollectionNotice statuses={costStatus} />
        <DroppableDashboardArea dashboardId={dashboardId}>
          {pins.length === 0 && workflowPins.length === 0 && widgets.length === 0 ? (
            <div className="relative">
              <button
                type="button"
                onClick={() => setAddMenuOpen((v) => !v)}
                className="w-full flex flex-col items-center justify-center h-64 rounded-2xl border-2 border-dashed border-border text-on-surface-faint hover:border-border-strong hover:text-on-surface-muted transition-colors"
              >
                <span className="text-3xl mb-3">&#8862;</span>
                <p className="text-sm">{gt("Click to add to this dashboard")}</p>
                <p className="text-xs mt-1 opacity-60">
                  {gt("or drag a resource or workflow here")}
                </p>
              </button>
              {addMenuOpen && <DashboardAddMenu {...addMenuHandlers} />}
            </div>
          ) : (
            <SortableContext
              items={cards.map((c) => `dashboard-card:${dashboardCardId(c.kind, c.id)}`)}
              strategy={rectSortingStrategy}
            >
              <div ref={grid.ref} style={DASHBOARD_GRID_STYLE}>
                {cards.map((card) => (
                  <DashboardGridCard
                    key={dashboardCardId(card.kind, card.id)}
                    id={dashboardCardId(card.kind, card.id)}
                    columns={grid.columns}
                    // Widgets carry a stored span; pins are always one track.
                    size={
                      card.kind === "widget"
                        ? { w: card.widget.gridW, h: card.widget.gridH }
                        : { w: 1, h: 1 }
                    }
                    label={
                      card.kind === "widget"
                        ? card.widget.title || gt("card")
                        : card.kind === "workflow"
                          ? card.workflowPin.name
                          : gt("resource")
                    }
                    onResize={
                      card.kind === "widget"
                        ? (size) => void resizeWidget(card.widget.id, size)
                        : undefined
                    }
                    onDuplicate={
                      card.kind === "widget" ? () => void duplicateWidget(card.widget) : undefined
                    }
                  >
                    {card.kind === "resource" ? (
                      <PinCard
                        pinId={card.pin.pinId}
                        orgId={orgId}
                        onUnpin={() => void handleUnpin(card.pin.pinId, card.pin.resourceId)}
                        onOpen={(detail) =>
                          void navigate({
                            to: "/org/$orgId/resources/$pluginId/$resourceTypeId/$resourceId",
                            params: {
                              orgId,
                              pluginId: detail.pluginId,
                              resourceTypeId: detail.resourceTypeId,
                              resourceId: detail.resourceId,
                            },
                          })
                        }
                      />
                    ) : card.kind === "workflow" ? (
                      <WorkflowDashboardCard
                        data={toCardData(card.workflowPin)}
                        onOpen={() =>
                          void navigate({
                            to: "/org/$orgId/workflows/$workflowId",
                            params: { orgId, workflowId: card.workflowPin.workflowId },
                          })
                        }
                        onUnpin={() => void handleUnpinWorkflow(card.workflowPin.workflowId)}
                        onRun={() => handleRunWorkflow(card.workflowPin.workflowId)}
                      />
                    ) : card.widget.kind === "cost_graph" ? (
                      <CostGraphCard
                        title={card.widget.title}
                        config={card.widget.config as CostGraphConfig}
                        api={costApi}
                        onEdit={() => setCostModal({ widget: card.widget })}
                        onRemove={() => void handleRemoveWidget(card.widget.id)}
                      />
                    ) : card.widget.kind === "cost_report" ? (
                      <CostReportWidgetCard
                        report={reports.get(
                          (card.widget.config as CostReportWidgetConfig).reportId,
                        )}
                        config={card.widget.config as CostReportWidgetConfig}
                        api={costApi}
                        // Not editable in place: the report is shared, so the
                        // edit belongs on its own page where the list of
                        // everywhere else it appears is visible.
                        onOpenReport={(reportId) =>
                          void navigate({
                            to: "/org/$orgId/cost-reports/$reportId",
                            params: { orgId, reportId },
                          })
                        }
                        onRemove={() => void handleRemoveWidget(card.widget.id)}
                      />
                    ) : card.widget.kind === "cost_canvas" ? (
                      <CostCanvasWidgetCard
                        config={card.widget.config as CostCanvasWidgetConfig}
                        client={canvasClient}
                        onOpenCanvas={(canvasId) =>
                          void navigate({
                            to: "/org/$orgId/cost-canvases/$canvasId",
                            params: { orgId, canvasId },
                          })
                        }
                        onRemove={() => void handleRemoveWidget(card.widget.id)}
                      />
                    ) : card.widget.kind === "custom_graph" ? (
                      <CustomGraphCard
                        title={card.widget.title}
                        config={card.widget.config as CustomGraphWidgetConfig}
                        client={customGraphsClient}
                        reloadToken={graphReload}
                        onEditScript={() =>
                          setGraphEditorId((card.widget.config as CustomGraphWidgetConfig).graphId)
                        }
                        onRemove={() => void handleRemoveWidget(card.widget.id)}
                      />
                    ) : card.widget.kind === "kpi" ? (
                      <KpiWidgetCard
                        title={card.widget.title}
                        config={card.widget.config as KpiWidgetConfig}
                        evaluate={costApi.evaluateDashboardKpi}
                        onEdit={() => setKpiModal({ widget: card.widget })}
                        onRemove={() => void handleRemoveWidget(card.widget.id)}
                      />
                    ) : card.widget.kind === "text" ? (
                      <TextWidgetCard
                        title={card.widget.title}
                        config={card.widget.config as TextWidgetConfig}
                        onEdit={() => setTextModal({ widget: card.widget })}
                        onRemove={() => void handleRemoveWidget(card.widget.id)}
                      />
                    ) : card.widget.kind === "realized_savings" ? (
                      <RealizedSavingsCard
                        title={card.widget.title}
                        config={card.widget.config as RealizedSavingsWidgetConfig}
                        api={costApi}
                        onEdit={() => setSavingsModal({ widget: card.widget })}
                        onRemove={() => void handleRemoveWidget(card.widget.id)}
                      />
                    ) : (
                      <BudgetWidgetCard
                        budget={budgets.get((card.widget.config as { budgetId: string }).budgetId)}
                        allBudgets={budgets.values()}
                        onEdit={() => setBudgetModal({ widget: card.widget })}
                        onRemove={() => void handleRemoveWidget(card.widget.id)}
                      />
                    )}
                  </DashboardGridCard>
                ))}

                <div className="relative min-h-[140px]">
                  <button
                    type="button"
                    onClick={() => setAddMenuOpen((v) => !v)}
                    className="w-full h-full rounded-2xl border-2 border-dashed border-border text-on-surface-faint hover:border-border-strong hover:text-on-surface-muted flex flex-col items-center justify-center gap-1.5 transition-colors"
                  >
                    <span className="text-2xl">+</span>
                    <span className="text-xs">{gt("Add")}</span>
                  </button>
                  {addMenuOpen && <DashboardAddMenu {...addMenuHandlers} />}
                </div>
              </div>
            </SortableContext>
          )}
        </DroppableDashboardArea>

        {spotlightMode && (
          <SpotlightSearch
            dashboardId={dashboardId}
            mode={spotlightMode}
            onClose={() => setSpotlightMode(null)}
            onPinned={() => {
              bumpDashboardPins();
              setSpotlightMode(null);
            }}
          />
        )}

        {costModal && (
          <CostGraphConfigModal
            initialConfig={
              costModal.widget
                ? (costModal.widget.config as CostGraphConfig)
                : DEFAULT_COST_GRAPH_CONFIG
            }
            initialTitle={costModal.widget?.title ?? ""}
            api={costApi}
            onSave={(title, config) => saveCostWidget(costModal.widget, title, config)}
            onClose={() => setCostModal(null)}
          />
        )}

        {savingsModal && (
          <RealizedSavingsWidgetConfigModal
            initial={{
              title: savingsModal.widget?.title ?? "",
              grouping: savingsModal.widget
                ? (savingsModal.widget.config as RealizedSavingsWidgetConfig).grouping
                : DEFAULT_REALIZED_SAVINGS_WIDGET_CONFIG.grouping,
              months: savingsModal.widget
                ? (savingsModal.widget.config as RealizedSavingsWidgetConfig).months
                : DEFAULT_REALIZED_SAVINGS_WIDGET_CONFIG.months,
            }}
            onSave={(value) => saveSavingsWidget(savingsModal.widget, value)}
            onClose={() => setSavingsModal(null)}
          />
        )}

        {kpiModal && (
          <KpiWidgetConfigModal
            initialTitle={kpiModal.widget?.title ?? ""}
            initialConfig={
              kpiModal.widget
                ? (kpiModal.widget.config as KpiWidgetConfig)
                : DEFAULT_KPI_WIDGET_CONFIG
            }
            loadReports={loadAllReports}
            loadBudgets={loadAllBudgets}
            listUsageUnits={costApi.listUsageUnits}
            evaluate={costApi.evaluateDashboardKpi}
            onSave={(title, config) => saveOwnedWidget("kpi", kpiModal.widget, title, config)}
            onClose={() => setKpiModal(null)}
          />
        )}

        {textModal && (
          <TextWidgetConfigModal
            initialTitle={textModal.widget?.title ?? ""}
            initialConfig={
              textModal.widget
                ? (textModal.widget.config as TextWidgetConfig)
                : DEFAULT_TEXT_WIDGET_CONFIG
            }
            onSave={(title, config) => saveOwnedWidget("text", textModal.widget, title, config)}
            onClose={() => setTextModal(null)}
          />
        )}

        {budgetModal && (
          <BudgetConfigModal
            initialInput={
              budgetModal.widget
                ? budgetToInput(
                    budgets.get((budgetModal.widget.config as { budgetId: string }).budgetId),
                  )
                : DEFAULT_BUDGET_INPUT
            }
            budgets={[...budgets.values()]}
            budgetId={
              budgetModal.widget
                ? (budgetModal.widget.config as { budgetId: string }).budgetId
                : null
            }
            api={costApi}
            onSave={(input) => saveBudgetWidget(budgetModal.widget, input)}
            onClose={() => setBudgetModal(null)}
          />
        )}

        {graphPickerOpen && (
          <CustomGraphPickerModal
            client={customGraphsClient}
            onPick={addCustomGraphWidget}
            onEdit={(graph) => setGraphEditorId(graph.id)}
            onDeleted={(graphId) =>
              // The server soft-deleted every card showing this graph; drop
              // this dashboard's copies without a refetch.
              setWidgets((prev) =>
                prev.filter(
                  (w) =>
                    w.kind !== "custom_graph" ||
                    (w.config as CustomGraphWidgetConfig).graphId !== graphId,
                ),
              )
            }
            onClose={() => setGraphPickerOpen(false)}
          />
        )}

        {graphEditorId && (
          <CustomGraphEditorModal
            client={customGraphsClient}
            graphId={graphEditorId}
            onClose={() => setGraphEditorId(null)}
            onSaved={() => setGraphReload((n) => n + 1)}
          />
        )}

        {reportPickerOpen && (
          <CostReportPickerModal
            loadReports={loadAllReports}
            excludeIds={widgets
              .filter((w) => w.kind === "cost_report")
              .map((w) => (w.config as CostReportWidgetConfig).reportId)}
            onPick={addReportWidget}
            onClose={() => setReportPickerOpen(false)}
          />
        )}

        {budgetPickerOpen && (
          <BudgetPickerModal
            loadBudgets={loadAllBudgets}
            excludeIds={widgets
              .filter((w) => w.kind === "budget")
              .map((w) => (w.config as { budgetId: string }).budgetId)}
            onPick={addExistingBudget}
            onClose={() => setBudgetPickerOpen(false)}
          />
        )}
      </div>
    </div>
  );
}

/**
 * Every field round-trips through the shared mapping, so a rename from a
 * dashboard card never resets a setting this editor does not show.
 */
function budgetToInput(budget: BudgetWithStatus | undefined): BudgetInput {
  return budget ? budgetWithStatusToInput(budget) : DEFAULT_BUDGET_INPUT;
}

function toCardData(wf: WorkflowPin): WorkflowDashboardCardData {
  return {
    workflowId: wf.workflowId,
    name: wf.name,
    lastRunAt: wf.lastRunAt,
    lastStatus: wf.lastStatus,
    metrics: wf.metrics.map((m) => ({
      key: m.key,
      label: m.label,
      unit: m.unit,
      value: (m.value ?? null) as number | string | boolean | null,
    })),
  };
}

function PinCard({
  pinId,
  orgId,
  onUnpin,
  onOpen,
}: {
  pinId: string;
  orgId: string;
  onUnpin: () => void;
  onOpen: (detail: PinDetail) => void;
}) {
  const gt = useGT();
  const gtData = useDataString();
  const [store, setStore] = useState<{
    forKey: string;
    detail: PinDetail | null;
    loadError: string | null;
  }>({ forKey: "", detail: null, loadError: null });
  const [unpinning, setUnpinning] = useState(false);

  const key = `${orgId}/${pinId}`;
  const detail = store.forKey === key ? store.detail : null;
  const loadError = store.forKey === key ? store.loadError : null;

  useEffect(() => {
    let cancelled = false;
    apiGet<PinDetail>(`/api/org/${orgId}/dashboards/pin/${pinId}`)
      .then((d) => {
        if (!cancelled) setStore({ forKey: key, detail: d, loadError: null });
      })
      .catch((e) => {
        if (!cancelled) setStore({ forKey: key, detail: null, loadError: formatErrorMessage(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [pinId, orgId, key]);

  if (loadError) {
    return (
      <div className="rounded-2xl border border-border bg-surface-raised p-5">
        <p className="text-xs text-danger">{loadError}</p>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="rounded-2xl border border-border bg-surface-raised p-5 flex flex-col gap-3 min-h-[140px] animate-pulse">
        <div className="h-4 w-20 rounded bg-surface-sunken" />
        <div className="h-5 w-32 rounded bg-surface-sunken" />
        <div className="mt-auto h-3 w-24 rounded bg-surface-sunken" />
      </div>
    );
  }

  const fields =
    typeof detail.fieldsJson === "string"
      ? (() => {
          try {
            return JSON.parse(detail.fieldsJson) as Record<string, unknown>;
          } catch {
            return {};
          }
        })()
      : ((detail.fieldsJson as Record<string, unknown>) ?? {});
  return (
    <div className="group relative rounded-2xl border border-border bg-surface-raised hover:border-border-strong transition-colors flex flex-col overflow-hidden">
      <ResourceTypeIcon
        iconKey={detail.iconKey}
        size={136}
        strokeWidth={1.25}
        className="pointer-events-none absolute -right-[68px] -top-[68px] text-on-surface opacity-[0.1]"
      />
      <button
        type="button"
        onClick={async () => {
          setUnpinning(true);
          try {
            onUnpin();
          } finally {
            setUnpinning(false);
          }
        }}
        disabled={unpinning}
        title={gt("Remove from dashboard")}
        aria-label={gt("Remove from dashboard")}
        className="absolute top-2 right-2 size-5 rounded-full text-on-surface-faint hover:text-on-surface-secondary hover:bg-surface-sunken transition-all opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 text-xs flex items-center justify-center z-10"
      >
        <CloseIcon size={12} />
      </button>

      <button
        type="button"
        onClick={() => onOpen(detail)}
        className="flex-1 flex flex-col p-5 text-left gap-3"
      >
        <div className="flex items-center gap-2">
          {detail.pluginLogoSvg ? (
            <div
              className="size-6 flex-shrink-0"
              aria-hidden="true"
              dangerouslySetInnerHTML={{ __html: detail.pluginLogoSvg }}
            />
          ) : (
            <span className="text-xs text-on-surface-faint font-mono">{detail.pluginId}</span>
          )}
          <span className="text-xs text-on-surface-muted">{gtData(detail.pluginDisplayName)}</span>
        </div>

        <div>
          <p className="text-base font-semibold text-on-surface leading-tight">
            {detail.displayName}
          </p>
        </div>
        <span className="flex flex-col">
          <ShowcaseLines
            showcase={omitLiveShowcaseStats(
              buildResourceShowcase(fields, detail.showcase),
              detail.status.stats,
            )}
          />
        </span>
      </button>

      <ConnectionFooter status={detail.status} />
    </div>
  );
}

function ConnectionFooter({ status }: { status: ProbeStatus }) {
  const gt = useGT();
  if (status.phase === "error") {
    return (
      <div
        className="px-5 py-3 border-t border-border flex items-center gap-2"
        title={status.error}
      >
        <IssueIndicator tone="danger" reason={status.error ?? gt("Connection failed")} />
        <span className="text-xs text-danger truncate">
          {status.error ?? gt("Connection failed")}
        </span>
      </div>
    );
  }

  return (
    <div className="px-5 py-3 border-t border-border space-y-1">
      <div className="flex items-center gap-1.5 mb-1">
        <span className="text-xs text-on-surface-faint">{gt("Connected")}</span>
      </div>
      {status.stats?.map((stat) => {
        const color =
          stat.variant === "status-healthy"
            ? "text-success"
            : stat.variant === "status-degraded"
              ? "text-warning"
              : stat.variant === "status-error"
                ? "text-danger"
                : "text-on-surface-tertiary";
        return (
          <div key={stat.label} className="flex justify-between text-xs">
            <span className="text-on-surface-faint">{stat.label}</span>
            <span className={color}>{stat.value}</span>
          </div>
        );
      })}
      {status.sparkline && status.sparkline.length >= 2 && (
        <div className="flex items-center gap-2 mt-2.5">
          <SparklineChart
            points={status.sparkline}
            width={120}
            height={24}
            label={status.sparklineLabel}
          />
          {status.sparklineLabel && (
            <span className="text-[10px] text-on-surface-faint">{status.sparklineLabel}</span>
          )}
        </div>
      )}
      {status.resourceCounts?.map(({ typeLabel, count }) => (
        <div key={typeLabel} className="flex justify-between text-xs">
          <span className="text-on-surface-faint">{typeLabel}</span>
          <span className="text-on-surface-tertiary">{count}</span>
        </div>
      ))}
    </div>
  );
}
