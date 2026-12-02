import { useEffect, useId, useRef, useState } from "react";
import { T, useGT, useLocale } from "gt-react";
import type { HostingLogLine, HostingService } from "@infrawrench/client-core";
import type { HostingLogQuery } from "./client.js";
import { useProjectScope } from "./context.js";
import { ErrorLine, INPUT, SELECT_FIXED, Toggle, errorText } from "./parts.js";

/** Lines kept in view; older ones fall off the top. */
const MAX_LINES = 2000;
/** How often a followed stream asks for what arrived since. */
const FOLLOW_MS = 2_000;

type Level = HostingLogLine["level"];
type Source = HostingLogLine["source"];

const LEVEL_CLASS: Record<Level, string> = {
  debug: "text-on-surface-faint",
  info: "text-on-surface-tertiary",
  warn: "text-warning",
  error: "text-danger",
};

function statusClass(status: number): string {
  if (status >= 500) return "text-danger";
  if (status >= 400) return "text-warning";
  if (status >= 300) return "text-info";
  return "text-success";
}

/**
 * An environment's logs, narrowed to one service: request lines from the
 * router, the service's own output, and build and deploy lines. Following
 * reads what arrived since the last cursor every couple of seconds, only
 * while this view is open.
 */
export function LogsTab({ service }: { service?: HostingService | undefined }) {
  const gt = useGT();
  const locale = useLocale();
  const { client, projectId, environment, placements } = useProjectScope();
  const placementLabel = (key: string) => placements?.find((p) => p.key === key)?.label ?? key;
  const searchId = useId();
  const levelId = useId();
  const sourceId = useId();
  const [lines, setLines] = useState<HostingLogLine[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);
  const [level, setLevel] = useState<Level | "">("");
  const [source, setSource] = useState<Source | "">("");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const cursor = useRef<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const environmentId = environment?.id ?? null;
  const serviceId = service?.id;

  // Typing settles before it refetches.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (!environmentId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    cursor.current = null;
    setLines([]);
    setLoaded(false);
    const base: HostingLogQuery = {
      ...(serviceId ? { serviceId } : {}),
      ...(level ? { level } : {}),
      ...(source ? { source } : {}),
      ...(query ? { q: query } : {}),
    };
    const read = async (first: boolean) => {
      try {
        const page = await client.logs(projectId, environmentId, {
          ...base,
          ...(cursor.current ? { after: cursor.current } : {}),
          limit: first ? 500 : 1000,
        });
        if (cancelled) return;
        cursor.current = page.cursor ?? cursor.current;
        if (page.lines.length > 0) {
          setLines((prev) => {
            const next = first ? page.lines : [...prev, ...page.lines];
            return next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
          });
        }
        setError(null);
      } catch (e) {
        if (!cancelled) setError(errorText(e, gt("Could not load logs.")));
      } finally {
        if (!cancelled) {
          setLoaded(true);
          if (follow) timer = setTimeout(() => void read(false), FOLLOW_MS);
        }
      }
    };
    void read(true);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [client, projectId, environmentId, serviceId, level, source, query, follow, gt]);

  useEffect(() => {
    if (!follow) return;
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines, follow]);

  const time = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  return (
    <div className="flex h-full min-h-[24rem] flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={searchId} className="sr-only">
          {gt("Search logs")}
        </label>
        <input
          id={searchId}
          className={`${INPUT} min-w-40 flex-1`}
          value={search}
          placeholder={gt("Search")}
          onChange={(e) => setSearch(e.target.value)}
        />
        <label htmlFor={levelId} className="sr-only">
          {gt("Level")}
        </label>
        <select
          id={levelId}
          className={`${SELECT_FIXED} w-32`}
          value={level}
          onChange={(e) => setLevel(e.target.value as Level | "")}
        >
          <option value="">{gt("All levels")}</option>
          <option value="debug">{gt("Debug")}</option>
          <option value="info">{gt("Info")}</option>
          <option value="warn">{gt("Warning")}</option>
          <option value="error">{gt("Error")}</option>
        </select>
        <label htmlFor={sourceId} className="sr-only">
          {gt("Source")}
        </label>
        <select
          id={sourceId}
          className={`${SELECT_FIXED} w-36`}
          value={source}
          onChange={(e) => setSource(e.target.value as Source | "")}
        >
          <option value="">{gt("All sources")}</option>
          <option value="request">{gt("Requests")}</option>
          <option value="app">{gt("App output")}</option>
          <option value="build">{gt("Build")}</option>
          <option value="deploy">{gt("Deploy")}</option>
        </select>
        <Toggle checked={follow} onChange={setFollow} label={gt("Follow")} />
      </div>
      <ErrorLine message={error} />
      <div
        ref={scroller}
        role="log"
        aria-live={follow ? "polite" : "off"}
        aria-label={gt("Log lines")}
        className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-surface-sunken p-2 font-mono text-[11px] leading-5"
      >
        {loaded && lines.length === 0 ? (
          <p className="p-2 font-sans text-xs text-on-surface-faint">
            <T>No log lines</T>
          </p>
        ) : null}
        {lines.map((line, i) => (
          <div key={`${line.at}:${i}`} className="flex gap-2 whitespace-pre-wrap break-all">
            <span className="flex-shrink-0 text-on-surface-faint">
              {time.format(Date.parse(line.at))}
            </span>
            <span className={`w-10 flex-shrink-0 uppercase ${LEVEL_CLASS[line.level]}`}>
              {line.level}
            </span>
            {line.request ? (
              <span className="min-w-0 text-on-surface-secondary">
                <span className="font-semibold">{line.request.method}</span>{" "}
                <span className={statusClass(line.request.status)}>{line.request.status}</span>{" "}
                {line.request.path}{" "}
                <span className="text-on-surface-faint">
                  {Math.round(line.request.durationMs)}ms
                </span>
                {line.placementKey && line.placementKey !== "infrawrench" ? (
                  <span className="text-on-surface-faint">
                    {" "}
                    [{placementLabel(line.placementKey)}]
                  </span>
                ) : null}
              </span>
            ) : (
              <span className="min-w-0 text-on-surface-secondary">
                {!service && line.serviceName ? (
                  <span className="text-on-surface-faint">{line.serviceName} </span>
                ) : null}
                {line.message}
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
