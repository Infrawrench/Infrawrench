/** What each canvas node shows. Rendered inside the node's button, so nothing here is interactive. */
import { useGT } from "gt-react";
import {
  hostingPlacementKey,
  type HostingDatabase,
  type HostingDomain,
  type HostingEnvironment,
  type HostingPlacement,
  type HostingRelease,
  type HostingReleaseTarget,
  type HostingService,
} from "@infrawrench/client-core";
import type { HostingPlacementOption } from "./client.js";
import { hostOf, shortSha } from "./graph.js";
import { Glyph, databaseGlyph, serviceGlyph } from "./icons.js";
import {
  Chip,
  StatusDot,
  toneOfTarget,
  useHostingLabels,
  useRelativeTime,
  type Tone,
} from "./parts.js";

/** A provider's logo at text size, from its manifest (trusted bundled metadata). */
export function PluginGlyph({ svg, size = 12 }: { svg: string | undefined; size?: number }) {
  if (!svg) return <Glyph name="globe" size={size} />;
  return (
    <span
      aria-hidden="true"
      className="inline-flex flex-shrink-0 [&>svg]:h-full [&>svg]:w-full"
      style={{ width: size, height: size }}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

/** "Infrawrench" with our mark, or the account's plugin logo and name. */
export function PlacementBadge({
  placement,
  options,
  logos,
}: {
  placement: HostingPlacement;
  options: readonly HostingPlacementOption[] | null;
  logos: Readonly<Record<string, string>>;
}) {
  const gt = useGT();
  if (placement.kind === "infrawrench") {
    return (
      <Chip title={gt("Infrawrench")}>
        <Glyph name="rocket" size={11} />
        {gt("Infrawrench")}
      </Chip>
    );
  }
  const option = options?.find((o) => o.key === hostingPlacementKey(placement));
  const name = option?.accountName ?? option?.label ?? placement.pluginId;
  const title = option?.targetLabel ? `${name} · ${option.targetLabel}` : name;
  return (
    <Chip title={title}>
      <PluginGlyph svg={logos[placement.pluginId]} size={11} />
      <span className="truncate">{name}</span>
    </Chip>
  );
}

export function placementLabel(
  placement: HostingPlacement,
  options: readonly HostingPlacementOption[] | null,
  infrawrench: string,
): string {
  if (placement.kind === "infrawrench") return infrawrench;
  const option = options?.find((o) => o.key === hostingPlacementKey(placement));
  return option?.label ?? `${placement.pluginId} ${placement.target}`;
}

export function ServiceNodeCard({
  service,
  target,
  release,
  options,
  logos,
}: {
  service: HostingService;
  target: HostingReleaseTarget | null;
  release: HostingRelease | null;
  options: readonly HostingPlacementOption[] | null;
  logos: Readonly<Record<string, string>>;
}) {
  const gt = useGT();
  const labels = useHostingLabels();
  const relative = useRelativeTime();
  const tone: Tone = target ? toneOfTarget(target.status) : "neutral";
  const statusText = target ? labels.targetStatus[target.status] : gt("Not deployed");
  const region = target?.region ?? service.placement.region ?? null;
  const scaling = service.scaling;
  const instances =
    scaling.minInstances === scaling.maxInstances
      ? `${scaling.minInstances}`
      : `${scaling.minInstances}-${scaling.maxInstances}`;
  const sha = shortSha(release?.commitSha);
  return (
    <div className="flex h-full flex-col gap-2 p-3">
      <div className="flex items-center gap-2">
        <span className="flex size-7 flex-shrink-0 items-center justify-center rounded-lg border border-border bg-surface-inset text-on-surface-secondary">
          <Glyph name={serviceGlyph(target?.runtime, service.shape)} size={15} />
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-on-surface">
          {service.name}
        </span>
        <StatusDot
          tone={tone}
          pulse={target?.status === "uploading" || target?.status === "pending"}
          label={statusText}
        />
      </div>
      <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-on-surface-tertiary">
        {sha ? (
          <>
            <Glyph name="commit" size={12} />
            <span className="font-mono">{sha}</span>
            <span aria-hidden="true">·</span>
            <span className="truncate">{relative(release?.liveAt ?? release?.createdAt)}</span>
          </>
        ) : (
          <span className="truncate">{statusText}</span>
        )}
      </div>
      <div className="mt-auto flex min-w-0 flex-wrap items-center gap-1">
        <PlacementBadge placement={service.placement} options={options} logos={logos} />
        {region ? (
          <Chip title={gt("Region")}>
            <Glyph name="pin" size={11} />
            {region}
          </Chip>
        ) : null}
        {service.shape !== "static" ? (
          <Chip title={gt("Scaling")}>
            <Glyph name="scale" size={11} />
            {scaling.policy === "fluid" ? gt("Fluid") : gt("Persistent")} {instances}
          </Chip>
        ) : null}
      </div>
    </div>
  );
}

export function DatabaseNodeCard({
  database,
  logos,
}: {
  database: HostingDatabase;
  logos: Readonly<Record<string, string>>;
}) {
  const gt = useGT();
  const labels = useHostingLabels();
  const tone: Tone =
    database.status === "ready"
      ? "success"
      : database.status === "failed"
        ? "danger"
        : database.status === "deleting"
          ? "neutral"
          : "warning";
  return (
    <div className="flex h-full flex-col gap-2 p-3">
      <div className="flex items-center gap-2">
        <span className="flex size-7 flex-shrink-0 items-center justify-center rounded-lg border border-border bg-surface-inset text-on-surface-secondary">
          <Glyph name={databaseGlyph(database.kind)} size={15} />
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-on-surface">
          {database.name}
        </span>
        <StatusDot
          tone={tone}
          pulse={database.status === "creating" || database.status === "moving"}
          label={database.statusMessage ?? database.status}
        />
      </div>
      <div className="mt-auto flex min-w-0 flex-wrap items-center gap-1">
        <Chip>
          <PluginGlyph svg={logos[database.pluginId]} size={11} />
          {labels.source[database.source]}
        </Chip>
        {database.region ? (
          <Chip title={gt("Region")}>
            <Glyph name="pin" size={11} />
            {database.region}
          </Chip>
        ) : null}
      </div>
    </div>
  );
}

export function InternetNodeCard({
  environment,
  domains,
}: {
  environment: HostingEnvironment | null;
  domains: readonly HostingDomain[];
}) {
  const gt = useGT();
  const hosts = [
    ...(environment ? [hostOf(environment.url)] : []),
    ...domains
      .filter((d) => d.environmentId === environment?.id && d.kind === "custom")
      .map((d) => d.hostname),
  ];
  return (
    <div className="flex h-full flex-col gap-2 p-3">
      <div className="flex items-center gap-2">
        <span className="flex size-7 flex-shrink-0 items-center justify-center rounded-lg border border-border bg-surface-inset text-on-surface-secondary">
          <Glyph name="globe" size={15} />
        </span>
        <span className="text-sm font-semibold text-on-surface">{gt("Internet")}</span>
      </div>
      <ul className="min-w-0 space-y-0.5">
        {hosts.slice(0, 3).map((h) => (
          <li key={h} className="truncate font-mono text-[11px] text-on-surface-tertiary">
            {h}
          </li>
        ))}
        {hosts.length > 3 ? (
          <li className="text-[11px] text-on-surface-faint">+{hosts.length - 3}</li>
        ) : null}
      </ul>
    </div>
  );
}
