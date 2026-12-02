import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { T, Var, useGT, useLocale } from "gt-react";
import {
  HOSTING_SERVICE_SHAPES,
  hostingPlacementKey,
  nextHostingCronRun,
  validateHostingCronSchedule,
  type HostingBuildConfig,
  type HostingHealthCheck,
  type HostingLocation,
  type HostingPlacement,
  type HostingScaling,
  type HostingService,
  type HostingServiceShape,
  type HostingTargetLimits,
} from "@infrawrench/client-core";
import { ConfirmDeleteModal } from "../components/ConfirmDeleteModal.js";
import type { HostingPlacementOption, HostingServiceInput } from "./client.js";
import { useProjectScope } from "./context.js";
import { LocationPicker } from "./LocationPicker.js";
import { PluginGlyph } from "./nodes.js";
import {
  DANGER,
  ErrorLine,
  INPUT,
  LABEL,
  PRIMARY,
  SECONDARY,
  SECTION_TITLE,
  SELECT,
  Segmented,
  errorText,
  formatKm,
  useHostingLabels,
} from "./parts.js";

interface Draft {
  name: string;
  shape: HostingServiceShape;
  build: HostingBuildConfig;
  scaling: HostingScaling;
  port: string;
  healthPath: string;
  healthTimeout: string;
  schedule: string;
  placementKey: string;
  region: string;
  location: HostingLocation | null;
}

function draftOf(service: HostingService): Draft {
  return {
    name: service.name,
    shape: service.shape,
    build: { ...service.build },
    scaling: { ...service.scaling },
    port: service.port === null ? "" : String(service.port),
    healthPath: service.healthCheck?.path ?? "",
    healthTimeout: String(service.healthCheck?.timeoutSeconds ?? 30),
    schedule: service.schedule ?? "",
    placementKey: hostingPlacementKey(service.placement),
    region: service.placement.region ?? "",
    location: service.location,
  };
}

function orNull(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim();
  return trimmed === "" ? null : trimmed;
}

function placementFor(
  key: string,
  region: string,
  options: readonly HostingPlacementOption[] | null,
  current: HostingPlacement,
): HostingPlacement {
  const base =
    options?.find((o) => o.key === key)?.placement ??
    (key === hostingPlacementKey(current) ? current : ({ kind: "infrawrench" } as const));
  return { ...base, region: region || null };
}

function inputOf(
  draft: Draft,
  service: HostingService,
  options: readonly HostingPlacementOption[] | null,
): HostingServiceInput {
  const port = Number.parseInt(draft.port, 10);
  const timeout = Number.parseInt(draft.healthTimeout, 10);
  const healthCheck: HostingHealthCheck | null = orNull(draft.healthPath)
    ? { path: draft.healthPath.trim(), timeoutSeconds: Number.isFinite(timeout) ? timeout : 30 }
    : null;
  const scaling: HostingScaling =
    draft.scaling.policy === "fluid"
      ? { ...draft.scaling, minInstances: 0 }
      : { ...draft.scaling, minInstances: Math.max(1, draft.scaling.minInstances) };
  return {
    name: draft.name.trim(),
    shape: draft.shape,
    build: {
      path: draft.build.path.trim() || ".",
      command: orNull(draft.build.command),
      outputDir: orNull(draft.build.outputDir),
      dockerfile: orNull(draft.build.dockerfile),
      start: orNull(draft.build.start),
    },
    scaling,
    port: Number.isFinite(port) ? port : null,
    healthCheck,
    schedule: draft.shape === "cron" ? orNull(draft.schedule) : null,
    placement: placementFor(draft.placementKey, draft.region, options, service.placement),
    location: draft.location,
  };
}

function Field({ label, id, children }: { label: string; id: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className={LABEL}>
        {label}
      </label>
      {children}
    </div>
  );
}

/** A cron schedule's next run in UTC, or that it does not parse. */
function ScheduleHint({ schedule, locale }: { schedule: string; locale: string }) {
  const text = schedule.trim().replace(/\s+/g, " ");
  const problem = text ? validateHostingCronSchedule(text) : null;
  const next = useMemo(
    () => (text && !problem ? nextHostingCronRun(text, new Date()) : null),
    [text, problem],
  );
  if (problem) {
    return (
      <p className="mt-1 text-xs text-danger">
        <T>Not a five-field cron schedule.</T>
      </p>
    );
  }
  if (!next) return null;
  const when = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(next);
  return (
    <p className="mt-1 text-xs text-on-surface-faint">
      <T>
        Next run <Var>{when}</Var> UTC
      </T>
    </p>
  );
}

/** What a placement can carry, in a few words. */
function useLimitsText(): (limits: HostingTargetLimits) => string {
  const gt = useGT();
  const locale = useLocale();
  return (limits) => {
    const parts = [
      limits.websockets ? gt("WebSockets") : gt("No WebSockets"),
      limits.streaming ? gt("Streaming") : gt("No streaming"),
    ];
    if (limits.maxRequestBodyBytes !== null) {
      const mb = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(
        limits.maxRequestBodyBytes / (1024 * 1024),
      );
      parts.push(gt("Bodies up to {mb} MB", { mb }));
    }
    if (limits.maxDurationSeconds !== null) {
      parts.push(gt("Requests up to {seconds} s", { seconds: limits.maxDurationSeconds }));
    }
    return parts.join(" · ");
  };
}

/** Everything about one service: shape, build, port, checks, scaling, where it runs. */
export function ServiceSettingsTab({
  service,
  onDeleted,
}: {
  service: HostingService;
  onDeleted: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const labels = useHostingLabels();
  const limitsText = useLimitsText();
  const { client, projectId, placements, catalog, limits, canWrite, reload, logos } =
    useProjectScope();
  const [draft, setDraft] = useState<Draft>(() => draftOf(service));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const ids = {
    name: useId(),
    shape: useId(),
    path: useId(),
    command: useId(),
    outputDir: useId(),
    dockerfile: useId(),
    start: useId(),
    port: useId(),
    healthPath: useId(),
    healthTimeout: useId(),
    schedule: useId(),
    min: useId(),
    max: useId(),
    concurrency: useId(),
    memory: useId(),
    cpus: useId(),
    placement: useId(),
    region: useId(),
  };

  // A change saved elsewhere (another tab, the CLI) resets the form.
  useEffect(() => {
    setDraft(draftOf(service));
  }, [service]);
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 2000);
    return () => clearTimeout(timer);
  }, [saved]);

  const original = useMemo(() => JSON.stringify(draftOf(service)), [service]);
  const dirty = JSON.stringify(draft) !== original;
  const disabled = !canWrite || saving;
  const option = placements?.find((o) => o.key === draft.placementKey) ?? null;
  const persistentAllowed = limits?.persistentAllowed !== false;
  const scaling = draft.scaling;

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));
  const setBuild = (key: keyof HostingBuildConfig, value: string) =>
    setDraft((d) => ({ ...d, build: { ...d.build, [key]: value } }));
  const setScaling = <K extends keyof HostingScaling>(key: K, value: HostingScaling[K]) =>
    setDraft((d) => ({ ...d, scaling: { ...d.scaling, [key]: value } }));
  const setNumber = (
    key: "minInstances" | "maxInstances" | "targetConcurrency" | "memoryMb",
    raw: string,
  ) => {
    const n = Number.parseInt(raw, 10);
    if (Number.isFinite(n)) setScaling(key, n);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await client.updateService(projectId, service.id, inputOf(draft, service, placements));
      await reload();
      setSaved(true);
    } catch (e) {
      setError(errorText(e, gt("Could not save the service.")));
    } finally {
      setSaving(false);
    }
  };

  const showPort = draft.shape === "request" || draft.shape === "always-on";
  const memoryOptions = option?.memoryOptionsMb ?? [];

  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <section className="space-y-3">
        <h3 className={SECTION_TITLE}>{gt("Service")}</h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={gt("Name")} id={ids.name}>
            <input
              id={ids.name}
              className={INPUT}
              disabled={disabled}
              value={draft.name}
              onChange={(e) =>
                set("name", e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"))
              }
            />
          </Field>
          <Field label={gt("Shape")} id={ids.shape}>
            <select
              id={ids.shape}
              className={SELECT}
              disabled={disabled}
              value={draft.shape}
              onChange={(e) => set("shape", e.target.value as HostingServiceShape)}
            >
              {HOSTING_SERVICE_SHAPES.map((s) => (
                <option key={s} value={s}>
                  {labels.shape[s]}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </section>

      <section className="space-y-3">
        <h3 className={SECTION_TITLE}>{gt("Build")}</h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={gt("Directory")} id={ids.path}>
            <input
              id={ids.path}
              className={INPUT}
              disabled={disabled}
              value={draft.build.path}
              onChange={(e) => setBuild("path", e.target.value)}
              // i18n-ignore: repository path example
              placeholder="apps/web"
            />
          </Field>
          <Field label={gt("Build command")} id={ids.command}>
            <input
              id={ids.command}
              className={INPUT}
              disabled={disabled}
              value={draft.build.command ?? ""}
              onChange={(e) => setBuild("command", e.target.value)}
              placeholder={gt("Detected")}
            />
          </Field>
          <Field label={gt("Output directory")} id={ids.outputDir}>
            <input
              id={ids.outputDir}
              className={INPUT}
              disabled={disabled}
              value={draft.build.outputDir ?? ""}
              onChange={(e) => setBuild("outputDir", e.target.value)}
              placeholder={gt("Detected")}
            />
          </Field>
          <Field label={gt("Dockerfile")} id={ids.dockerfile}>
            <input
              id={ids.dockerfile}
              className={INPUT}
              disabled={disabled}
              value={draft.build.dockerfile ?? ""}
              onChange={(e) => setBuild("dockerfile", e.target.value)}
              // i18n-ignore: file name
              placeholder="Dockerfile"
            />
          </Field>
          <div className="sm:col-span-2">
            <Field label={gt("Start command")} id={ids.start}>
              <input
                id={ids.start}
                className={`${INPUT} font-mono`}
                disabled={disabled}
                value={draft.build.start ?? ""}
                onChange={(e) => setBuild("start", e.target.value)}
                placeholder={gt("The image's own")}
              />
            </Field>
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <h3 className={SECTION_TITLE}>{gt("Runtime")}</h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {showPort ? (
            <Field label={gt("Port")} id={ids.port}>
              <input
                id={ids.port}
                className={INPUT}
                inputMode="numeric"
                disabled={disabled}
                value={draft.port}
                onChange={(e) => set("port", e.target.value.replace(/\D/g, ""))}
                placeholder="8080"
              />
            </Field>
          ) : null}
          {showPort ? (
            <Field label={gt("Health check path")} id={ids.healthPath}>
              <input
                id={ids.healthPath}
                className={INPUT}
                disabled={disabled}
                value={draft.healthPath}
                onChange={(e) => set("healthPath", e.target.value)}
                placeholder="/healthz"
              />
            </Field>
          ) : null}
          {showPort ? (
            <Field label={gt("Health check timeout (s)")} id={ids.healthTimeout}>
              <input
                id={ids.healthTimeout}
                className={INPUT}
                inputMode="numeric"
                disabled={disabled || !draft.healthPath.trim()}
                value={draft.healthTimeout}
                onChange={(e) => set("healthTimeout", e.target.value.replace(/\D/g, ""))}
              />
            </Field>
          ) : null}
          {draft.shape === "cron" ? (
            <div className="sm:col-span-3">
              <Field label={gt("Schedule (UTC)")} id={ids.schedule}>
                <input
                  id={ids.schedule}
                  className={`${INPUT} font-mono`}
                  disabled={disabled}
                  value={draft.schedule}
                  onChange={(e) => set("schedule", e.target.value)}
                  placeholder="0 * * * *"
                />
              </Field>
              <ScheduleHint schedule={draft.schedule} locale={locale} />
            </div>
          ) : null}
        </div>
      </section>

      <section className="space-y-3">
        <h3 className={SECTION_TITLE}>{gt("Scaling")}</h3>
        <Segmented
          label={gt("Scaling policy")}
          value={scaling.policy}
          disabled={disabled}
          onChange={(policy) =>
            setDraft((d) => ({
              ...d,
              scaling: {
                ...d.scaling,
                policy,
                minInstances: policy === "fluid" ? 0 : Math.max(1, d.scaling.minInstances),
              },
            }))
          }
          options={[
            { id: "fluid", label: gt("Fluid") },
            {
              id: "persistent",
              label: gt("Persistent"),
              disabled: !persistentAllowed && scaling.policy !== "persistent",
              title: persistentAllowed
                ? gt("Always at least one instance, billed on reserved size")
                : gt("Persistent compute needs a paid plan or a verified card"),
            },
          ]}
        />
        {!persistentAllowed ? (
          <p className="text-xs text-on-surface-faint">
            <T>Persistent compute needs a paid plan or a verified card.</T>
          </p>
        ) : null}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <Field label={gt("Min")} id={ids.min}>
            <input
              id={ids.min}
              type="number"
              min={scaling.policy === "fluid" ? 0 : 1}
              className={INPUT}
              disabled={disabled || scaling.policy === "fluid"}
              value={scaling.policy === "fluid" ? 0 : scaling.minInstances}
              onChange={(e) => setNumber("minInstances", e.target.value)}
            />
          </Field>
          <Field label={gt("Max")} id={ids.max}>
            <input
              id={ids.max}
              type="number"
              min={1}
              className={INPUT}
              disabled={disabled}
              value={scaling.maxInstances}
              onChange={(e) => setNumber("maxInstances", e.target.value)}
            />
          </Field>
          <Field label={gt("Concurrency")} id={ids.concurrency}>
            <input
              id={ids.concurrency}
              type="number"
              min={1}
              className={INPUT}
              disabled={disabled}
              value={scaling.targetConcurrency}
              onChange={(e) => setNumber("targetConcurrency", e.target.value)}
            />
          </Field>
          <Field label={gt("Memory (MiB)")} id={ids.memory}>
            {memoryOptions.length > 0 ? (
              <select
                id={ids.memory}
                className={SELECT}
                disabled={disabled}
                value={scaling.memoryMb}
                onChange={(e) => setNumber("memoryMb", e.target.value)}
              >
                {(memoryOptions.includes(scaling.memoryMb)
                  ? memoryOptions
                  : [scaling.memoryMb, ...memoryOptions]
                ).map((mb) => (
                  <option key={mb} value={mb}>
                    {mb}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id={ids.memory}
                type="number"
                min={128}
                step={128}
                className={INPUT}
                disabled={disabled}
                value={scaling.memoryMb}
                onChange={(e) => setNumber("memoryMb", e.target.value)}
              />
            )}
          </Field>
          <Field label={gt("vCPUs")} id={ids.cpus}>
            <input
              id={ids.cpus}
              type="number"
              min={0.25}
              step={0.25}
              className={INPUT}
              disabled={disabled}
              value={scaling.cpus}
              onChange={(e) => {
                const n = Number.parseFloat(e.target.value);
                if (Number.isFinite(n)) setScaling("cpus", n);
              }}
            />
          </Field>
        </div>
      </section>

      <section className="space-y-3">
        <h3 className={SECTION_TITLE}>{gt("Where it runs")}</h3>
        <Field label={gt("Placement")} id={ids.placement}>
          <select
            id={ids.placement}
            className={SELECT}
            disabled={disabled || !placements}
            value={draft.placementKey}
            onChange={(e) => setDraft((d) => ({ ...d, placementKey: e.target.value, region: "" }))}
          >
            {!placements ? <option value={draft.placementKey}>{gt("Loading...")}</option> : null}
            {placements?.map((o) => (
              <option key={o.key} value={o.key}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
        {option ? (
          <div className="flex items-start gap-2 rounded-md border border-border bg-surface-inset px-3 py-2 text-xs text-on-surface-tertiary">
            {option.pluginId ? <PluginGlyph svg={logos[option.pluginId]} size={14} /> : null}
            <span>{limitsText(option.limits)}</span>
          </div>
        ) : null}
        <Field label={gt("Region")} id={ids.region}>
          <select
            id={ids.region}
            className={SELECT}
            disabled={disabled || !option}
            value={draft.region}
            onChange={(e) => set("region", e.target.value)}
          >
            <option value="">{gt("Nearest to the location")}</option>
            {option?.regions
              .slice()
              .sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity))
              .map((r) => {
                const km = formatKm(r.distanceKm, locale);
                return (
                  <option key={r.id} value={r.id}>
                    {km ? `${r.label} (${km})` : r.label}
                  </option>
                );
              })}
          </select>
        </Field>
        <LocationPicker
          catalog={catalog}
          value={draft.location}
          disabled={disabled}
          inheritLabel={gt("Same as the environment")}
          onChange={(next) => set("location", next)}
        />
      </section>

      <ErrorLine message={error} />
      {canWrite ? (
        <div className="flex items-center justify-end gap-2">
          {saved ? (
            <span className="text-xs text-success" role="status">
              <T>Saved. Takes effect on the next deploy.</T>
            </span>
          ) : null}
          <button
            type="button"
            className={SECONDARY}
            disabled={!dirty || saving}
            onClick={() => setDraft(draftOf(service))}
          >
            <T>Discard</T>
          </button>
          <button
            type="submit"
            className={PRIMARY}
            disabled={!dirty || saving || !draft.name.trim()}
          >
            {saving ? gt("Saving...") : gt("Save")}
          </button>
        </div>
      ) : null}

      {canWrite ? (
        <section className="space-y-2 rounded-lg border border-border p-3">
          <h3 className={SECTION_TITLE}>{gt("Danger zone")}</h3>
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-on-surface-secondary">
              <T>Delete this service from every environment.</T>
            </p>
            <button type="button" className={DANGER} onClick={() => setDeleting(true)}>
              <T>Delete service</T>
            </button>
          </div>
        </section>
      ) : null}
      {deleting ? (
        <ConfirmDeleteModal
          kind={gt("service")}
          name={service.name}
          onClose={() => setDeleting(false)}
          onConfirm={async () => {
            await client.deleteService(projectId, service.id);
            setDeleting(false);
            onDeleted();
            await reload();
          }}
        />
      ) : null}
    </form>
  );
}
