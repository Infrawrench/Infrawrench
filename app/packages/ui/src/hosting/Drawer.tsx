import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { useGT } from "gt-react";
import { Glyph } from "./icons.js";

export interface DrawerTab<T extends string> {
  id: T;
  label: string;
}

/**
 * The panel that slides over the canvas's right edge when a node is opened.
 * Escape closes it, unless a dialog opened from it is showing (that dialog
 * takes the key first).
 */
export function Drawer<T extends string>({
  title,
  subtitle,
  icon,
  tabs,
  tab,
  onTab,
  onClose,
  actions,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  icon: ReactNode;
  tabs: readonly DrawerTab<T>[];
  tab: T;
  onTab: (tab: T) => void;
  onClose: () => void;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const gt = useGT();
  const baseId = useId();
  const tabRefs = useRef(new Map<T, HTMLButtonElement>());

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector("dialog[open]")) return;
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const index = tabs.findIndex((t) => t.id === tab);
    const next = tabs[(index + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
    if (!next) return;
    onTab(next.id);
    tabRefs.current.get(next.id)?.focus();
  };

  return (
    <aside
      aria-label={title}
      className="absolute bottom-0 right-0 top-0 z-20 flex w-[min(36rem,100%)] flex-col border-l border-border bg-surface-raised shadow-2xl"
    >
      <header className="flex items-start gap-3 border-b border-border px-4 pb-0 pt-4">
        <span className="mt-0.5 flex size-8 flex-shrink-0 items-center justify-center rounded-lg border border-border bg-surface-inset text-on-surface-secondary">
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold text-on-surface">{title}</h2>
          {subtitle ? (
            <div className="mt-0.5 truncate text-xs text-on-surface-tertiary">{subtitle}</div>
          ) : null}
          <div role="tablist" aria-label={title} className="-mb-px mt-3 flex gap-1 overflow-x-auto">
            {tabs.map((t) => (
              <button
                key={t.id}
                ref={(el) => {
                  if (el) tabRefs.current.set(t.id, el);
                  else tabRefs.current.delete(t.id);
                }}
                type="button"
                role="tab"
                id={`${baseId}-tab-${t.id}`}
                aria-selected={tab === t.id}
                aria-controls={`${baseId}-panel`}
                tabIndex={tab === t.id ? 0 : -1}
                onKeyDown={onTabKey}
                onClick={() => onTab(t.id)}
                className={`whitespace-nowrap border-b-2 px-2.5 pb-2 text-sm transition-colors ${
                  tab === t.id
                    ? "border-on-surface font-medium text-on-surface"
                    : "border-transparent text-on-surface-tertiary hover:text-on-surface"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-1">
          {actions}
          <button
            type="button"
            className="rounded-md p-1.5 text-on-surface-faint hover:bg-surface-overlay hover:text-on-surface"
            aria-label={gt("Close")}
            title={gt("Close")}
            onClick={onClose}
          >
            <Glyph name="close" size={16} />
          </button>
        </div>
      </header>
      <div
        id={`${baseId}-panel`}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-${tab}`}
        className="min-h-0 flex-1 overflow-y-auto p-4"
      >
        {children}
      </div>
    </aside>
  );
}
