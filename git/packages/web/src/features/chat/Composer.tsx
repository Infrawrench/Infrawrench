/**
 * Where a message is written: a card floating at the foot of the
 * conversation, with the model and effort under the field. Enter sends,
 * Shift and Enter is a new line (on a touchscreen Return is a new line and
 * the button sends). While a turn is answered the field is closed and Stop
 * takes Send's place.
 */
import { useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import type { ChatTurnOptions } from "@infrawrench/git-contract";
import { Icon, Spinner } from "../../components/icons";
import { EffortMenu, ModelPicker, useChatChoice } from "./ModelPicker";
import { MESSAGE_MAX_CHARS } from "./turn";

const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

/**
 * A chat column fills the window below the bar (3rem) and the page's top
 * padding (1.5rem), and takes back the bottom padding, so the composer sits
 * at the foot of the window however short the conversation is; once it is
 * longer the composer sticks there.
 */
export const FILL_PAGE = "-mb-6 min-h-[calc(100dvh-4.5rem)]";

/** The field grows with what is written, up to this many pixels, then scrolls. */
const MAX_HEIGHT = 240;

const grow = (field: HTMLTextAreaElement | null) => {
  if (field === null) return;
  field.style.height = "auto";
  field.style.height = `${Math.min(field.scrollHeight, MAX_HEIGHT)}px`;
};

export function Composer({
  onSend,
  onStop,
  running,
  disabled = false,
  autoFocus = false,
  placeholder = "Ask about the code…",
  controls,
}: {
  /** Resolves false when the message was not taken, so it goes back in the field. */
  onSend: (message: string, options: ChatTurnOptions) => Promise<boolean>;
  onStop?: () => void;
  running: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  /** More controls in the row under the field, before the model: a new chat's branch. */
  controls?: ReactNode;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const choice = useChatChoice();
  const message = text.trim();
  const closed = running || sending || disabled;

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (closed || message === "") return;
    setSending(true);
    setText("");
    requestAnimationFrame(() => grow(field.current));
    try {
      const taken = await onSend(message, choice.options);
      if (!taken) {
        setText(text);
        requestAnimationFrame(() => grow(field.current));
      }
    } finally {
      setSending(false);
      field.current?.focus();
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && !touch) {
      event.preventDefault();
      void submit();
    }
  };

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="sticky bottom-0 z-10 bg-gradient-to-t from-surface-raised from-60% to-transparent pt-6 pb-4"
    >
      <div className="rounded-3xl border border-border bg-surface-raised shadow-[var(--shadow-card)] transition-colors focus-within:border-accent/60">
        <textarea
          ref={field}
          aria-label="Message"
          value={text}
          rows={1}
          maxLength={MESSAGE_MAX_CHARS}
          disabled={closed}
          autoFocus={autoFocus}
          placeholder={placeholder}
          onChange={(event) => {
            setText(event.target.value);
            grow(event.currentTarget);
          }}
          onKeyDown={onKeyDown}
          className="block max-h-60 min-h-11 w-full resize-none bg-transparent px-4 pt-3 pb-1 text-sm text-on-surface outline-none placeholder:text-on-surface-muted focus-visible:outline-none disabled:opacity-70"
        />
        <div className="flex items-center gap-0.5 px-2 pb-2">
          {controls}
          <ModelPicker value={choice.model} />
          <EffortMenu value={choice.effort} />
          <div className="flex-1" />
          {text.length > MESSAGE_MAX_CHARS * 0.9 ? (
            <span className="mr-2 text-[11px] text-on-surface-muted tabular-nums">
              {text.length} / {MESSAGE_MAX_CHARS}
            </span>
          ) : null}
          {running && onStop !== undefined ? (
            <button
              type="button"
              onClick={onStop}
              aria-label="Stop"
              title="Stop"
              className="inline-flex size-8 items-center justify-center rounded-full bg-on-surface text-surface hover:opacity-80"
            >
              <Icon name="square" size={11} className="fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={closed || message === ""}
              aria-label="Send"
              title={touch ? "Send" : "Send (Enter)"}
              className="inline-flex size-8 items-center justify-center rounded-full bg-accent text-on-accent transition-opacity hover:bg-accent-hover disabled:opacity-30"
            >
              {sending ? <Spinner size={14} /> : <Icon name="arrowUp" size={16} />}
            </button>
          )}
        </div>
      </div>
    </form>
  );
}
