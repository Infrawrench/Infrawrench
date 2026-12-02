/**
 * The model and effort the next message is answered with, chosen under the
 * composer. The choice is the reader's, kept in this browser and sent with
 * every turn, so it carries from chat to chat. The picker names models only:
 * no vendor marks.
 */
import { useSyncExternalStore } from "react";
import {
  CHAT_EFFORTS,
  CHAT_MODELS,
  type ChatEffort,
  type ChatModelId,
  type ChatTurnOptions,
  DEFAULT_CHAT_EFFORT,
  DEFAULT_CHAT_MODEL,
  isChatEffort,
  isChatModel,
} from "@infrawrench/git-contract";
import { Icon } from "../../components/icons";
import { Menu, Popover, moveFocus } from "../../components/Menu";

export interface ChatChoice {
  readonly model: ChatModelId;
  readonly effort: ChatEffort;
}

const KEY = "git.chat.choice";
const listeners = new Set<() => void>();

function readStored(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** Snapshots must be stable between changes, so the parsed value is kept by its text. */
let cached: { readonly raw: string | null; readonly choice: ChatChoice } | null = null;

export function readChoice(): ChatChoice {
  const raw = readStored();
  if (cached !== null && cached.raw === raw) return cached.choice;
  let model: ChatModelId = DEFAULT_CHAT_MODEL;
  let effort: ChatEffort = DEFAULT_CHAT_EFFORT;
  try {
    const value = raw === null ? null : (JSON.parse(raw) as Record<string, unknown>);
    if (isChatModel(value?.["model"])) model = value["model"];
    if (isChatEffort(value?.["effort"])) effort = value["effort"];
  } catch {
    // A value this page did not write: the defaults.
  }
  cached = { raw, choice: { model, effort } };
  return cached.choice;
}

export function writeChoice(change: Partial<ChatChoice>): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ ...readChoice(), ...change }));
  } catch {
    // Storage refused (a private window): the choice lasts until the page closes.
    cached = { raw: readStored(), choice: { ...readChoice(), ...change } };
  }
  for (const listener of listeners) listener();
}

/** The reader's choice, and the options a turn is sent with. */
export function useChatChoice(): ChatChoice & { readonly options: ChatTurnOptions } {
  const choice = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    readChoice,
    () => ({ model: DEFAULT_CHAT_MODEL, effort: DEFAULT_CHAT_EFFORT }),
  );
  return { ...choice, options: { model: choice.model, effort: choice.effort } };
}

const EFFORT_LABEL: Record<ChatEffort, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

/** A control in the composer's row under the field. */
export const composerTriggerClass =
  "inline-flex h-7 max-w-56 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-on-surface-muted hover:bg-surface-sunken hover:text-on-surface aria-expanded:bg-surface-sunken aria-expanded:text-on-surface";

const OPTIONS = "[role=option]";

export function ModelPicker({ value }: { value: ChatModelId }) {
  const current = CHAT_MODELS.find((model) => model.id === value) ?? CHAT_MODELS[0];
  return (
    <Popover
      side="top"
      className="w-72 p-1"
      onOpenChange={(open) => {
        if (open) {
          requestAnimationFrame(() =>
            document.querySelector<HTMLElement>(`[data-model-option][aria-selected=true]`)?.focus(),
          );
        }
      }}
      trigger={({ props }) => (
        <button
          {...props}
          type="button"
          aria-haspopup="listbox"
          aria-label={`Model: ${current.label}`}
          className={composerTriggerClass}
        >
          <span className="truncate">{current.label}</span>
          <Icon name="chevronDown" size={12} className="shrink-0 opacity-60" />
        </button>
      )}
    >
      {({ close }) => (
        <div role="listbox" aria-label="Model" onKeyDown={(event) => moveFocus(event, OPTIONS)}>
          <div className="px-2 pt-1 pb-1.5 text-[11px] text-on-surface-muted">Model</div>
          {CHAT_MODELS.map((model) => {
            const selected = model.id === value;
            return (
              <button
                key={model.id}
                type="button"
                role="option"
                aria-selected={selected}
                data-model-option
                tabIndex={-1}
                onClick={() => {
                  writeChoice({ model: model.id });
                  close();
                }}
                className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-surface-sunken focus:outline-none focus-visible:bg-surface-sunken ${
                  selected ? "bg-accent-subtle" : ""
                }`}
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-xs font-medium text-on-surface">
                    {model.label}
                  </span>
                  <span className="truncate text-[11px] text-on-surface-muted">
                    {model.description}
                  </span>
                </span>
                {selected ? <Icon name="check" size={13} className="shrink-0 text-accent" /> : null}
              </button>
            );
          })}
        </div>
      )}
    </Popover>
  );
}

export function EffortMenu({ value }: { value: ChatEffort }) {
  return (
    <Menu
      label="Effort"
      side="top"
      items={CHAT_EFFORTS.map((effort, index) => ({
        label:
          effort === DEFAULT_CHAT_EFFORT
            ? `${EFFORT_LABEL[effort]} (default)`
            : EFFORT_LABEL[effort],
        checked: effort === value,
        onSelect: () => writeChoice({ effort }),
        ...(index === 0 ? { heading: "How hard it thinks" } : {}),
      }))}
      trigger={({ props }) => (
        <button
          {...props}
          type="button"
          aria-haspopup="menu"
          aria-label={`Effort: ${EFFORT_LABEL[value]}`}
          className={composerTriggerClass}
        >
          <Icon name="lightbulb" size={12} className="shrink-0" />
          {EFFORT_LABEL[value]}
          <Icon name="chevronDown" size={12} className="shrink-0 opacity-60" />
        </button>
      )}
    />
  );
}
