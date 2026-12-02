import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { T, Var, useGT } from "gt-react";
import type {
  HostingEnvironment,
  HostingPlanLimits,
  HostingRelease,
} from "@infrawrench/client-core";
import { ConfirmDeleteModal } from "../components/ConfirmDeleteModal.js";
import { Modal } from "../components/Modal.js";
import { useLiveRefresh } from "../live/index.js";
import { getWorkspaceTabId, useUIStore } from "../store/ui.store.js";
import { projectTabTarget } from "../workspace-tabs.js";
import { AddDatabaseModal } from "./AddDatabaseModal.js";
import { AddServiceModal } from "./AddServiceModal.js";
import { Canvas } from "./Canvas.js";
import type {
  HostingClient,
  HostingLocationCatalog,
  HostingPlacementOption,
  HostingProjectDetail,
  HostingRouteCostsReport,
} from "./client.js";
import { ProjectScopeProvider, type HostingResourceRef, type ProjectScope } from "./context.js";
import { DatabaseDrawer } from "./DatabaseDrawer.js";
import { EnvironmentDrawer, type EnvironmentDrawerTab } from "./EnvironmentDrawer.js";
import {
  buildEnvironmentGraph,
  hostOf,
  isReleaseInFlight,
  releaseTargetOf,
  shortSha,
  sortEnvironments,
} from "./graph.js";
import { Glyph } from "./icons.js";
import { INTERNET_NODE_ID, databaseNodeId, layoutCanvas, serviceNodeId } from "./layout.js";
import { DatabaseNodeCard, InternetNodeCard, ServiceNodeCard } from "./nodes.js";
import {
  CopyButton,
  ErrorLine,
  INPUT,
  LABEL,
  MenuButton,
  PRIMARY,
  SECONDARY,
  Segmented,
  StatusDot,
  errorText,
  toneOfRelease,
  useHostingLabels,
} from "./parts.js";
import { PlanDialog } from "./PlanView.js";
import { RoutesView } from "./RoutesView.js";
import { ServiceDrawer } from "./ServiceDrawer.js";

export interface ProjectPanelProps {
  client: HostingClient;
  projectId: string;
  /** The environment the tab shows; production when absent or gone. */
  environmentId?: string | undefined;
  /** `hosting:write`. */
  canWrite: boolean;
  /** `hosting:deploy`. */
  canDeploy: boolean;
  /** The host records the environment in the tab and its URL. */
  onEnvironmentChange: (environmentId: string | undefined) => void;
  onOpenUrl: (url: string) => void;
  onOpenResource?: ((ref: HostingResourceRef) => void) | undefined;
  /** After the project is deleted: the host closes the tab or goes to the list. */
  onProjectDeleted: () => void;
}

type View = "canvas" | "routes";
type Dialog =
  | { kind: "service" }
  | { kind: "database" }
  | { kind: "environment" }
  | { kind: "config" }
  | { kind: "delete" }
  | { kind: "plan"; releaseId: string };

const CANVAS_SAVE_MS = 600;

/** The project's newest release in flight, as a strip of its steps. */
function ReleaseStrip({ release, onOpen }: { release: HostingRelease; onOpen: () => void }) {
  const labels = useHostingLabels();
  const sha = shortSha(release.commitSha);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex max-w-[calc(100vw-4rem)] items-center gap-2 overflow-x-auto rounded-xl border border-border bg-surface-raised px-3 py-2 text-xs shadow-lg"
    >
      <StatusDot tone={toneOfRelease(release.status)} pulse />
      <span className="whitespace-nowrap font-semibold text-on-surface">
        #{release.number} {labels.releaseStatus[release.status]}
      </span>
      {sha ? <span className="font-mono text-on-surface-tertiary">{sha}</span> : null}
      <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
      {release.steps.map((s) => (
        <span
          key={s.step}
          title={s.message ?? undefined}
          className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 ${
            s.status === "running"
              ? "bg-warning/10 text-warning"
              : s.status === "done"
                ? "text-success"
                : s.status === "failed"
                  ? "bg-danger/10 text-danger"
                  : "text-on-surface-faint"
          }`}
        >
          {s.status === "done" ? <Glyph name="check" size={11} /> : null}
          {s.status === "failed" ? <Glyph name="alert" size={11} /> : null}
          {s.status === "running" ? <StatusDot tone="warning" pulse /> : null}
          {labels.step[s.step]}
        </span>
      ))}
    </button>
  );
}

function NewEnvironmentModal({
  client,
  projectId,
  onClose,
  onCreated,
}: {
  client: HostingClient;
  projectId: string;
  onClose: () => void;
  onCreated: (environment: HostingEnvironment) => void;
}) {
  const gt = useGT();
  const nameId = useId();
  const branchId = useId();
  const [name, setName] = useState("");
  const [branch, setBranch] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      const environment = await client.createEnvironment(projectId, {
        name: name.trim(),
        branch: branch.trim() || null,
      });
      onCreated(environment);
    } catch (e) {
      setError(errorText(e, gt("Could not create the environment.")));
      setSaving(false);
    }
  };
  return (
    <Modal onClose={onClose} ariaLabel={gt("New preview environment")}>
      <form
        className="w-[min(26rem,92vw)] space-y-4 rounded-xl border border-border bg-surface-raised p-5 shadow-xl"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2 className="text-base font-semibold text-on-surface">{gt("New preview environment")}</h2>
        <div>
          <label htmlFor={nameId} className={LABEL}>
            {gt("Name")}
          </label>
          <input
            id={nameId}
            className={INPUT}
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor={branchId} className={LABEL}>
            {gt("Branch")}
          </label>
          <input
            id={branchId}
            className={`${INPUT} font-mono`}
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            placeholder={gt("None")}
          />
        </div>
        <ErrorLine message={error} />
        <div className="flex justify-end gap-2">
          <button type="button" className={SECONDARY} onClick={onClose}>
            <T>Cancel</T>
          </button>
          <button type="submit" className={PRIMARY} disabled={saving || !name.trim()}>
            {saving ? gt("Creating...") : gt("Create")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ConfigDialog({
  client,
  projectId,
  onClose,
}: {
  client: HostingClient;
  projectId: string;
  onClose: () => void;
}) {
  const gt = useGT();
  const [yaml, setYaml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    client.exportConfig(projectId).then(
      (text) => !cancelled && setYaml(text),
      (e: unknown) => !cancelled && setError(errorText(e, gt("Could not export the config."))),
    );
    return () => {
      cancelled = true;
    };
  }, [client, projectId, gt]);
  return (
    // i18n-ignore: file name
    <Modal onClose={onClose} ariaLabel="app.yml">
      <div className="flex max-h-[85vh] w-[min(44rem,94vw)] flex-col rounded-xl border border-border bg-surface-raised shadow-xl">
        <header className="flex items-center gap-2 border-b border-border px-4 py-3">
          <h2 className="flex-1 font-mono text-sm text-on-surface">.infrawrench/app.yml</h2>
          {yaml ? <CopyButton value={yaml} label={gt("Copy")} /> : null}
          <button
            type="button"
            className="rounded-md p-1 text-on-surface-faint hover:bg-surface-overlay hover:text-on-surface"
            aria-label={gt("Close")}
            onClick={onClose}
          >
            <Glyph name="close" size={16} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-auto p-4">
          <ErrorLine message={error} />
          {yaml === null && !error ? (
            <p className="text-sm text-on-surface-faint">
              <T>Loading...</T>
            </p>
          ) : null}
          {yaml !== null ? (
            <pre className="whitespace-pre font-mono text-xs leading-5 text-on-surface-secondary">
              {yaml}
            </pre>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}

/** The "project" tab: one project's environments on a canvas, with everything about each node. */
export function ProjectPanel({
  client,
  projectId,
  environmentId,
  canWrite,
  canDeploy,
  onEnvironmentChange,
  onOpenUrl,
  onOpenResource,
  onProjectDeleted,
}: ProjectPanelProps) {
  const gt = useGT();
  const labels = useHostingLabels();
  const envSelectId = useId();
  const [detail, setDetail] = useState<HostingProjectDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<HostingLocationCatalog | null>(null);
  const [placements, setPlacements] = useState<HostingPlacementOption[] | null>(null);
  const [logos, setLogos] = useState<Record<string, string>>({});
  const [limits, setLimits] = useState<HostingPlanLimits | null>(null);
  const [costs, setCosts] = useState<HostingRouteCostsReport | null>(null);
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [envTab, setEnvTab] = useState<EnvironmentDrawerTab>("location");
  const [view, setView] = useState<View>("canvas");
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [deploying, setDeploying] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingCanvas = useRef<Record<string, { x: number; y: number }> | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await client.getProject(projectId);
      setDetail(next);
      setError(null);
    } catch (e) {
      setError(errorText(e, gt("Could not load the project.")));
    }
  }, [client, projectId, gt]);

  useEffect(() => {
    setDetail(null);
    void load();
  }, [load]);
  useLiveRefresh("hosting", {}, load, { fallbackMs: 5_000 });

  // What the screens around the canvas read, once per project.
  useEffect(() => {
    let cancelled = false;
    client.locations().then(
      (c) => !cancelled && setCatalog(c),
      () => {},
    );
    client.usage().then(
      (u) => !cancelled && setLimits(u.limits),
      () => {},
    );
    client.pluginLogos?.().then(
      (l) => !cancelled && setLogos(l),
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [client]);

  // Saved positions win over what the server sent while a save is pending.
  useEffect(() => {
    if (detail && !pendingCanvas.current) setPositions(detail.project.canvas);
  }, [detail]);

  // The tab is titled after the project.
  const projectName = detail?.project.name ?? null;
  useEffect(() => {
    if (!projectName) return;
    const tabId = getWorkspaceTabId(projectTabTarget(projectId));
    const { workspaceTabs, setWorkspaceTabTitle } = useUIStore.getState();
    const tab = workspaceTabs.find((t) => t.id === tabId);
    if (tab && tab.title !== projectName) setWorkspaceTabTitle(tabId, projectName);
  }, [projectId, projectName]);

  const environments = useMemo(
    () => (detail ? sortEnvironments(detail.environments) : []),
    [detail],
  );
  const environment =
    environments.find((e) => e.id === environmentId) ??
    environments.find((e) => e.kind === "production") ??
    environments[0] ??
    null;
  const locationKey = environment
    ? environment.location.kind === "metro"
      ? environment.location.metro
      : environment.location.area
    : null;

  useEffect(() => {
    let cancelled = false;
    client.placements(locationKey ?? undefined).then(
      (p) => !cancelled && setPlacements(p),
      () => !cancelled && setPlacements([]),
    );
    return () => {
      cancelled = true;
    };
  }, [client, locationKey]);

  const envId = environment?.id ?? null;
  useEffect(() => {
    if (!envId) return;
    let cancelled = false;
    client.routeCosts(projectId, envId).then(
      (c) => !cancelled && setCosts(c),
      () => !cancelled && setCosts(null),
    );
    return () => {
      cancelled = true;
    };
  }, [client, projectId, envId]);

  useEffect(
    () => () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    },
    [],
  );

  const graph = useMemo(
    () => (detail ? buildEnvironmentGraph(detail, environment) : null),
    [detail, environment],
  );
  const nodes = useMemo(
    () => (graph ? layoutCanvas(graph.nodes, positions) : []),
    [graph, positions],
  );

  const moveNode = useCallback(
    (nodeId: string, point: { x: number; y: number }) => {
      setPositions((prev) => {
        // Every node's position is saved once one moves, so the layout stays put.
        const all: Record<string, { x: number; y: number }> = {};
        for (const n of nodes) all[n.id] = { x: n.x, y: n.y };
        const next = {
          ...all,
          ...prev,
          [nodeId]: { x: Math.round(point.x), y: Math.round(point.y) },
        };
        pendingCanvas.current = next;
        return next;
      });
      if (!canWrite) return;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => {
        const canvas = pendingCanvas.current;
        if (!canvas) return;
        client.updateProject(projectId, { canvas }).then(
          () => {
            pendingCanvas.current = null;
          },
          () => {
            pendingCanvas.current = null;
          },
        );
      }, CANVAS_SAVE_MS);
    },
    [nodes, canWrite, client, projectId],
  );

  const openPlan = useCallback((releaseId: string) => setDialog({ kind: "plan", releaseId }), []);
  const scope: ProjectScope | null = detail
    ? {
        client,
        projectId,
        detail,
        environment,
        placements,
        catalog,
        logos,
        limits,
        canWrite,
        canDeploy,
        reload: load,
        openUrl: onOpenUrl,
        openPlan,
        openResource: onOpenResource,
      }
    : null;

  const deploy = async (planOnly: boolean) => {
    if (!environment) return;
    setDeploying(true);
    setActionError(null);
    try {
      const release = await client.deploy(projectId, environment.id, planOnly ? { planOnly } : {});
      await load();
      if (planOnly) openPlan(release.id);
    } catch (e) {
      setActionError(errorText(e, gt("Could not start the deploy.")));
    } finally {
      setDeploying(false);
    }
  };

  if (!detail || !scope || !graph) {
    return (
      <div className="flex h-full min-h-0 flex-1 items-center justify-center p-6">
        {error ? (
          <ErrorLine message={error} />
        ) : (
          <p className="text-sm text-on-surface-faint">
            <T>Loading...</T>
          </p>
        )}
      </div>
    );
  }

  const selectedService = selected?.startsWith("service:")
    ? (detail.services.find((s) => serviceNodeId(s.id) === selected) ?? null)
    : null;
  const selectedDatabase = selected?.startsWith("database:")
    ? (detail.databases.find((d) => databaseNodeId(d.id) === selected) ?? null)
    : null;
  const release = graph.release;
  const inFlight = isReleaseInFlight(release) ? release : null;
  const infrawrench = gt("Infrawrench");
  const placementName = (key: string) =>
    key === "infrawrench" ? infrawrench : (placements?.find((p) => p.key === key)?.label ?? key);

  const nodeLabel = (id: string): string => {
    if (id === INTERNET_NODE_ID) return gt("Internet");
    const service = detail.services.find((s) => serviceNodeId(s.id) === id);
    if (service) return gt("Service {name}", { name: service.name });
    const database = detail.databases.find((d) => databaseNodeId(d.id) === id);
    if (database) return gt("Database {name}", { name: database.name });
    return id;
  };

  const edgeNote = (edge: {
    crossPlacement: boolean;
    placementKey: string | null;
    kind: string;
  }) => {
    if (!edge.crossPlacement) return null;
    if (edge.kind === "route" && edge.placementKey) {
      const p95 = costs?.routes.find((c) => c.placementKey === edge.placementKey)?.p95Ms ?? null;
      const name = placementName(edge.placementKey);
      return p95 !== null ? `${name} · p95 ${Math.round(p95)} ms` : name;
    }
    // A database edge says it crosses providers by being dashed; a note
    // there would only crowd the gap between the columns.
    return null;
  };

  const envLabel = (e: HostingEnvironment) =>
    e.kind === "production"
      ? gt("{name} (production)", { name: e.name })
      : e.branch && e.branch !== e.name
        ? `${e.name} (${e.branch})`
        : e.name;

  return (
    <ProjectScopeProvider value={scope}>
      <div className="flex h-full min-h-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2.5">
          <h1 className="mr-1 truncate text-base font-semibold text-on-surface">
            {detail.project.name}
          </h1>
          {detail.project.repository ? (
            <span className="hidden items-center gap-1 text-xs text-on-surface-tertiary md:inline-flex">
              <Glyph name="branch" size={12} />
              {detail.project.repository}
            </span>
          ) : null}
          <label htmlFor={envSelectId} className="sr-only">
            {gt("Environment")}
          </label>
          <select
            id={envSelectId}
            className="max-w-56 rounded-md border border-border bg-surface-inset px-2 py-1 text-sm text-on-surface"
            value={environment?.id ?? ""}
            onChange={(e) => {
              if (e.target.value === "__new") {
                setDialog({ kind: "environment" });
                return;
              }
              const next = environments.find((x) => x.id === e.target.value);
              setSelected(null);
              onEnvironmentChange(next && next.kind !== "production" ? next.id : undefined);
            }}
          >
            {environments.map((e) => (
              <option key={e.id} value={e.id}>
                {envLabel(e)}
              </option>
            ))}
            {canWrite ? <option value="__new">{gt("New preview environment...")}</option> : null}
          </select>
          {environment ? (
            <button
              type="button"
              className="inline-flex max-w-64 items-center gap-1 truncate rounded-md border border-border bg-surface-inset px-2 py-1 font-mono text-xs text-on-surface-secondary hover:text-on-surface"
              title={environment.url}
              onClick={() => onOpenUrl(environment.url)}
            >
              <Glyph name="external" size={11} />
              <span className="truncate">{hostOf(environment.url)}</span>
            </button>
          ) : null}
          {release ? (
            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-on-surface-tertiary hover:bg-surface-overlay"
              onClick={() => openPlan(release.id)}
            >
              <StatusDot tone={toneOfRelease(release.status)} pulse={isReleaseInFlight(release)} />
              <T>
                #<Var>{release.number}</Var> <Var>{labels.releaseStatus[release.status]}</Var>
              </T>
            </button>
          ) : null}
          <div className="ml-auto flex items-center gap-2">
            <Segmented
              label={gt("View")}
              value={view}
              onChange={setView}
              options={[
                { id: "canvas", label: gt("Canvas") },
                { id: "routes", label: gt("Routes") },
              ]}
            />
            {canWrite ? (
              <MenuButton
                label={gt("Create")}
                className={SECONDARY}
                button={
                  <>
                    <Glyph name="plus" size={13} />
                    {gt("Create")}
                  </>
                }
                items={[
                  {
                    id: "service",
                    label: gt("Service"),
                    onSelect: () => setDialog({ kind: "service" }),
                  },
                  {
                    id: "database",
                    label: gt("Database"),
                    onSelect: () => setDialog({ kind: "database" }),
                  },
                  {
                    id: "domain",
                    label: gt("Domain"),
                    onSelect: () => {
                      setView("canvas");
                      setEnvTab("domains");
                      setSelected(INTERNET_NODE_ID);
                    },
                  },
                  { id: "route", label: gt("Route"), onSelect: () => setView("routes") },
                ]}
              />
            ) : null}
            {canDeploy && environment ? (
              <div className="inline-flex">
                <button
                  type="button"
                  className={`${PRIMARY} rounded-r-none`}
                  disabled={deploying || detail.services.length === 0}
                  onClick={() => void deploy(false)}
                >
                  <Glyph name="rocket" size={13} />
                  {deploying ? gt("Starting...") : gt("Deploy")}
                </button>
                <MenuButton
                  label={gt("More deploy options")}
                  className={`${PRIMARY} rounded-l-none border-l border-on-accent/20 px-2`}
                  button={<Glyph name="chevronDown" size={13} />}
                  items={[
                    {
                      id: "plan",
                      label: gt("Plan only"),
                      disabled: deploying || detail.services.length === 0,
                      onSelect: () => void deploy(true),
                    },
                  ]}
                />
              </div>
            ) : null}
            <MenuButton
              label={gt("Project actions")}
              className="rounded-md p-1.5 text-on-surface-tertiary hover:bg-surface-overlay hover:text-on-surface"
              button={<Glyph name="cog" size={15} />}
              items={[
                {
                  id: "config",
                  label: gt("View app.yml"),
                  onSelect: () => setDialog({ kind: "config" }),
                },
                ...(canWrite
                  ? [
                      {
                        id: "delete",
                        label: gt("Delete project"),
                        onSelect: () => setDialog({ kind: "delete" }),
                      },
                    ]
                  : []),
              ]}
            />
          </div>
        </div>
        {actionError ? (
          <div className="border-b border-border px-4 py-2">
            <ErrorLine message={actionError} />
          </div>
        ) : null}

        <div className="relative flex min-h-0 flex-1 flex-col">
          {view === "routes" ? (
            <div className="absolute inset-0 overflow-auto">
              <RoutesView />
            </div>
          ) : (
            <Canvas
              nodes={nodes}
              edges={graph.edges}
              selectedId={selected}
              fitKey={`${projectId}:${environment?.id ?? ""}:${nodes.length}`}
              nodeLabel={(node) => nodeLabel(node.id)}
              edgeNote={edgeNote}
              onNodeMoved={moveNode}
              onNodeActivate={(id) => {
                if (id === INTERNET_NODE_ID) setEnvTab("location");
                setSelected(id);
              }}
              onBackgroundClick={() => setSelected(null)}
              renderNode={(node) => {
                if (node.kind === "internet") {
                  return <InternetNodeCard environment={environment} domains={detail.domains} />;
                }
                if (node.kind === "service") {
                  const service = detail.services.find((s) => serviceNodeId(s.id) === node.id);
                  if (!service) return null;
                  return (
                    <ServiceNodeCard
                      service={service}
                      target={releaseTargetOf(release, service)}
                      release={release}
                      options={placements}
                      logos={logos}
                    />
                  );
                }
                const database = detail.databases.find((d) => databaseNodeId(d.id) === node.id);
                return database ? <DatabaseNodeCard database={database} logos={logos} /> : null;
              }}
              overlay={
                detail.services.length === 0 ? (
                  <div className="pointer-events-auto flex w-72 flex-col items-center gap-3 rounded-xl border border-dashed border-border-strong bg-surface-raised p-6 text-center shadow-sm">
                    <span className="flex size-10 items-center justify-center rounded-xl border border-border bg-surface-inset text-on-surface-secondary">
                      <Glyph name="box" size={18} />
                    </span>
                    {canWrite ? (
                      <button
                        type="button"
                        className={PRIMARY}
                        onClick={() => setDialog({ kind: "service" })}
                      >
                        <Glyph name="plus" size={13} />
                        <T>Add a service</T>
                      </button>
                    ) : (
                      <p className="text-sm text-on-surface-tertiary">
                        <T>No services yet</T>
                      </p>
                    )}
                  </div>
                ) : null
              }
              footer={
                inFlight ? (
                  <ReleaseStrip release={inFlight} onOpen={() => openPlan(inFlight.id)} />
                ) : null
              }
            />
          )}

          {view === "canvas" && selectedService ? (
            <ServiceDrawer
              key={selectedService.id}
              service={selectedService}
              onClose={() => setSelected(null)}
            />
          ) : null}
          {view === "canvas" && selectedDatabase ? (
            <DatabaseDrawer
              key={selectedDatabase.id}
              database={selectedDatabase}
              onClose={() => setSelected(null)}
            />
          ) : null}
          {view === "canvas" && selected === INTERNET_NODE_ID && environment ? (
            <EnvironmentDrawer
              key={environment.id}
              environment={environment}
              initialTab={envTab}
              onClose={() => setSelected(null)}
              onDeleted={() => {
                setSelected(null);
                onEnvironmentChange(undefined);
              }}
            />
          ) : null}
        </div>
      </div>

      {dialog?.kind === "service" ? (
        <AddServiceModal
          onClose={() => setDialog(null)}
          onCreated={(service) => {
            setDialog(null);
            setView("canvas");
            setSelected(serviceNodeId(service.id));
          }}
        />
      ) : null}
      {dialog?.kind === "database" ? <AddDatabaseModal onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === "environment" ? (
        <NewEnvironmentModal
          client={client}
          projectId={projectId}
          onClose={() => setDialog(null)}
          onCreated={(created) => {
            setDialog(null);
            void load();
            onEnvironmentChange(created.id);
          }}
        />
      ) : null}
      {dialog?.kind === "plan" ? (
        <PlanDialog releaseId={dialog.releaseId} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === "config" ? (
        <ConfigDialog client={client} projectId={projectId} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === "delete" ? (
        <ConfirmDeleteModal
          kind={gt("project")}
          name={detail.project.name}
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await client.deleteProject(projectId);
            setDialog(null);
            onProjectDeleted();
          }}
        />
      ) : null}
    </ProjectScopeProvider>
  );
}
