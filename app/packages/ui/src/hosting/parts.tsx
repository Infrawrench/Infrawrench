/**
 * Small pieces every Hosting screen shares: class strings, status dots, chips,
 * the translated labels of the model's enums, relative times and errors.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useGT, useLocale } from "gt-react";
import type {
  HostingDatabaseSource,
  HostingDeployStep,
  HostingJurisdiction,
  HostingPlanChange,
  HostingPreviewStrategy,
  HostingReleaseStatus,
  HostingReleaseTarget,
  HostingServiceShape,
} from "@infrawrench/client-core";
import { Glyph } from "./icons.js";

export const INPUT =
  "w-full bg-surface-inset border border-border rounded-md px-2.5 py-1.5 text-sm text-on-surface placeholder:text-on-surface-faint focus:outline-none focus:border-border-strong disabled:opacity-60";
export const SELECT = `${INPUT} pr-7`;
/** The same controls without `w-full`, for a row that sizes them itself (`w-32`). */
export const INPUT_FIXED = INPUT.replace("w-full ", "");
export const SELECT_FIXED = `${INPUT_FIXED} pr-7`;
export const LABEL = "block text-xs font-medium text-on-surface-tertiary mb-1";
export const PRIMARY =
  "inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-sm font-medium bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent rounded-md transition-colors";
export const SECONDARY =
  "inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-sm font-medium border border-border bg-surface-raised hover:bg-surface-overlay disabled:opacity-50 text-on-surface-secondary rounded-md transition-colors";
export const GHOST =
  "inline-flex items-center justify-center gap-1.5 px-2 py-1 text-xs font-medium text-on-surface-tertiary hover:text-on-surface hover:bg-surface-overlay disabled:opacity-50 rounded-md transition-colors";
export const DANGER =
  "inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-sm font-medium border border-border text-danger hover:bg-surface-overlay disabled:opacity-50 rounded-md transition-colors";
export const CARD = "rounded-xl border border-border bg-surface-raised";
export const SECTION_TITLE = "text-xs font-semibold uppercase tracking-wide text-on-surface-faint";

/** A failure's message, or `fallback` when it has none. */
export function errorText(e: unknown, fallback: string): string {
  return e instanceof Error && e.message.trim() !== "" ? e.message : fallback;
}

export type Tone = "success" | "warning" | "danger" | "info" | "neutral";

const DOT_TONE: Record<Tone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  info: "bg-info",
  neutral: "bg-on-surface-faint",
};

const TEXT_TONE: Record<Tone, string> = {
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  info: "text-info",
  neutral: "text-on-surface-tertiary",
};

export function StatusDot({
  tone,
  pulse,
  label,
}: {
  tone: Tone;
  pulse?: boolean | undefined;
  /** The dot's meaning for a screen reader; omit when text beside it says it. */
  label?: string | undefined;
}) {
  return (
    <span
      className="relative inline-flex size-2 flex-shrink-0"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {pulse ? (
        <span
          className={`absolute inset-0 rounded-full opacity-60 motion-safe:animate-ping ${DOT_TONE[tone]}`}
        />
      ) : null}
      <span className={`relative inline-flex size-2 rounded-full ${DOT_TONE[tone]}`} />
    </span>
  );
}

export function Chip({
  children,
  title,
  tone,
  className,
}: {
  children: ReactNode;
  title?: string | undefined;
  tone?: Tone | undefined;
  className?: string | undefined;
}) {
  return (
    <span
      title={title}
      className={`inline-flex max-w-full items-center gap-1 truncate rounded-md border border-border bg-surface-inset px-1.5 py-0.5 text-[11px] leading-4 ${tone ? TEXT_TONE[tone] : "text-on-surface-tertiary"} ${className ?? ""}`}
    >
      {children}
    </span>
  );
}

export function toneOfRelease(status: HostingReleaseStatus | null | undefined): Tone {
  switch (status) {
    case "live":
      return "success";
    case "building":
    case "deploying":
    case "planned":
      return "warning";
    case "failed":
      return "danger";
    case "retained":
      return "info";
    default:
      return "neutral";
  }
}

export function toneOfTarget(status: HostingReleaseTarget["status"] | null | undefined): Tone {
  switch (status) {
    case "healthy":
      return "success";
    case "pending":
    case "uploading":
      return "warning";
    case "unhealthy":
      return "danger";
    default:
      return "neutral";
  }
}

export function toneOfChange(change: HostingPlanChange): Tone {
  switch (change) {
    case "add":
      return "success";
    case "change":
      return "warning";
    case "remove":
      return "danger";
    default:
      return "neutral";
  }
}

/** The translated words for the hosting model's enums. */
export function useHostingLabels() {
  const gt = useGT();
  return useMemo(() => {
    const releaseStatus: Record<HostingReleaseStatus, string> = {
      building: gt("Building"),
      planned: gt("Planned"),
      deploying: gt("Deploying"),
      live: gt("Live"),
      retained: gt("Retained"),
      pruned: gt("Pruned"),
      failed: gt("Failed"),
      cancelled: gt("Cancelled"),
    };
    const targetStatus: Record<HostingReleaseTarget["status"], string> = {
      pending: gt("Pending"),
      uploading: gt("Uploading"),
      healthy: gt("Healthy"),
      unhealthy: gt("Unhealthy"),
      pruned: gt("Pruned"),
    };
    const step: Record<HostingDeployStep, string> = {
      build: gt("Build"),
      plan: gt("Plan"),
      provision: gt("Provision"),
      expand: gt("Expand"),
      upload: gt("Upload"),
      flip: gt("Flip"),
      retain: gt("Retain"),
    };
    const shape: Record<HostingServiceShape, string> = {
      request: gt("Request-driven"),
      "always-on": gt("Always on"),
      worker: gt("Background worker"),
      cron: gt("Cron"),
      static: gt("Static"),
    };
    const source: Record<HostingDatabaseSource, string> = {
      provisioned: gt("Provisioned"),
      provider: gt("Your account"),
      attached: gt("Attached"),
    };
    const preview: Record<HostingPreviewStrategy, string> = {
      branch: gt("A branch per preview"),
      empty: gt("An empty database per preview"),
      shared: gt("Shared with production"),
    };
    const change: Record<HostingPlanChange, string> = {
      add: gt("Add"),
      change: gt("Change"),
      remove: gt("Remove"),
      same: gt("Same"),
    };
    const jurisdiction: Record<HostingJurisdiction, string> = {
      EU: gt("European Union"),
      UK: gt("United Kingdom"),
      CH: gt("Switzerland"),
      US: gt("United States"),
      CA: gt("Canada"),
      AU: gt("Australia"),
      JP: gt("Japan"),
      SG: gt("Singapore"),
      IN: gt("India"),
      BR: gt("Brazil"),
    };
    return { releaseStatus, targetStatus, step, shape, source, preview, change, jurisdiction };
  }, [gt]);
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
  ["second", 1],
];

/** "3 minutes ago", "in 2 hours", in the reader's locale. */
export function formatRelative(
  iso: string | null | undefined,
  now: number,
  locale: string,
): string {
  if (!iso) return "";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  const seconds = Math.round((at - now) / 1000);
  const fmt = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size || unit === "second") {
      return fmt.format(Math.round(seconds / size), unit);
    }
  }
  return "";
}

/** A clock that ticks every `ms`, for relative times that stay true. */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

export function useRelativeTime(): (iso: string | null | undefined) => string {
  const locale = useLocale();
  const now = useNow();
  return useCallback((iso) => formatRelative(iso, now, locale), [now, locale]);
}

export function formatDateTime(iso: string | null | undefined, locale: string): string {
  if (!iso) return "";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(at);
}

export function formatKm(km: number | null | undefined, locale: string): string | null {
  if (km === null || km === undefined || !Number.isFinite(km)) return null;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(km)} km`;
}

export function formatMoney(
  amount: number | null | undefined,
  currency: string,
  locale: string,
): string | null {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return null;
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      maximumFractionDigits: amount < 10 ? 2 : 0,
    }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

/** A button that copies `value` and says so for a moment. */
export function CopyButton({ value, label }: { value: string; label: string }) {
  const gt = useGT();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      className={GHOST}
      aria-label={label}
      title={copied ? gt("Copied") : label}
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(
          () => setCopied(true),
          () => setCopied(false),
        );
      }}
    >
      <Glyph name={copied ? "check" : "copy"} size={13} />
    </button>
  );
}

export function ErrorLine({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="flex items-start gap-1.5 text-xs text-danger">
      <Glyph name="alert" size={13} className="mt-0.5 flex-shrink-0" />
      <span className="whitespace-pre-wrap break-words">{message}</span>
    </p>
  );
}

/** A labelled on/off switch. */
export function Toggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean | undefined;
}) {
  return (
    <label
      className={`inline-flex items-center gap-2 text-sm text-on-surface-secondary ${disabled ? "opacity-60" : "cursor-pointer"}`}
    >
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-4 w-7 flex-shrink-0 items-center rounded-full transition-colors ${checked ? "bg-accent" : "bg-surface-sunken"}`}
      >
        <span
          className={`inline-block size-3 rounded-full bg-surface-raised shadow transition-transform ${checked ? "translate-x-3.5" : "translate-x-0.5"}`}
        />
      </button>
      {label}
    </label>
  );
}

/** A row of mutually exclusive buttons. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  disabled,
}: {
  value: T;
  options: readonly { id: T; label: string; disabled?: boolean; title?: string }[];
  onChange: (next: T) => void;
  label: string;
  disabled?: boolean | undefined;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex rounded-md border border-border bg-surface-inset p-0.5"
    >
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          disabled={disabled || o.disabled}
          title={o.title}
          onClick={() => onChange(o.id)}
          className={`rounded px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
            value === o.id
              ? "bg-surface-raised text-on-surface shadow-sm"
              : "text-on-surface-tertiary hover:text-on-surface"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A small popover menu anchored to a button. Closes on Escape and outside clicks. */
export function MenuButton({
  label,
  button,
  className,
  items,
  align = "end",
}: {
  label: string;
  button: ReactNode;
  className: string;
  items: readonly { id: string; label: string; onSelect: () => void; disabled?: boolean }[];
  align?: "start" | "end";
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    const onDown = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest("[data-hosting-menu]"))
        setOpen(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);
  return (
    <div className="relative" data-hosting-menu="">
      <button
        type="button"
        className={className}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen((v) => !v)}
      >
        {button}
      </button>
      {open ? (
        <div
          role="menu"
          className={`absolute top-full z-30 mt-1 min-w-44 rounded-lg border border-border bg-surface-raised p-1 shadow-lg ${align === "end" ? "right-0" : "left-0"}`}
        >
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
              className="block w-full rounded-md px-2.5 py-1.5 text-left text-sm text-on-surface-secondary hover:bg-surface-overlay disabled:opacity-50"
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
