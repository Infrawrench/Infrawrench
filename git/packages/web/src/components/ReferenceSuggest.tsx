/**
 * The threads offered while `#` is typed in a Markdown box: issues and
 * branches of the repository, found by number, title or branch name. Picking
 * one writes its `#12`, which the text then shows as the thread, so a branch
 * is mentioned without anyone knowing its page's number. Arrow keys move,
 * Enter or Tab picks, Escape closes; the box keeps the focus throughout.
 */
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ThreadReference } from "@infrawrench/git-contract";
import { queries } from "../api/queries";
import { caretPlace, type CaretPlace } from "../lib/caret";
import type { RepoRef } from "../lib/paths";
import { insertReference, referenceQueryAt, type ReferenceQuery } from "../lib/thread-references";
import { ThreadStateIcon } from "./StatusIcons";
import { referenceKind } from "./ThreadRef";

/** How long typing pauses before the threads are asked for. */
const ASK_AFTER_MS = 120;
/** The popup's width, in pixels: also how far from the right edge it may start. */
const WIDTH = 352;

function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

const sameQuery = (a: ReferenceQuery | null, b: ReferenceQuery | null): boolean =>
  a === b || (a !== null && b !== null && a.start === b.start && a.query === b.query);

export function ReferenceSuggest({
  repo,
  box,
  value,
  onChange,
}: {
  repo: RepoRef;
  box: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (value: string) => void;
}) {
  const listId = useId();
  const [typing, setTyping] = useState<ReferenceQuery | null>(null);
  const [place, setPlace] = useState<CaretPlace | null>(null);
  const [active, setActive] = useState(0);
  // The `#` whose offer was closed with Escape: not offered again until another is typed.
  const [dismissed, setDismissed] = useState<number | null>(null);
  const query = useSettled(typing?.query ?? "", ASK_AFTER_MS);
  const wanted = typing !== null && dismissed !== typing.start;
  const answer = useQuery({
    ...queries.issues.references({
      params: { owner: repo.owner, repo: repo.repo },
      query: { q: query },
    }),
    enabled: wanted,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const items: ReadonlyArray<ThreadReference> = wanted ? (answer.data?.items ?? []) : [];
  const open = items.length > 0 && place !== null;

  // What the key handler reads: the newest of everything, without adding and removing listeners.
  const state = useRef({ open, items, active, typing, value, onChange });
  state.current = { open, items, active, typing, value, onChange };

  /** Reads what is being typed at the caret. */
  const look = () => {
    const element = box.current;
    if (element === null) return;
    const found =
      element.selectionStart === element.selectionEnd
        ? referenceQueryAt(element.value, element.selectionStart)
        : null;
    if (!sameQuery(state.current.typing, found)) {
      setTyping(found);
      setActive(0);
    }
    setPlace(found === null ? null : caretPlace(element, found.start));
    if (found === null) setDismissed(null);
  };

  const pick = (reference: ThreadReference) => {
    const element = box.current;
    const now = state.current;
    if (element === null || now.typing === null) return;
    const inserted = insertReference(
      now.value,
      now.typing.start,
      element.selectionStart,
      reference.number,
    );
    now.onChange(inserted.text);
    setTyping(null);
    setPlace(null);
    requestAnimationFrame(() => {
      element.focus();
      element.setSelectionRange(inserted.cursor, inserted.cursor);
    });
  };
  const pickRef = useRef(pick);
  pickRef.current = pick;

  // The text changed, from typing or from outside (an upload landing): `look` reads the box itself.
  useEffect(() => {
    if (document.activeElement === box.current) look();
  }, [value]);

  // The listeners read `state`, so they are added once per box.
  useEffect(() => {
    const element = box.current;
    if (element === null) return;
    const onKey = (event: KeyboardEvent) => {
      const now = state.current;
      if (!now.open) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((index) => (index + step + now.items.length) % now.items.length);
      } else if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) return;
        const chosen = now.items[now.active];
        if (chosen === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        pickRef.current(chosen);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (now.typing !== null) setDismissed(now.typing.start);
      }
    };
    const onMove = () => look();
    const onBlur = () => {
      setTyping(null);
      setPlace(null);
    };
    element.addEventListener("keydown", onKey);
    element.addEventListener("keyup", onMove);
    element.addEventListener("click", onMove);
    element.addEventListener("blur", onBlur);
    return () => {
      element.removeEventListener("keydown", onKey);
      element.removeEventListener("keyup", onMove);
      element.removeEventListener("click", onMove);
      element.removeEventListener("blur", onBlur);
    };
  }, [box]);

  // The box names the list it controls and the option that Enter would pick.
  const optionId = (index: number) => `${listId}-option-${index}`;
  useEffect(() => {
    const element = box.current;
    if (element === null) return;
    element.setAttribute("aria-autocomplete", "list");
    if (open) {
      element.setAttribute("aria-controls", listId);
      element.setAttribute("aria-activedescendant", optionId(active));
    } else {
      element.removeAttribute("aria-controls");
      element.removeAttribute("aria-activedescendant");
    }
  }, [box, open, active, listId]);

  if (!open || box.current === null) return null;
  const element = box.current;
  const left = Math.max(
    0,
    element.offsetLeft +
      Math.min(place.left, element.clientWidth - Math.min(WIDTH, element.clientWidth)),
  );
  const top = element.offsetTop + Math.min(place.bottom, element.clientHeight) + 4;
  return (
    <ul
      id={listId}
      role="listbox"
      aria-label="Issues and branches"
      style={{ left, top, width: WIDTH }}
      className="absolute z-30 max-w-[calc(100%-1rem)] overflow-hidden rounded-md border border-border bg-surface-raised py-1 text-xs shadow-lg"
    >
      {items.map((item, index) => (
        <li
          key={item.number}
          id={optionId(index)}
          role="option"
          aria-selected={index === active}
          // The box keeps the focus: a press here must not take it.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => pick(item)}
          onMouseEnter={() => setActive(index)}
          className={`flex cursor-pointer items-center gap-2 px-2.5 py-1.5 ${
            index === active ? "bg-surface-sunken text-on-surface" : "text-on-surface-secondary"
          }`}
        >
          <ThreadStateIcon kind={referenceKind(item)} size={13} />
          <span className="min-w-0 flex-1 truncate text-on-surface">{item.title}</span>
          {item.branch === null ? (
            <span className="shrink-0 text-on-surface-muted">#{item.number}</span>
          ) : (
            <span className="max-w-36 shrink-0 truncate font-mono text-[11px] text-on-surface-muted">
              {item.branch}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
