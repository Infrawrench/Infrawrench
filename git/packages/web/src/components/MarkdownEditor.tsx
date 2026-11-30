import {
  useEffect,
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { RepoRef } from "../lib/paths";
import { UPLOAD_ACCEPT, uploadToRepository } from "../lib/uploads";
import { Icon } from "./icons";
import { Markdown } from "./Markdown";
import { ReferenceSuggest } from "./ReferenceSuggest";
import { inputClass } from "./forms";

export interface MarkdownEditorProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** The textarea's accessible name: "Comment", "Description". */
  readonly label: string;
  readonly placeholder?: string;
  readonly rows?: number;
  readonly disabled?: boolean;
  readonly autoFocus?: boolean;
  /** Ctrl or Cmd with Enter. Held while a file is uploading. */
  readonly onSubmit?: () => void;
  readonly maxLength?: number;
  /** The buttons under the box, right-aligned. Disabled while a file is uploading. */
  readonly actions?: ReactNode;
  readonly resolveLink?: (href: string) => string | null;
  /**
   * The repository images and videos are attached to: picked, pasted or
   * dropped into the box, each is uploaded there and its Markdown put where
   * the cursor was. Without it the box takes text only.
   */
  readonly attachTo?: RepoRef;
  /** Told when uploads start and when the last one ends, for a submit button outside `actions`. */
  readonly onUploadingChange?: (uploading: boolean) => void;
  /**
   * The repository whose issues and branches `#` offers as it is typed, and
   * whose `#12`s the preview draws as their threads.
   */
  readonly references?: RepoRef;
}

/** What stands in the text for a file while it uploads. Unique within `text`. */
export function uploadPlaceholder(fileName: string, text: string): string {
  const name = fileName.replace(/[[\]\n\r]/g, "").slice(0, 100) || "file";
  for (let n = 1; ; n++) {
    const candidate = `![Uploading ${name}${n === 1 ? "" : ` (${n})`}…]()`;
    if (!text.includes(candidate)) return candidate;
  }
}

/**
 * `insert` put into `text` at the selection, on a line of its own: a newline
 * is added before it unless it starts a line, and after it unless one follows.
 * Answers the new text and where the cursor goes.
 */
export function insertOnOwnLine(
  text: string,
  start: number,
  end: number,
  insert: string,
): { readonly text: string; readonly cursor: number } {
  const before = text.slice(0, start);
  const after = text.slice(end);
  const lead = before === "" || before.endsWith("\n") ? "" : "\n";
  const trail = after.startsWith("\n") ? "" : "\n";
  const added = `${lead}${insert}${trail}`;
  return { text: `${before}${added}${after}`, cursor: before.length + added.length };
}

const filesOf = (list: FileList | null | undefined): File[] => (list ? [...list] : []);

/**
 * A Markdown box with Write and Preview tabs. The preview is what the comment
 * will look like. With `attachTo`, images and videos can be attached.
 */
export function MarkdownEditor({
  value,
  onChange,
  label,
  placeholder,
  rows = 6,
  disabled = false,
  autoFocus = false,
  onSubmit,
  maxLength,
  actions,
  resolveLink,
  attachTo,
  onUploadingChange,
  references,
}: MarkdownEditorProps) {
  const id = useId();
  const [tab, setTab] = useState<"write" | "preview">("write");
  const [uploading, setUploading] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  // The text as it is now: an upload that finishes later edits this, not the text it started from.
  const latest = useRef(value);
  latest.current = value;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const busy = uploading > 0;
  useEffect(() => {
    onUploadingChange?.(busy);
  }, [busy, onUploadingChange]);
  const tabs = ["write", "preview"] as const;

  const onTabKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next = tab === "write" ? "preview" : "write";
    setTab(next);
    document.getElementById(`${id}-tab-${next}`)?.focus();
  };

  const attach = (files: readonly File[]) => {
    if (attachTo === undefined || disabled || files.length === 0) return;
    setUploadError(null);
    setTab("write");
    const box = textarea.current;
    let text = latest.current;
    let start = box?.selectionStart ?? text.length;
    let end = box?.selectionEnd ?? text.length;
    const placeholders: string[] = [];
    for (const file of files) {
      const stand = uploadPlaceholder(file.name, text);
      placeholders.push(stand);
      const inserted = insertOnOwnLine(text, start, end, stand);
      text = inserted.text;
      start = end = inserted.cursor;
    }
    latest.current = text;
    onChange(text);
    requestAnimationFrame(() => {
      if (box === null || document.activeElement !== box) return;
      box.setSelectionRange(start, start);
    });

    files.forEach((file, index) => {
      const stand = placeholders[index]!;
      setUploading((count) => count + 1);
      uploadToRepository(attachTo, file)
        .then(
          (answer) => {
            // A placeholder the writer deleted stays deleted.
            if (!latest.current.includes(stand)) return;
            latest.current = latest.current.replace(stand, answer.markdown);
            onChange(latest.current);
          },
          (error: unknown) => {
            if (latest.current.includes(stand)) {
              latest.current = latest.current.replace(`${stand}\n`, "").replace(stand, "");
              onChange(latest.current);
            }
            if (mounted.current) {
              const message = error instanceof Error ? error.message : String(error);
              setUploadError(`${file.name}: ${message}`);
            }
          },
        )
        .finally(() => {
          if (mounted.current) setUploading((count) => count - 1);
        });
    });
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = filesOf(event.clipboardData?.files);
    if (attachTo === undefined || files.length === 0) return;
    event.preventDefault();
    attach(files);
  };

  const carriesFiles = (event: DragEvent<HTMLElement>): boolean =>
    attachTo !== undefined && [...(event.dataTransfer?.types ?? [])].includes("Files");

  const onDragOver = (event: DragEvent<HTMLTextAreaElement>) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDragging(true);
  };

  const onDrop = (event: DragEvent<HTMLTextAreaElement>) => {
    setDragging(false);
    const files = filesOf(event.dataTransfer?.files);
    if (attachTo === undefined || files.length === 0) return;
    event.preventDefault();
    attach(files);
  };

  return (
    <div className="overflow-hidden rounded-md border border-border bg-surface-raised">
      <div className="flex items-center border-b border-border bg-surface-inset px-2">
        <div role="tablist" aria-label={`${label} editor`} onKeyDown={onTabKey} className="flex">
          {tabs.map((name) => (
            <button
              key={name}
              id={`${id}-tab-${name}`}
              type="button"
              role="tab"
              aria-selected={tab === name}
              aria-controls={`${id}-panel-${name}`}
              tabIndex={tab === name ? 0 : -1}
              onClick={() => setTab(name)}
              className={`-mb-px border-b-2 px-2.5 py-1.5 text-xs font-medium ${
                tab === name
                  ? "border-accent text-on-surface"
                  : "border-transparent text-on-surface-muted hover:text-on-surface"
              }`}
            >
              {name === "write" ? "Write" : "Preview"}
            </button>
          ))}
        </div>
        {attachTo !== undefined ? (
          <>
            <button
              type="button"
              aria-label="Attach images or videos"
              title="Attach images or videos (or paste or drop them in)"
              disabled={disabled}
              onClick={() => picker.current?.click()}
              className="ml-auto rounded p-1 text-on-surface-muted hover:bg-surface hover:text-on-surface disabled:opacity-60"
            >
              <Icon name="paperclip" size={14} />
            </button>
            <input
              ref={picker}
              type="file"
              accept={UPLOAD_ACCEPT}
              multiple
              hidden
              tabIndex={-1}
              aria-hidden="true"
              onChange={(event) => {
                attach(filesOf(event.target.files));
                // The same file again is a new choice.
                event.target.value = "";
              }}
            />
          </>
        ) : null}
      </div>
      <div
        id={`${id}-panel-write`}
        role="tabpanel"
        aria-labelledby={`${id}-tab-write`}
        hidden={tab !== "write"}
        className="relative p-2"
      >
        <textarea
          ref={textarea}
          aria-label={label}
          value={value}
          rows={rows}
          disabled={disabled}
          autoFocus={autoFocus}
          maxLength={maxLength}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && onSubmit) {
              event.preventDefault();
              if (!busy) onSubmit();
            }
          }}
          onPaste={onPaste}
          onDragOver={onDragOver}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={`${inputClass} block min-h-24 resize-y font-mono leading-5 ${
            dragging ? "border-accent" : ""
          }`}
        />
        {references !== undefined && tab === "write" && !disabled ? (
          <ReferenceSuggest repo={references} box={textarea} value={value} onChange={onChange} />
        ) : null}
        {uploadError !== null ? (
          <p role="alert" className="mt-1.5 text-xs text-danger">
            {uploadError}
          </p>
        ) : null}
      </div>
      <div
        id={`${id}-panel-preview`}
        role="tabpanel"
        aria-labelledby={`${id}-tab-preview`}
        hidden={tab !== "preview"}
        className="min-h-24 px-3 py-2.5"
      >
        {tab !== "preview" ? null : value.trim() === "" ? (
          <p className="text-xs text-on-surface-muted">Nothing to preview</p>
        ) : (
          <Markdown
            source={value}
            {...(resolveLink ? { resolveLink } : {})}
            {...(references ? { references } : {})}
          />
        )}
      </div>
      {actions !== undefined || busy ? (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-2 py-2">
          {busy ? (
            <p role="status" className="mr-auto text-xs text-on-surface-muted">
              {uploading === 1 ? "Uploading a file…" : `Uploading ${uploading} files…`}
            </p>
          ) : null}
          {actions !== undefined ? (
            <fieldset disabled={busy} className="contents">
              {actions}
            </fieldset>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
