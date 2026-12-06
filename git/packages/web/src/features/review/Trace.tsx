/**
 * What an agent recorded about a version: the ask, its steps, decisions,
 * evidence and doubts. A CI job's note commands are entries too, marked with
 * the job that printed them. An entry is drawn the same above the lines it
 * explains, above its file, and in the list of what is about the whole
 * change.
 */
import type { ReactNode } from "react";
import type {
  PreviewMediaKind,
  TraceAnchor,
  TraceEntry,
  TraceKind,
} from "@infrawrench/git-contract";
import { AppLink } from "../../components/AppLink";
import { Badge } from "../../components/Badge";
import { diffFileId } from "../../components/DiffView";
import { Icon, type IconName } from "../../components/icons";
import { Markdown } from "../../components/Markdown";
import { useRepoRef } from "../../layout/RepoLayout";
import { showBidi } from "../../lib/bidi";
import { paths } from "../../lib/paths";
import { imageSrc } from "../../lib/safe-url";
import { type CiSource, describeLines, previewSlidesOf, traceCiSource } from "./branch";

const KIND: Record<TraceKind, { icon: IconName; label: string; tone: string }> = {
  ask: { icon: "messageSquare", label: "Ask", tone: "text-on-surface-secondary" },
  step: { icon: "gitCommit", label: "Step", tone: "text-on-surface-secondary" },
  decision: { icon: "gitFork", label: "Decision", tone: "text-notice" },
  evidence: { icon: "terminal", label: "Evidence", tone: "text-success" },
  doubt: { icon: "alertCircle", label: "Doubt", tone: "text-warning" },
  note: { icon: "pencil", label: "Note", tone: "text-on-surface-secondary" },
  preview: { icon: "image", label: "Preview", tone: "text-on-surface-secondary" },
};

/** What a piece of a preview is called, and the glyph that stands for one no picture is drawn of. */
export const PREVIEW_KIND: Record<PreviewMediaKind, { icon: IconName; label: string }> = {
  image: { icon: "image", label: "Image" },
  video: { icon: "video", label: "Video" },
  html: { icon: "code", label: "HTML" },
};

/**
 * "CI" and the job a note came from, linking to the line of the run's log
 * that printed it. The same on a finding's card and on a trace entry.
 */
export function CiSourceLabel({ source }: { source: CiSource }) {
  const label = (
    <>
      <Icon name="terminal" size={11} />
      <span className="font-medium">CI</span>
      <span className="min-w-0 truncate font-mono text-[11px]">{showBidi(source.job)}</span>
    </>
  );
  const look = "inline-flex min-w-0 items-center gap-1 text-on-surface-muted";
  return source.href === null ? (
    <span className={look} aria-label={`From CI: ${source.job}`}>
      {label}
    </span>
  ) : (
    <AppLink
      href={source.href}
      className={`${look} hover:underline`}
      aria-label={`From CI: ${source.job}`}
      title="Open the job's log at the line that printed this"
    >
      {label}
    </AppLink>
  );
}

function Evidence({ evidence }: { evidence: NonNullable<TraceEntry["evidence"]> }) {
  const repo = useRepoRef();
  const { command, exitCode, output, ciRunId, url } = evidence;
  const ran = command !== undefined && command !== null && command !== "";
  const said = output !== undefined && output !== null && output !== "";
  return (
    <div className="space-y-1">
      {ran || said ? (
        <div className="overflow-hidden rounded border border-border bg-surface">
          {ran ? (
            <div className="flex items-center gap-2 bg-surface-inset px-2 py-1 font-mono text-[11px]">
              <span aria-hidden="true" className="select-none text-on-surface-faint">
                $
              </span>
              <code className="min-w-0 flex-1 overflow-x-auto whitespace-pre text-on-surface">
                {showBidi(command)}
              </code>
              {exitCode !== undefined && exitCode !== null ? (
                <Badge tone={exitCode === 0 ? "success" : "danger"}>exit {exitCode}</Badge>
              ) : null}
            </div>
          ) : null}
          {said ? (
            <pre className="max-h-44 overflow-auto px-2 py-1.5 font-mono text-[11px] leading-4 text-on-surface-secondary">
              {showBidi(output)}
            </pre>
          ) : null}
        </div>
      ) : null}
      {(ciRunId !== undefined && ciRunId !== null) || (url !== undefined && url !== null) ? (
        <p className="flex flex-wrap gap-x-3 text-xs">
          {ciRunId !== undefined && ciRunId !== null ? (
            <AppLink
              href={paths.ciRun(repo, ciRunId)}
              className="text-on-surface-secondary hover:underline"
            >
              CI run
            </AppLink>
          ) : null}
          {url !== undefined && url !== null ? (
            <AppLink href={url} className="truncate text-on-surface-secondary hover:underline">
              {showBidi(url)}
            </AppLink>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

/**
 * What a `preview` entry shows, small: an image as itself, a video and an
 * HTML document as a labelled chip, each named by its alt text. The carousel
 * at the top of the page (`Previews.tsx`) is where they are looked at.
 */
function PreviewMedia({ entry }: { entry: TraceEntry }) {
  const slides = previewSlidesOf(entry);
  if (slides.length === 0) return null;
  return (
    // Not a list: an entry is already an item of one wherever it is drawn.
    <div role="group" aria-label="Shown" className="flex flex-wrap items-center gap-1.5">
      {slides.map(({ media }) => {
        const own = media.kind === "image" ? imageSrc(media.url) : null;
        const look = PREVIEW_KIND[media.kind];
        return own !== null ? (
          <img
            key={media.url}
            src={own}
            alt={media.alt}
            title={media.alt}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            className="h-10 w-16 rounded border border-border bg-surface-inset object-cover"
          />
        ) : (
          <span
            key={media.url}
            role="img"
            aria-label={`${look.label}: ${media.alt}`}
            title={media.alt}
            className="inline-flex h-10 items-center gap-1 rounded border border-border bg-surface-inset px-2 text-[11px] text-on-surface-secondary"
          >
            <Icon name={look.icon} size={12} />
            {look.label}
          </span>
        );
      })}
    </div>
  );
}

export function TraceEntryView({
  entry,
  where = false,
  renderWhere,
  children,
}: {
  entry: TraceEntry;
  /** Name the files and lines it is about: wherever it is not drawn on them. */
  where?: boolean;
  /** How a file and its lines are named, when not as a link to the file's place in the diff. */
  renderWhere?: (anchor: TraceAnchor) => ReactNode;
  /** What goes under its text: the lines it is about. */
  children?: ReactNode;
}) {
  const repo = useRepoRef();
  const look = KIND[entry.kind];
  const ci = traceCiSource(entry);
  return (
    <div className="flex gap-2 px-3 py-2 text-xs">
      <Icon name={look.icon} size={13} className={`mt-0.5 ${look.tone}`} />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="font-semibold text-on-surface">{look.label}</span>
          {ci !== null ? <CiSourceLabel source={ci} /> : null}
          {where
            ? entry.anchors.map((anchor) => {
                if (renderWhere !== undefined) {
                  return (
                    <span key={`${anchor.path}:${anchor.startLine ?? ""}`} className="min-w-0">
                      {renderWhere(anchor)}
                    </span>
                  );
                }
                const lines = describeLines(anchor.startLine, anchor.endLine);
                return (
                  <a
                    key={`${anchor.path}:${anchor.startLine ?? ""}`}
                    href={`#${diffFileId(anchor.path)}`}
                    className="min-w-0 truncate font-mono text-[11px] text-on-surface-muted hover:underline"
                  >
                    {showBidi(anchor.path)}
                    {lines === null ? "" : `, ${lines.toLowerCase()}`}
                  </a>
                );
              })
            : null}
        </p>
        <Markdown source={entry.body} references={repo} />
        {entry.kind === "preview" ? <PreviewMedia entry={entry} /> : null}
        {/* A CI entry's evidence is its run and line, which its label already links to. */}
        {entry.evidence !== null && ci === null ? <Evidence evidence={entry.evidence} /> : null}
        {children}
      </div>
    </div>
  );
}

/** Entries together, as one block with the agent's mark down its side. */
export function TraceBlock({
  entries,
  where = false,
  label = "From the agent's trace",
  idOf,
}: {
  entries: ReadonlyArray<TraceEntry>;
  where?: boolean;
  label?: string;
  /** An id for each entry's row, where something links to it. */
  idOf?: (entry: TraceEntry) => string;
}) {
  if (entries.length === 0) return null;
  return (
    <ul aria-label={label} className="divide-y divide-border border-l-2 border-notice bg-surface">
      {entries.map((entry) => (
        <li key={entry.id} {...(idOf === undefined ? {} : { id: idOf(entry) })}>
          <TraceEntryView entry={entry} where={where} />
        </li>
      ))}
    </ul>
  );
}
