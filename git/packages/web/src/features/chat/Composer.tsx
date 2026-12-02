/**
 * Where a message is written. Enter sends, Shift and Enter is a new line.
 * While a turn is answered the field is closed and Stop takes Send's place.
 */
import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Button } from "../../components/Button";
import { Icon } from "../../components/icons";
import { inputClass } from "../../components/forms";
import { MESSAGE_MAX_CHARS } from "./turn";

export function Composer({
  onSend,
  onStop,
  running,
  disabled = false,
  autoFocus = false,
}: {
  /** Resolves false when the message was not taken, so it goes back in the field. */
  onSend: (message: string) => Promise<boolean>;
  onStop?: () => void;
  running: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const message = text.trim();
  const closed = running || sending || disabled;

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (closed || message === "") return;
    setSending(true);
    setText("");
    try {
      const taken = await onSend(message);
      if (!taken) setText(text);
    } finally {
      setSending(false);
      field.current?.focus();
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    }
  };

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="sticky bottom-0 z-10 -mx-1 bg-surface-raised px-1 pt-2 pb-4"
    >
      <div className="rounded-md border border-border bg-surface focus-within:border-border-strong">
        <textarea
          ref={field}
          aria-label="Message"
          value={text}
          rows={3}
          maxLength={MESSAGE_MAX_CHARS}
          disabled={closed}
          autoFocus={autoFocus}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          className={`${inputClass} block resize-none border-0 bg-transparent px-3 py-2 focus:border-0 focus:outline-none`}
        />
        <div className="flex items-center justify-end gap-2 px-2 pb-2">
          {text.length > MESSAGE_MAX_CHARS * 0.9 ? (
            <span className="mr-auto text-[11px] text-on-surface-muted tabular-nums">
              {text.length} / {MESSAGE_MAX_CHARS}
            </span>
          ) : null}
          {running && onStop !== undefined ? (
            <Button size="sm" onClick={onStop}>
              <Icon name="square" size={11} />
              Stop
            </Button>
          ) : (
            <Button
              type="submit"
              size="sm"
              variant="primary"
              busy={sending}
              disabled={closed || message === ""}
            >
              <Icon name="send" size={11} />
              Send
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
