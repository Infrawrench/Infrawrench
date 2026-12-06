/**
 * What a change looks like, above its diff: the images, videos and HTML
 * documents a version's `preview` trace entries show, one at a time, each
 * with the alt text its writer gave (contract `previews.ts`).
 *
 * An HTML document is somebody else's page. It is drawn only in a frame that
 * always carries `sandbox` (the contract's two values, never another), whose
 * address is always a stored preview's own path, and it never reaches this
 * page as text. Its scripts stay off until the reader asks for them, which
 * loads the document again. Nothing here listens to what a frame says.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  HTML_PREVIEW_SANDBOX,
  PREVIEW_REQUEST,
  htmlPreviewSrc,
  previewFileOfPath,
} from "@infrawrench/git-contract";
import { api } from "../../api/client";
import { Button } from "../../components/Button";
import { Icon } from "../../components/icons";
import { Markdown } from "../../components/Markdown";
import { RelativeTime, UserLink } from "../../components/people";
import { InlineError } from "../../components/states";
import { useRepoRef } from "../../layout/RepoLayout";
import { showBidi } from "../../lib/bidi";
import { imageSrc } from "../../lib/safe-url";
import {
  type PreviewPick,
  type PreviewSlide,
  pickPreviews,
  previewSource,
  traceCiSource,
} from "./branch";
import { LIVE_MS } from "./BranchNeeds";
import { refreshInstructions, useInstructions } from "./Instructions";
import { isUnavailable } from "./optional";
import { previewsQuery } from "./requests";
import { CiSourceLabel, PREVIEW_KIND } from "./Trace";

/** A refused source shows its alt text, as a broken image would. */
function Unshown({ alt }: { alt: string }) {
  return (
    <p className="flex size-full items-center justify-center p-4 text-xs text-on-surface-muted">
      {showBidi(alt)}
    </p>
  );
}

/**
 * An HTML document in its frame. As it is, nothing in it runs; "Run scripts"
 * loads it again with its inline scripts allowed, still with an origin of its
 * own, and pressing it again goes back.
 *
 * `beside` leaves room at the frame's sides for the carousel's arrows: a
 * document is written to its own edges (T3 Code's rule for a page is no side
 * padding), so an arrow over the frame would sit on its text.
 */
function HtmlPreview({ path, alt, beside }: { path: string; alt: string; beside: boolean }) {
  const [running, setRunning] = useState(false);
  // Asked again here, beside the frame: only a stored preview's path is ever its address.
  if (previewFileOfPath(path)?.kind !== "html") return <Unshown alt={alt} />;
  return (
    <div className="flex size-full flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border bg-surface py-1 pr-9 pl-2">
        <span className="inline-flex items-center gap-1 text-[11px] text-on-surface-muted">
          <Icon name="code" size={11} />
          HTML
        </span>
        <button
          type="button"
          aria-pressed={running}
          onClick={() => setRunning((was) => !was)}
          className={`inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[11px] ${
            running
              ? "bg-surface-sunken font-medium text-on-surface"
              : "text-on-surface-secondary hover:bg-surface-sunken hover:text-on-surface"
          }`}
        >
          <Icon name="play" size={10} filled={running} />
          Run scripts
        </button>
      </div>
      {/* A new frame for each state: a document that ran is never left running under the still one. */}
      <div className={`min-h-0 flex-1 bg-surface-raised ${beside ? "px-11" : ""}`}>
        <iframe
          key={running ? "running" : "still"}
          title={alt}
          src={htmlPreviewSrc(path, running)}
          sandbox={running ? HTML_PREVIEW_SANDBOX.running : HTML_PREVIEW_SANDBOX.still}
          loading="lazy"
          referrerPolicy="no-referrer"
          // The surface the document's own theme gives it (contract `preview-theme.ts`), so loading is not a flash.
          className="size-full border-0 bg-surface-raised"
        />
      </div>
    </div>
  );
}

/** One slide's content, filling whatever holds it. `arrows` says the carousel's arrows lie over its sides. */
function SlideContent({ slide, arrows }: { slide: PreviewSlide; arrows: boolean }) {
  const { kind, url, alt } = slide.media;
  if (kind === "html") return <HtmlPreview path={url} alt={alt} beside={arrows} />;
  // An uploaded file is on this site; the dev mock holds it in the browser (`imageSrc`).
  const own = imageSrc(url);
  if (own === null) return <Unshown alt={alt} />;
  if (kind === "video") {
    return (
      <video
        src={own}
        controls
        preload="metadata"
        playsInline
        aria-label={alt}
        className="size-full object-contain"
      />
    );
  }
  return (
    <img
      src={own}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      className="size-full object-contain"
    />
  );
}

const roundButton =
  "inline-flex size-7 items-center justify-center rounded-full border border-border bg-surface-raised text-on-surface-secondary hover:border-border-strong hover:text-on-surface";

/** The current slide, as large as the window allows. A native `<dialog>`: Escape closes it. */
function LargeView({
  open,
  onClose,
  bar,
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** What its top row holds beside the close button. */
  bar: ReactNode;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-label="Preview, larger"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === ref.current) onClose();
      }}
      className="m-auto h-[92vh] max-h-none w-[96vw] max-w-[110rem] overflow-hidden rounded-lg border border-border bg-surface-raised p-0 text-on-surface backdrop:bg-black/40"
    >
      {open ? (
        <div className="flex size-full flex-col">
          <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">{bar}</div>
            <button
              type="button"
              aria-label="Close"
              onClick={onClose}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded text-on-surface-muted hover:bg-surface-sunken"
            >
              <Icon name="x" />
            </button>
          </div>
          <div className="min-h-0 flex-1 bg-surface-inset">{children}</div>
        </div>
      ) : null}
    </dialog>
  );
}

/** Who recorded an entry: the CI job, the agent, or the person. */
function RecordedBy({ slide }: { slide: PreviewSlide }) {
  const { entry } = slide;
  const ci = traceCiSource(entry);
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-on-surface-muted">
      {ci !== null ? (
        <CiSourceLabel source={ci} />
      ) : entry.agent !== null ? (
        <span className="inline-flex min-w-0 items-center gap-1">
          <Icon name="bot" size={12} />
          <span className="truncate">{showBidi(entry.agent.name)}</span>
        </span>
      ) : entry.author !== null ? (
        <UserLink user={entry.author} />
      ) : null}
      <RelativeTime iso={entry.createdAt} />
    </p>
  );
}

function Carousel({ pick }: { pick: PreviewPick }) {
  const repo = useRepoRef();
  const { slides } = pick;
  const total = slides.length;
  const [index, setIndex] = useState(0);
  const [large, setLarge] = useState(false);
  // An entry recorded or taken back while the page is open can leave the index past the end.
  const at = Math.min(index, total - 1);
  const slide = slides[at]!;
  const { caption, alt } = slide.media;
  const place = `${at + 1} of ${total}`;
  const move = (by: number) => setIndex((at + by + total) % total);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (total < 2 || event.defaultPrevented) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    // A video seeks with the arrows. A frame's keys never reach the page at all.
    if (event.target instanceof HTMLMediaElement || event.target instanceof HTMLIFrameElement)
      return;
    event.preventDefault();
    move(event.key === "ArrowLeft" ? -1 : 1);
  };

  const arrows =
    total > 1 ? (
      <>
        <button
          type="button"
          aria-label="Previous"
          onClick={() => move(-1)}
          className={roundButton}
        >
          <Icon name="chevronLeft" size={14} />
        </button>
        <button type="button" aria-label="Next" onClick={() => move(1)} className={roundButton}>
          <Icon name="chevronRight" size={14} />
        </button>
      </>
    ) : null;

  return (
    <section
      aria-roledescription="carousel"
      aria-label="Preview"
      onKeyDown={onKeyDown}
      className="max-w-4xl space-y-2"
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h2 className="text-base font-semibold text-on-surface">Preview</h2>
        <span className="text-xs text-on-surface-muted">{previewSource(pick)}</span>
        <span className="ml-auto text-xs text-on-surface-muted tabular-nums">
          {at + 1} / {total}
        </span>
      </div>

      <div className="relative aspect-[16/10] max-h-[32rem] w-full overflow-hidden rounded-md border border-border bg-surface-inset">
        <div
          role="group"
          aria-roledescription="slide"
          aria-label={place}
          aria-live="polite"
          className="size-full"
        >
          {/* One of it at a time: a video or a document open larger is not also playing here. */}
          {large ? null : <SlideContent key={slide.media.url} slide={slide} arrows={total > 1} />}
        </div>
        {total > 1 ? (
          <>
            <button
              type="button"
              aria-label="Previous"
              onClick={() => move(-1)}
              className={`absolute top-1/2 left-2 -translate-y-1/2 ${roundButton}`}
            >
              <Icon name="chevronLeft" size={14} />
            </button>
            <button
              type="button"
              aria-label="Next"
              onClick={() => move(1)}
              className={`absolute top-1/2 right-2 -translate-y-1/2 ${roundButton}`}
            >
              <Icon name="chevronRight" size={14} />
            </button>
          </>
        ) : null}
        <button
          type="button"
          aria-label="Larger view"
          title="Larger view"
          onClick={() => setLarge(true)}
          // Small and in the corner: over an HTML document it sits inside the bar above the frame.
          className="absolute top-1 right-1 inline-flex size-6 items-center justify-center rounded border border-border bg-surface-raised text-on-surface-secondary hover:border-border-strong hover:text-on-surface"
        >
          <Icon name="maximize" size={12} />
        </button>
      </div>

      {total > 1 ? (
        <div role="group" aria-label="Slides" className="flex gap-1.5 overflow-x-auto py-0.5">
          {slides.map((each, position) => {
            const current = position === at;
            const own = each.media.kind === "image" ? imageSrc(each.media.url) : null;
            return (
              <button
                key={`${each.entry.id}:${each.media.url}`}
                type="button"
                aria-label={`${position + 1} of ${total}: ${each.media.alt}`}
                aria-current={current ? "true" : undefined}
                title={each.media.alt}
                onClick={() => setIndex(position)}
                className={`flex h-10 w-16 shrink-0 items-center justify-center overflow-hidden rounded border bg-surface-inset text-on-surface-muted ${
                  current
                    ? "border-accent text-on-surface"
                    : "border-border opacity-70 hover:border-border-strong hover:opacity-100"
                }`}
              >
                {own !== null ? (
                  <img
                    src={own}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="size-full object-cover"
                  />
                ) : (
                  <Icon name={PREVIEW_KIND[each.media.kind].icon} size={14} />
                )}
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="space-y-2">
        <div className="space-y-0.5">
          {caption !== null && caption.trim() !== "" ? (
            <p className="text-xs font-medium text-on-surface">{showBidi(caption)}</p>
          ) : null}
          <p className="text-xs text-on-surface-muted">{showBidi(alt)}</p>
        </div>
        {slide.entry.body.trim() !== "" ? (
          <Markdown source={slide.entry.body} references={repo} />
        ) : null}
        <RecordedBy slide={slide} />
      </div>

      <LargeView
        open={large}
        onClose={() => setLarge(false)}
        bar={
          <>
            {arrows}
            <span className="shrink-0 text-xs text-on-surface-muted tabular-nums">
              {at + 1} / {total}
            </span>
            <span className="min-w-0 truncate text-xs text-on-surface-secondary">
              {showBidi(caption !== null && caption.trim() !== "" ? caption : alt)}
            </span>
          </>
        }
      >
        <div role="group" aria-roledescription="slide" aria-label={place} className="size-full">
          <SlideContent key={slide.media.url} slide={slide} arrows={false} />
        </div>
      </LargeView>
    </section>
  );
}

/** The one line a branch with an agent and no preview shows: asking the agent for one. */
function AskForPreview() {
  const repo = useRepoRef();
  const state = useInstructions();
  const [sent, setSent] = useState(false);
  const ask = useMutation({
    mutationFn: () =>
      api.instructions.send({
        params: { ...repo, branch: state!.branchKey },
        payload: { source: "text", body: PREVIEW_REQUEST },
      }),
    onSuccess: () => {
      setSent(true);
      refreshInstructions();
    },
  });
  if (state === null || state.instructions === null || !state.canSend) return null;
  const asked =
    sent ||
    state.instructions.some(
      (item) =>
        item.body === PREVIEW_REQUEST && (item.status === "queued" || item.status === "delivered"),
    );
  return (
    <section
      aria-label="Preview"
      className="flex flex-wrap items-center gap-2 text-xs text-on-surface-muted"
    >
      <Icon name="image" size={14} />
      <span>No preview</span>
      {asked ? (
        <span role="status" className="inline-flex items-center gap-1 text-on-surface-secondary">
          <Icon name="check" size={12} className="text-success" />
          Asked
        </span>
      ) : (
        <Button size="sm" busy={ask.isPending} onClick={() => ask.mutate()}>
          <Icon name="send" size={11} />
          Ask for a preview
        </Button>
      )}
      <InlineError error={ask.error} />
    </section>
  );
}

export function PreviewCarousel({
  headRef,
  selected,
  latest,
  live,
  canAsk,
}: {
  /** The branch's own name, which its trace is filed under. */
  headRef: string;
  /** The version picked, and the branch's newest. Null where there is none. */
  selected: number | null;
  latest: number | null;
  /** An agent or a review is at work: ask again as the page does. */
  live: boolean;
  /** Nobody has shown what the change looks like, and the viewer could ask its agent to. */
  canAsk: boolean;
}) {
  const repo = useRepoRef();
  const previews = useQuery({
    ...previewsQuery(repo, headRef),
    refetchInterval: live ? LIVE_MS : false,
  });
  const pick = useMemo(
    () => pickPreviews(previews.data?.items ?? [], selected, latest),
    [previews.data, selected, latest],
  );
  // A group's own carousel: another version's previews start from their first.
  if (pick.slides.length > 0) return <Carousel key={pick.version ?? "pending"} pick={pick} />;
  return canAsk && previews.data !== undefined && !isUnavailable(previews.error) ? (
    <AskForPreview />
  ) : null;
}
