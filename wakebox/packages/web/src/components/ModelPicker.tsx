/**
 * Custom searchable, provider-grouped Model Picker for Wakebox (`wakebox.io`).
 * Replaces native OS `<select>` elements across agent creation and zero-restart
 * inline hot-swapping, showing live December 2026 pricing, context window, and
 * supporting arbitrary custom `<anthropic|openai|google>/<model-id>` entries.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  MODEL_CATALOG,
  type ModelPricingEntry,
  type ModelTier,
  type ProviderFamily,
} from "@infrawrench/wakebox-core";

export interface ModelPickerProps {
  readonly id?: string;
  readonly value: string;
  readonly onChange: (modelId: string) => void;
  readonly variant?: "full" | "compact";
  readonly ariaLabel?: string;
}

const PROVIDER_META: Record<
  ProviderFamily,
  {
    readonly label: string;
    readonly dotClass: string;
    readonly badgeClass: string;
  }
> = {
  anthropic: {
    label: "Anthropic",
    dotClass: "bg-amber-500",
    badgeClass: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
  openai: {
    label: "OpenAI",
    dotClass: "bg-emerald-500",
    badgeClass: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
  google: {
    label: "Google",
    dotClass: "bg-sky-500",
    badgeClass: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  },
};

const TIER_META: Record<ModelTier, { readonly label: string; readonly className: string }> = {
  frontier: {
    label: "Frontier",
    className: "border-purple-500/30 bg-purple-500/10 text-purple-700 dark:text-purple-300",
  },
  flagship: {
    label: "Flagship",
    className: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
  balanced: {
    label: "Balanced",
    className: "border-border bg-surface-sunken text-on-surface-secondary",
  },
  fast: {
    label: "Fast",
    className: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  },
};

const PROVIDER_ORDER: readonly ProviderFamily[] = ["anthropic", "openai", "google"];

function formatPerMillion(microUsd: number): string {
  const usd = microUsd / 1_000_000;
  if (usd < 1) return `$${usd.toFixed(2)}`;
  return Number.isInteger(usd) ? `$${usd}` : `$${usd.toFixed(2)}`;
}

function formatContext(tokens: number): string {
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(2).replace(/0$/, "")}M ctx`;
  }
  return `${Math.round(tokens / 1_000)}K ctx`;
}

function inferProvider(modelId: string): ProviderFamily | null {
  const prefix = modelId.split("/")[0]?.toLowerCase();
  if (prefix === "anthropic" || prefix === "openai" || prefix === "google") return prefix;
  return null;
}

function isValidCustomModelId(raw: string): boolean {
  const trimmed = raw.trim();
  const slash = trimmed.indexOf("/");
  if (slash <= 0) return false;
  const provider = inferProvider(trimmed);
  const rest = trimmed.slice(slash + 1).trim();
  return provider !== null && rest.length >= 2 && !/\s/.test(rest);
}

export function ModelPicker({
  id,
  value,
  onChange,
  variant = "full",
  ariaLabel = "Select model",
}: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [providerFilter, setProviderFilter] = useState<ProviderFamily | "all">("all");
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const selectedEntry = useMemo(
    () => MODEL_CATALOG.find((m) => m.id === value || m.upstreamModel === value) ?? null,
    [value],
  );
  const selectedProvider = selectedEntry?.provider ?? inferProvider(value) ?? "anthropic";

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return MODEL_CATALOG.filter((m) => {
      if (providerFilter !== "all" && m.provider !== providerFilter) return false;
      if (!q) return true;
      return (
        m.displayName.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        m.tagline.toLowerCase().includes(q) ||
        m.tier.toLowerCase().includes(q) ||
        PROVIDER_META[m.provider].label.toLowerCase().includes(q)
      );
    });
  }, [providerFilter, query]);

  const customCandidate = useMemo(() => {
    const trimmed = query.trim();
    if (!isValidCustomModelId(trimmed)) return null;
    if (MODEL_CATALOG.some((m) => m.id.toLowerCase() === trimmed.toLowerCase())) return null;
    return trimmed;
  }, [query]);

  const grouped = useMemo(() => {
    const groups: Array<{ provider: ProviderFamily; items: ModelPricingEntry[] }> = [];
    for (const p of PROVIDER_ORDER) {
      const items = filtered.filter((m) => m.provider === p);
      if (items.length > 0) groups.push({ provider: p, items });
    }
    return groups;
  }, [filtered]);

  const flatIds = useMemo(() => {
    const list = grouped.flatMap((g) => g.items.map((m) => m.id));
    if (customCandidate) list.push(customCandidate);
    return list;
  }, [grouped, customCandidate]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (open) {
      const currentIdx = flatIds.indexOf(value);
      setHighlightedIndex(currentIdx >= 0 ? currentIdx : 0);
      requestAnimationFrame(() => searchInputRef.current?.focus());
    } else {
      setQuery("");
      setProviderFilter("all");
    }
  }, [open]);

  useEffect(() => {
    if (highlightedIndex >= flatIds.length) {
      setHighlightedIndex(Math.max(0, flatIds.length - 1));
    }
  }, [flatIds.length, highlightedIndex]);

  const selectModel = (modelId: string) => {
    onChange(modelId);
    setOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!open) {
      if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightedIndex((idx) => (flatIds.length === 0 ? 0 : (idx + 1) % flatIds.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightedIndex((idx) =>
        flatIds.length === 0 ? 0 : (idx - 1 + flatIds.length) % flatIds.length,
      );
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = flatIds[highlightedIndex];
      if (target) selectModel(target);
    }
  };

  const isCompact = variant === "compact";

  return (
    <div ref={containerRef} className={`relative ${isCompact ? "inline-block" : "w-full"}`}>
      <button
        id={id}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={handleKeyDown}
        className={
          isCompact
            ? "flex items-center gap-2 rounded-md border border-border bg-surface-raised px-2.5 py-1.5 text-left text-xs text-on-surface transition-colors hover:border-emerald-600/60 focus:border-emerald-600 focus:outline-none"
            : "flex w-full items-center justify-between gap-3 rounded-md border border-border bg-surface-raised px-3 py-2 text-left text-xs text-on-surface transition-colors hover:border-emerald-600/60 focus:border-emerald-600 focus:outline-none"
        }
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${PROVIDER_META[selectedProvider].dotClass}`}
            aria-hidden="true"
          />
          <span className="truncate font-medium text-on-surface">
            {selectedEntry ? selectedEntry.displayName : value}
          </span>
          {selectedEntry && !isCompact ? (
            <span
              className={`hidden rounded border px-1.5 py-0.5 text-[10px] font-medium sm:inline-block ${TIER_META[selectedEntry.tier].className}`}
            >
              {TIER_META[selectedEntry.tier].label}
            </span>
          ) : null}
          {!isCompact ? (
            <span className="hidden truncate font-mono text-[11px] text-on-surface-muted sm:inline">
              {selectedEntry ? selectedEntry.id : "custom"}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {selectedEntry ? (
            <span className="hidden font-mono text-[11px] tabular-nums text-on-surface-muted md:inline">
              {formatPerMillion(selectedEntry.inputPer1M)} /{" "}
              {formatPerMillion(selectedEntry.outputPer1M)}
            </span>
          ) : null}
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
            className={`text-on-surface-muted transition-transform ${open ? "rotate-180" : ""}`}
          >
            <path
              d="M4 6l4 4 4-4"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
      </button>

      {open ? (
        <div
          role="listbox"
          aria-label="Available models"
          onKeyDown={handleKeyDown}
          className={`absolute z-50 mt-1.5 overflow-hidden rounded-lg border border-border bg-surface-raised shadow-xl ${
            isCompact ? "right-0 w-[min(92vw,420px)]" : "left-0 right-0 min-w-[320px]"
          }`}
        >
          {/* Search & Provider Filter Bar */}
          <div className="space-y-2 border-b border-border bg-surface p-2.5">
            <div className="relative">
              <svg
                width="13"
                height="13"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-on-surface-muted"
              >
                <circle cx="7" cy="7" r="4.75" stroke="currentColor" strokeWidth="1.4" />
                <path
                  d="M10.75 10.75L14 14"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                />
              </svg>
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setHighlightedIndex(0);
                }}
                placeholder="Search models or enter provider/model-id..."
                className="w-full rounded-md border border-border bg-surface-raised py-1.5 pl-8 pr-3 text-xs text-on-surface placeholder:text-on-surface-muted focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  ["all", "All", MODEL_CATALOG.length],
                  ...PROVIDER_ORDER.map(
                    (p) =>
                      [
                        p,
                        PROVIDER_META[p].label,
                        MODEL_CATALOG.filter((m) => m.provider === p).length,
                      ] as const,
                  ),
                ] as const
              ).map(([key, label, count]) => {
                const active = providerFilter === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setProviderFilter(key);
                      setHighlightedIndex(0);
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                      active
                        ? "bg-emerald-600 text-white"
                        : "bg-surface-sunken text-on-surface-secondary hover:text-on-surface"
                    }`}
                  >
                    {key !== "all" ? (
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          active ? "bg-white" : PROVIDER_META[key].dotClass
                        }`}
                      />
                    ) : null}
                    <span>{label}</span>
                    <span className={active ? "text-white/80" : "text-on-surface-muted"}>
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Model List */}
          <div className="max-h-80 overflow-y-auto p-1.5">
            {grouped.length === 0 && !customCandidate ? (
              <div className="px-3 py-6 text-center text-xs text-on-surface-muted">
                No matching models. Enter{" "}
                <code className="font-mono text-on-surface">anthropic/…</code>,{" "}
                <code className="font-mono text-on-surface">openai/…</code>, or{" "}
                <code className="font-mono text-on-surface">google/…</code> to use a custom ID.
              </div>
            ) : null}

            {grouped.map((group) => (
              <div key={group.provider} className="mb-1.5 last:mb-0">
                <div className="flex items-center gap-1.5 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-on-surface-muted">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${PROVIDER_META[group.provider].dotClass}`}
                  />
                  <span>{PROVIDER_META[group.provider].label}</span>
                </div>

                <div className="space-y-0.5">
                  {group.items.map((model) => {
                    const flatIdx = flatIds.indexOf(model.id);
                    const isSelected = model.id === value || model.upstreamModel === value;
                    const isHighlighted = flatIdx === highlightedIndex;
                    return (
                      <button
                        key={model.id}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onMouseEnter={() => setHighlightedIndex(flatIdx)}
                        onClick={() => selectModel(model.id)}
                        className={`flex w-full items-start justify-between gap-3 rounded-md px-2.5 py-2 text-left transition-colors ${
                          isSelected
                            ? "bg-emerald-500/10"
                            : isHighlighted
                              ? "bg-surface-sunken"
                              : "hover:bg-surface-sunken"
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-medium text-on-surface">
                              {model.displayName}
                            </span>
                            <span
                              className={`rounded border px-1.5 py-0 text-[10px] font-medium leading-4 ${TIER_META[model.tier].className}`}
                            >
                              {TIER_META[model.tier].label}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate text-[11px] text-on-surface-secondary">
                            {model.tagline}
                          </p>
                          <div className="mt-0.5 font-mono text-[10px] text-on-surface-muted">
                            {model.id}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2 pt-0.5">
                          <div className="text-right font-mono tabular-nums">
                            <div className="text-[11px] text-on-surface">
                              {formatPerMillion(model.inputPer1M)} /{" "}
                              {formatPerMillion(model.outputPer1M)}
                            </div>
                            <div className="text-[10px] text-on-surface-muted">
                              {formatContext(model.contextWindowTokens)}
                            </div>
                          </div>
                          <div className="flex h-4 w-4 items-center justify-center">
                            {isSelected ? (
                              <svg
                                width="13"
                                height="13"
                                viewBox="0 0 16 16"
                                fill="none"
                                aria-hidden="true"
                                className="text-emerald-600 dark:text-emerald-400"
                              >
                                <path
                                  d="M3.25 8.5L6.5 11.75L12.75 4.75"
                                  stroke="currentColor"
                                  strokeWidth="1.8"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                />
                              </svg>
                            ) : null}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}

            {customCandidate ? (
              <div className="mt-1 border-t border-border pt-1.5">
                <button
                  type="button"
                  role="option"
                  aria-selected={value === customCandidate}
                  onClick={() => selectModel(customCandidate)}
                  className="flex w-full items-center justify-between rounded-md bg-surface-sunken px-2.5 py-2 text-left text-xs text-on-surface hover:bg-emerald-500/10"
                >
                  <div>
                    <span className="text-on-surface-secondary">Use custom model </span>
                    <code className="font-mono font-medium text-emerald-600 dark:text-emerald-400">
                      {customCandidate}
                    </code>
                  </div>
                  <span className="text-[10px] text-on-surface-muted">Enter ↵</span>
                </button>
              </div>
            ) : null}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between border-t border-border bg-surface px-3 py-1.5 text-[10px] text-on-surface-muted">
            <span>Per 1M tokens (in / out) · 0% BYOK markup</span>
            <span>Zero-restart hot-swap</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
