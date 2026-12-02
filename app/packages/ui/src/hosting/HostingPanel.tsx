import { useCallback, useEffect, useState } from "react";
import { T, Var, useGT } from "gt-react";
import { useLiveRefresh } from "../live/index.js";
import type { HostingClient, HostingLocationCatalog, HostingProjectSummary } from "./client.js";
import { hostOf } from "./graph.js";
import { Glyph } from "./icons.js";
import { NewProjectModal } from "./NewProjectModal.js";
import {
  CARD,
  Chip,
  ErrorLine,
  PRIMARY,
  StatusDot,
  errorText,
  toneOfRelease,
  useHostingLabels,
  useRelativeTime,
} from "./parts.js";

export interface HostingPanelProps {
  client: HostingClient;
  /** `hosting:write`: whether to offer "New project". The server enforces regardless. */
  canWrite: boolean;
  onOpenProject: (projectId: string, name: string) => void;
  onOpenUrl: (url: string) => void;
}

/** The "hosting" tab: every project of the organization as a card. */
export function HostingPanel({ client, canWrite, onOpenProject, onOpenUrl }: HostingPanelProps) {
  const gt = useGT();
  const [projects, setProjects] = useState<HostingProjectSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [catalog, setCatalog] = useState<HostingLocationCatalog | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await client.listProjects();
      setProjects(list);
      setError(null);
    } catch (e) {
      setError(errorText(e, gt("Could not load projects.")));
    }
  }, [client, gt]);

  useEffect(() => {
    void load();
  }, [load]);
  useLiveRefresh("hosting", {}, load, { fallbackMs: 5_000 });

  useEffect(() => {
    if (!creating || catalog) return;
    client.locations().then(setCatalog, () => {});
  }, [client, creating, catalog]);

  return (
    <div className="mx-auto max-w-6xl p-6">
      <div className="mb-5 flex items-center justify-between gap-3">
        <h1 className="text-lg font-semibold text-on-surface">
          <T>Hosting</T>
        </h1>
        {canWrite ? (
          <button type="button" className={PRIMARY} onClick={() => setCreating(true)}>
            <Glyph name="plus" size={14} />
            <T>New project</T>
          </button>
        ) : null}
      </div>
      <ErrorLine message={error} />
      {projects === null && !error ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className={`${CARD} h-36 animate-pulse`} />
          ))}
        </div>
      ) : null}
      {projects && projects.length === 0 ? (
        <div
          className={`${CARD} flex flex-col items-center justify-center gap-3 px-6 py-16 text-center`}
        >
          <span className="flex size-10 items-center justify-center rounded-full border border-border bg-surface-inset text-on-surface-tertiary">
            <Glyph name="rocket" size={18} />
          </span>
          <p className="text-sm text-on-surface-secondary">
            <T>No projects yet</T>
          </p>
          {canWrite ? (
            <button type="button" className={PRIMARY} onClick={() => setCreating(true)}>
              <Glyph name="plus" size={14} />
              <T>New project</T>
            </button>
          ) : null}
        </div>
      ) : null}
      {projects && projects.length > 0 ? (
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {projects.map((p) => (
            <li key={p.project.id}>
              <ProjectCard summary={p} onOpen={onOpenProject} onOpenUrl={onOpenUrl} />
            </li>
          ))}
        </ul>
      ) : null}
      {creating ? (
        <NewProjectModal
          client={client}
          catalog={catalog}
          onClose={() => setCreating(false)}
          onCreated={(detail) => {
            setCreating(false);
            void load();
            onOpenProject(detail.project.id, detail.project.name);
          }}
        />
      ) : null}
    </div>
  );
}

function ProjectCard({
  summary,
  onOpen,
  onOpenUrl,
}: {
  summary: HostingProjectSummary;
  onOpen: (projectId: string, name: string) => void;
  onOpenUrl: (url: string) => void;
}) {
  const gt = useGT();
  const labels = useHostingLabels();
  const relative = useRelativeTime();
  const { project, production } = summary;
  const status = production?.releaseStatus ?? null;
  return (
    <div
      className={`${CARD} group relative flex h-full flex-col gap-3 p-4 transition-colors hover:border-border-strong`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-on-surface">
            {/* The whole card is the target; the link's box is stretched over it. */}
            <button
              type="button"
              className="text-left after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-border-strong"
              onClick={() => onOpen(project.id, project.name)}
            >
              {project.name}
            </button>
          </h2>
          <p className="mt-0.5 flex items-center gap-1 truncate text-xs text-on-surface-tertiary">
            <Glyph name="branch" size={12} />
            <span className="truncate">
              {project.repository ?? gt("No repository")} · {project.productionBranch}
            </span>
          </p>
        </div>
        <Chip tone={toneOfRelease(status)}>
          <StatusDot
            tone={toneOfRelease(status)}
            pulse={status === "building" || status === "deploying"}
          />
          {status ? labels.releaseStatus[status] : gt("Not deployed")}
          {production?.releaseNumber ? ` #${production.releaseNumber}` : ""}
        </Chip>
      </div>
      {production?.url ? (
        <button
          type="button"
          // Above the stretched card button.
          className="relative z-10 flex w-fit max-w-full items-center gap-1 truncate text-xs text-on-surface-secondary hover:text-on-surface hover:underline"
          onClick={() => onOpenUrl(production.url)}
        >
          <Glyph name="globe" size={12} />
          <span className="truncate">{hostOf(production.url)}</span>
          <Glyph name="external" size={11} />
        </button>
      ) : null}
      <div className="mt-auto flex items-center justify-between text-xs text-on-surface-tertiary">
        <span>
          <T>
            <Var>{summary.serviceCount}</Var> services · <Var>{summary.environmentCount}</Var>{" "}
            environments
          </T>
        </span>
        {production?.liveAt ? <span>{relative(production.liveAt)}</span> : null}
      </div>
    </div>
  );
}
