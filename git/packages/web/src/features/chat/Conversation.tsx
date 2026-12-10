/**
 * One chat: its title and what it costs, its container, who decides on its
 * changes (the person each time, or nobody: autonomous mode), the
 * conversation as a log, the call it waits on the person for, and the
 * composer.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  CHAT_AUTONOMOUS_AGENT_PAGES,
  CHAT_AUTONOMOUS_BUDGET_MICROS,
  branchPagePath,
  chatEventSummary,
  type Chat,
  type ChatAutonomy,
  type ChatAvailability,
  type ChatEvent,
  type ChatSummary,
} from "@infrawrench/git-contract";
import { api } from "../../api/client";
import { invalidate, queries, queryClient } from "../../api/queries";
import { AppLink, useGo } from "../../components/AppLink";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { ConfirmDialog, Segmented } from "../../components/controls";
import { Input } from "../../components/forms";
import { Icon, type IconName, Spinner } from "../../components/icons";
import { Markdown } from "../../components/Markdown";
import { Menu } from "../../components/Menu";
import { RelativeTime } from "../../components/people";
import { InlineError, QueryView } from "../../components/states";
import { useRepository } from "../../layout/RepoLayout";
import { paths, type RepoRef } from "../../lib/paths";
import { usePageTitle } from "../../lib/title";
import { Composer, FILL_PAGE } from "./Composer";
import {
  commandOf,
  followedItems,
  formatCost,
  formatElapsed,
  lastLines,
  pendingApproval,
  prettyInput,
  terminalText,
  type ToolView,
  type ViewItem,
  wokenByForge,
} from "./items";
import { chatRequest, followEvery, forgetTurn, startTurn, stopTurn, useLiveTurn } from "./live";
import { useChatChoice } from "./ModelPicker";

export function Conversation({
  repo,
  chatId,
  availability,
}: {
  repo: RepoRef;
  chatId: string;
  availability: ChatAvailability;
}) {
  const live = useLiveTurn(chatId);
  const chat = useQuery({
    ...queries.chats.get(chatRequest(repo, chatId)),
    // A turn this page did not send (the forge's, or another window's) is followed by reading again.
    refetchInterval: (query) => followEvery(query.state.data, live.running),
  });
  return (
    <QueryView query={chat} shape="text">
      {(data) => <ChatView repo={repo} chat={data} availability={availability} />}
    </QueryView>
  );
}

function ChatView({
  repo,
  chat,
  availability,
}: {
  repo: RepoRef;
  chat: Chat;
  availability: ChatAvailability;
}) {
  const live = useLiveTurn(chat.id);
  const elsewhere = chat.status === "running" && !live.running;
  const items: ReadonlyArray<ViewItem> =
    live.items ?? (elsewhere ? followedItems(chat.items) : chat.items);
  const woken = elsewhere && wokenByForge(items);
  const pending = live.running || elsewhere ? null : pendingApproval(items);
  const container = live.container ?? chat.container;
  const costMicros = live.costMicros ?? chat.costMicros;
  usePageTitle(chat.title, "Chat", `${repo.owner}/${repo.repo}`);

  const choice = useChatChoice();
  // An approval goes on with the model and effort chosen now, as a message does.
  const send = (request: Parameters<typeof startTurn>[2]) =>
    startTurn(repo, chat.id, { ...choice.options, ...request }, items);

  // Stay at the newest line while the answer grows, unless the reader scrolled up.
  const end = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useEffect(() => {
    const onScroll = () => {
      following.current =
        window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 120;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  useEffect(() => {
    if (following.current) end.current?.scrollIntoView?.({ block: "end" });
  }, [items]);

  return (
    <div className={`${FILL_PAGE} mx-auto flex w-full max-w-[46rem] flex-col gap-4`}>
      <ChatHeader repo={repo} chat={chat} costMicros={costMicros} container={container} />
      <div
        role="log"
        aria-live="polite"
        aria-label="Messages"
        className="flex min-h-40 flex-1 flex-col gap-4 pt-2"
      >
        {items.length === 0 && !live.running ? (
          <p className="py-16 text-center text-sm text-on-surface-muted">No messages yet</p>
        ) : null}
        {items.map((item, index) =>
          item.kind === "tool" && item === pending ? (
            <ApprovalCard
              key={`${item.id}-approval`}
              tool={item}
              onApprove={() => send({ approve: item.id })}
              onDecline={(reason) =>
                send(reason === "" ? { decline: item.id } : { decline: item.id, reason })
              }
            />
          ) : (
            <ItemView
              key={item.kind === "tool" ? item.id : `${item.kind}-${index}`}
              item={item}
              repo={repo}
            />
          ),
        )}
        {live.running && answering(items.at(-1)) ? (
          <p role="status" className="flex items-center gap-2 text-xs text-on-surface-muted">
            <Spinner size={12} />
            <span className="animate-pulse">Answering</span>
          </p>
        ) : null}
        {elsewhere ? (
          <p role="status" className="flex items-center gap-2 text-xs text-on-surface-muted">
            <Spinner size={12} />
            {woken ? "Answering forge events" : "Answering in another window"}
          </p>
        ) : null}
        {live.error === null ? null : (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-md bg-danger/10 px-2.5 py-1.5 text-xs text-danger"
          >
            <Icon name="alertCircle" size={13} className="mt-px shrink-0" />
            {live.error}
          </p>
        )}
        <div ref={end} />
      </div>
      {availability.chat ? (
        <Composer
          running={live.running}
          disabled={elsewhere}
          onSend={(message, options) => send({ ...options, message })}
          onStop={() => stopTurn(chat.id)}
        />
      ) : (
        <p className="pb-4 text-xs text-on-surface-muted">
          {availability.reason ?? "Chat is not available here"}
        </p>
      )}
    </div>
  );
}

function ChatHeader({
  repo,
  chat,
  costMicros,
  container,
}: {
  repo: RepoRef;
  chat: Chat;
  costMicros: number;
  container: boolean;
}) {
  const go = useGo();
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(chat.title);
  const [removing, setRemoving] = useState(false);
  const request = chatRequest(repo, chat.id);

  const updateSummary = (summary: ChatSummary) => {
    queryClient.setQueryData<Chat>(queries.chats.get(request).queryKey, (current) =>
      current === undefined ? current : { ...current, ...summary },
    );
    void invalidate("chats", "list");
  };

  const rename = useMutation({
    mutationFn: (next: string) => api.chats.update({ ...request, payload: { title: next } }),
    onSuccess: (summary) => {
      updateSummary(summary);
      setRenaming(false);
    },
  });
  const remove = useMutation({
    mutationFn: () => api.chats.remove(request),
    onSuccess: () => {
      forgetTurn(chat.id);
      queryClient.removeQueries({ queryKey: queries.chats.get(request).queryKey });
      void invalidate("chats", "list");
      go(paths.chat(repo), { replace: true });
    },
  });
  const stopContainer = useMutation({
    mutationFn: () => api.chats.stopContainer(request),
    onSuccess: updateSummary,
  });

  const submitTitle = (event: FormEvent) => {
    event.preventDefault();
    const next = title.trim();
    if (next === "" || next === chat.title) {
      setRenaming(false);
      return;
    }
    rename.mutate(next);
  };

  return (
    <header className="space-y-1.5 border-b border-border pb-3">
      <div className="flex items-start gap-2">
        {renaming ? (
          <form onSubmit={submitTitle} className="flex min-w-0 flex-1 items-center gap-2">
            <Input
              aria-label="Title"
              value={title}
              maxLength={200}
              autoFocus
              onChange={(event) => setTitle(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setTitle(chat.title);
                  setRenaming(false);
                }
              }}
              className="text-sm"
            />
            <Button type="submit" size="sm" variant="primary" busy={rename.isPending}>
              Save
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setTitle(chat.title);
                setRenaming(false);
              }}
            >
              Cancel
            </Button>
          </form>
        ) : (
          <h1 className="min-w-0 flex-1 truncate text-base font-semibold text-on-surface">
            {chat.title}
          </h1>
        )}
        <Menu
          label="Chat"
          align="end"
          items={[
            {
              label: "Rename",
              icon: <Icon name="pencil" />,
              onSelect: () => {
                setTitle(chat.title);
                setRenaming(true);
              },
            },
            {
              label: "Delete",
              icon: <Icon name="trash" />,
              danger: true,
              separated: true,
              onSelect: () => setRemoving(true),
            },
          ]}
          trigger={({ props }) => (
            <button
              {...props}
              type="button"
              aria-label="Chat actions"
              aria-haspopup="menu"
              className="inline-flex size-7 items-center justify-center rounded text-on-surface-muted hover:bg-surface-sunken"
            >
              <Icon name="moreHorizontal" />
            </button>
          )}
        />
      </div>
      <InlineError error={rename.error} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-on-surface-muted">
        <span className="inline-flex items-center gap-1">
          <Icon name="gitBranch" size={12} />
          <span className="font-mono">{chat.ref}</span>
        </span>
        <span title="What this chat has cost" className="tabular-nums">
          {formatCost(costMicros)}
        </span>
        {container ? (
          <span className="inline-flex items-center gap-1.5">
            <Badge tone="success">
              <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
              Container running
            </Badge>
            <Button
              size="sm"
              variant="ghost"
              busy={stopContainer.isPending}
              onClick={() => stopContainer.mutate()}
              aria-label="Stop container"
            >
              Stop
            </Button>
          </span>
        ) : null}
        <AutonomyControl repo={repo} chat={chat} onChanged={updateSummary} />
      </div>
      {chat.autonomyNote === null ? null : (
        <p
          role="status"
          className="flex items-start gap-2 rounded-md bg-warning/10 px-2.5 py-1.5 text-xs text-on-surface"
        >
          <Icon name="shield" size={13} className="mt-px shrink-0 text-warning" />
          {chat.autonomyNote}
        </p>
      )}
      <InlineError error={stopContainer.error} />
      <ConfirmDialog
        open={removing}
        onClose={() => setRemoving(false)}
        onConfirm={() => remove.mutate()}
        title="Delete chat"
        confirmLabel="Delete"
        busy={remove.isPending}
      >
        <p>
          Delete <span className="font-medium">{chat.title}</span> and its conversation?
        </p>
        <InlineError error={remove.error} />
      </ConfirmDialog>
    </header>
  );
}

/**
 * Who decides on the chat's changes. Turning autonomous mode on is confirmed
 * first, with what it does and where it stops; turning it off is one click,
 * and holds for a turn that is running. Offered to those who can write to
 * the repository, and to anyone whose chat has it on, so it can be put off.
 */
function AutonomyControl({
  repo,
  chat,
  onChanged,
}: {
  repo: RepoRef;
  chat: Chat;
  onChanged: (summary: ChatSummary) => void;
}) {
  const repository = useRepository();
  const [confirming, setConfirming] = useState(false);
  const set = useMutation({
    mutationFn: (autonomy: ChatAutonomy) =>
      api.chats.setAutonomy({ ...chatRequest(repo, chat.id), payload: { autonomy } }),
    onSuccess: (summary) => {
      onChanged(summary);
      setConfirming(false);
    },
  });
  if (!repository.viewer.canPush && chat.autonomy === "ask") return null;
  return (
    <>
      <Segmented<ChatAutonomy>
        label="Changes to the repository"
        value={chat.autonomy}
        onChange={(next) => {
          if (next === chat.autonomy || set.isPending) return;
          set.reset();
          if (next === "full") setConfirming(true);
          else set.mutate("ask");
        }}
        options={[
          { value: "ask", label: "Ask first" },
          { value: "full", label: "Autonomous" },
        ]}
      />
      {confirming ? null : <InlineError error={set.error} />}
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() => set.mutate("full")}
        title="Turn on autonomous mode"
        confirmLabel="Turn on"
        busy={set.isPending}
      >
        <p>
          This chat will change{" "}
          <span className="font-medium">
            {repo.owner}/{repo.repo}
          </span>{" "}
          as you without asking first: open branch pages, start agents, comment, review and merge.
          Each change is shown in the conversation as run automatically.
        </p>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            It still asks before deleting a branch, overriding or dismissing a finding, or
            dismissing a review, and for anything in another repository.
          </li>
          <li>
            It goes back to asking once it has cost {formatCost(CHAT_AUTONOMOUS_BUDGET_MICROS)}, or
            has an agent at work on {CHAT_AUTONOMOUS_AGENT_PAGES} open branch pages and wants
            another.
          </li>
        </ul>
        <InlineError error={set.error} />
      </ConfirmDialog>
    </>
  );
}

function ItemView({ item, repo }: { item: ViewItem; repo: RepoRef }) {
  switch (item.kind) {
    case "user":
      return (
        <div className="max-w-[80%] self-end rounded-2xl rounded-br-md bg-surface-sunken px-3.5 py-2 text-sm whitespace-pre-wrap text-on-surface">
          <span className="sr-only">You: </span>
          {item.text}
        </div>
      );
    case "assistant":
      return <Markdown source={item.text} references={repo} className="text-sm" />;
    case "tool":
      return <ToolRow tool={item} />;
    case "events":
      return <ForgeEvents events={item.events} />;
  }
}

const EVENT_ICON: Record<ChatEvent["kind"], IconName> = {
  version_pushed: "upload",
  checks_finished: "listChecks",
  review_done: "eye",
  deploy_steps_added: "listChecks",
  ready_for_review: "circleDot",
  merged: "gitMerge",
  closed: "circleSlash",
};

/** The colour of an event's mark: how its checks went, a merge, or nothing to say. */
const eventTone = (event: ChatEvent): string => {
  if (event.kind === "checks_finished")
    return event.passed === true ? "text-success" : "text-danger";
  if (event.kind === "review_done" && (event.mustFix ?? 0) > 0) return "text-danger";
  if (
    event.kind === "deploy_steps_added" &&
    (event.deployStepsTotal ?? 0) > (event.deployStepsDone ?? 0)
  )
    return "text-warning";
  if (event.kind === "merged") return "text-success";
  return "text-on-surface-muted";
};

/**
 * What the forge told the chat about the pages it watches: a quiet row of
 * the conversation, never drawn as the person speaking. Each line is a page
 * and what happened to it.
 */
function ForgeEvents({ events }: { events: ReadonlyArray<ChatEvent> }) {
  return (
    <div className="rounded-lg border border-dashed border-border px-2.5 py-1.5 text-xs text-on-surface-muted">
      <p className="flex items-center gap-1.5 text-[11px] font-medium">
        <Icon name="zap" size={11} />
        Forge events
      </p>
      <ul className="mt-1 space-y-0.5">
        {events.map((event, index) => {
          const [owner = "", name = ""] = event.page.repository.split("/");
          return (
            <li key={`${event.kind}-${event.page.key}-${index}`} className="flex min-w-0 gap-1.5">
              <Icon
                name={EVENT_ICON[event.kind]}
                size={12}
                className={`mt-0.5 shrink-0 ${eventTone(event)}`}
              />
              <span className="min-w-0 flex-1">
                <AppLink
                  href={branchPagePath(owner, name, event.page.key)}
                  className="font-medium text-on-surface-secondary hover:underline"
                >
                  #{event.page.number} {event.page.title}
                </AppLink>{" "}
                {chatEventSummary(event)}
              </span>
              <RelativeTime iso={event.at} className="shrink-0 tabular-nums" />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * Whether to show that the model is working after `last`: not while it is
 * writing (the text grows) or a call runs (the call shows its own progress).
 */
function answering(last: ViewItem | undefined): boolean {
  if (last?.kind === "assistant") return false;
  return !(last?.kind === "tool" && last.state === "running");
}

const STATE_LABEL: Record<ToolView["state"], string> = {
  running: "Running",
  ok: "Done",
  error: "Failed",
  declined: "Declined",
  pending: "Waiting for approval",
  queued: "Not run yet",
};

function ToolStateIcon({ state }: { state: ToolView["state"] }) {
  switch (state) {
    case "running":
      return <Spinner size={12} />;
    case "ok":
      return <Icon name="check" size={12} className="text-success" />;
    case "error":
      return <Icon name="xCircle" size={12} className="text-danger" />;
    case "declined":
      return <Icon name="ban" size={12} className="text-on-surface-muted" />;
    case "pending":
      return <Icon name="clock" size={12} className="text-warning" />;
    case "queued":
      return <Icon name="clock" size={12} className="text-on-surface-muted" />;
  }
}

/** Lines of a running command's output shown while its row is closed. */
const TAIL_LINES = 6;

/**
 * One call: a line with its state, opening to what it was asked and what it
 * answered. A running command shows the end of its output under the line as
 * it prints, open or not, and how long it has run.
 */
function ToolRow({ tool }: { tool: ToolView }) {
  const [open, setOpen] = useState(false);
  const answer = tool.summary ?? null;
  const command = commandOf(tool);
  const running = tool.state === "running";
  const output = tool.output === undefined ? null : terminalText(tool.output);
  const watching = running && command !== null;
  // A command that ran but failed is still a call that went well: its exit code says otherwise.
  const exit = command !== null && answer !== null ? /^exit code (-?\d+)/.exec(answer) : null;
  const failedExit = exit !== null && exit[1] !== "0" ? exit[1]! : null;
  return (
    <div className="rounded-lg border border-border bg-surface-raised text-xs shadow-[var(--shadow-tile)]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        title={answer ?? undefined}
        className="flex h-8 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left hover:bg-surface-sunken"
      >
        <span className="flex size-5 shrink-0 items-center justify-center rounded bg-surface-sunken text-on-surface-muted">
          <Icon name={toolIcon(tool.name)} size={12} />
        </span>
        <span className="sr-only">{STATE_LABEL[tool.state]}:</span>
        <span className="shrink-0 font-medium text-on-surface">{tool.title}</span>
        {tool.auto ? (
          <span className="shrink-0 rounded bg-surface-sunken px-1.5 py-px text-[11px] text-on-surface-secondary">
            {running ? "Running automatically" : "Ran automatically"}
          </span>
        ) : null}
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-on-surface-muted">
          {command ?? inputLine(tool.input)}
        </span>
        {running ? <Elapsed /> : null}
        {failedExit !== null ? (
          <span className="shrink-0 font-mono text-[11px] text-danger">exit {failedExit}</span>
        ) : null}
        <ToolStateIcon state={tool.state} />
        <Icon
          name="chevronRight"
          size={12}
          className={`shrink-0 text-on-surface-muted transition-transform ${open ? "rotate-90" : ""}`}
        />
      </button>
      {watching && !open ? <OutputTail output={output} /> : null}
      {tool.state === "error" && answer !== null && !open ? (
        <p className="border-t border-border px-2.5 py-1.5 text-[11px] text-danger">{answer}</p>
      ) : null}
      {open ? (
        <div className="space-y-2 border-t border-border p-2">
          {command !== null ? (
            <pre className="code-surface max-h-48 overflow-auto rounded bg-surface-sunken p-2 font-mono text-[11px] whitespace-pre-wrap text-on-surface">
              <span className="text-on-surface-muted select-none">$ </span>
              {command}
            </pre>
          ) : (
            <pre className="code-surface max-h-48 overflow-auto rounded bg-surface-sunken p-2 font-mono text-[11px] whitespace-pre-wrap text-on-surface">
              {prettyInput(tool.input)}
            </pre>
          )}
          {output !== null ? <FollowingOutput output={output} running={running} /> : null}
          {answer !== null && output !== null && tool.state === "ok" ? (
            <p className="px-0.5 font-mono text-[11px] text-on-surface-muted">
              {answer.split("\n")[0]}
            </p>
          ) : answer !== null ? (
            <pre
              className={`code-surface max-h-64 overflow-auto rounded bg-surface-sunken p-2 font-mono text-[11px] whitespace-pre-wrap ${
                tool.state === "error" ? "text-danger" : "text-on-surface"
              }`}
            >
              {answer}
            </pre>
          ) : watching && output === null ? (
            <OutputTail output={null} />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** How long the call has run, counted from when the page first saw it. */
function Elapsed() {
  const [started] = useState(() => Date.now());
  const [now, setNow] = useState(started);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <span className="shrink-0 font-mono text-[11px] text-on-surface-muted tabular-nums">
      {formatElapsed(now - started)}
    </span>
  );
}

/** The last lines a running command printed, under its closed row. */
function OutputTail({ output }: { output: string | null }) {
  const lines = output === null ? [] : lastLines(output, TAIL_LINES);
  return (
    <div
      aria-live="off"
      aria-label="Latest output"
      className="code-surface mx-2 mb-2 overflow-hidden rounded bg-surface-sunken px-2 py-1.5 font-mono text-[11px] leading-4"
    >
      {lines.length === 0 ? (
        <span className="animate-pulse text-on-surface-muted">Waiting for output…</span>
      ) : (
        lines.map((line, index) => (
          <div
            key={index}
            className={`truncate whitespace-pre ${
              index === lines.length - 1 ? "text-on-surface" : "text-on-surface-muted"
            }`}
          >
            {line === "" ? "\u00a0" : line}
          </div>
        ))
      )}
    </div>
  );
}

/** A command's whole live output, kept scrolled to its end while it runs unless the reader scrolls up. */
function FollowingOutput({ output, running }: { output: string; running: boolean }) {
  const box = useRef<HTMLPreElement>(null);
  const following = useRef(true);
  useEffect(() => {
    const element = box.current;
    if (element && following.current) element.scrollTop = element.scrollHeight;
  }, [output]);
  return (
    <pre
      ref={box}
      aria-label={running ? "Output so far" : "Output"}
      onScroll={(event) => {
        const element = event.currentTarget;
        following.current = element.scrollTop + element.clientHeight >= element.scrollHeight - 16;
      }}
      className="code-surface max-h-72 overflow-auto rounded bg-surface-sunken p-2 font-mono text-[11px] whitespace-pre-wrap text-on-surface"
    >
      {output === "" ? (
        <span className="animate-pulse text-on-surface-muted">Waiting for output…</span>
      ) : (
        output
      )}
    </pre>
  );
}

/** The input's first string, for the line: a path, a query, a command. */
function inputLine(input: string): string {
  try {
    const value = JSON.parse(input) as unknown;
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      for (const field of Object.values(value)) if (typeof field === "string") return field;
      return "";
    }
  } catch {
    // Cut off (a long input is shortened): show it as it is.
  }
  return input === "{}" ? "" : input;
}

function toolIcon(name: string): IconName {
  if (/container|command|write_file/.test(name)) return "terminal";
  if (/search|grep|find/.test(name)) return "search";
  if (/branch|pull|merge/.test(name)) return "gitBranch";
  if (/commit|history|log|blame/.test(name)) return "history";
  if (/issue/.test(name)) return "circleDot";
  if (/file|tree|read/.test(name)) return "file";
  return "code";
}

function ApprovalCard({
  tool,
  onApprove,
  onDecline,
}: {
  tool: ToolView;
  onApprove: () => Promise<boolean>;
  onDecline: (reason: string) => Promise<boolean>;
}) {
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<"approve" | "decline" | null>(null);

  const run = async (which: "approve" | "decline", action: () => Promise<boolean>) => {
    setBusy(which);
    try {
      await action();
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      aria-label={`Approve ${tool.title}`}
      className="rounded-lg border border-warning/60 bg-warning/5 text-xs"
    >
      <div className="flex items-center gap-2 px-2.5 py-2">
        <Icon name="shield" size={14} className="shrink-0 text-warning" />
        <span className="min-w-0 flex-1 text-on-surface">
          Wants to <span className="font-medium">{tool.title.toLowerCase()}</span>
        </span>
      </div>
      {tool.reason === null ? null : (
        <p className="px-2.5 pb-2 text-on-surface-secondary">{tool.reason}</p>
      )}
      <pre className="code-surface mx-2.5 mb-2 max-h-80 overflow-auto rounded bg-surface-sunken p-2 font-mono text-[11px] whitespace-pre-wrap text-on-surface">
        {prettyInput(tool.input)}
      </pre>
      {declining ? (
        <form
          className="flex flex-wrap items-center gap-2 border-t border-border px-2.5 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            void run("decline", () => onDecline(reason.trim()));
          }}
        >
          <Input
            aria-label="Reason"
            placeholder="Reason (optional)"
            value={reason}
            autoFocus
            onChange={(event) => setReason(event.target.value)}
            className="min-w-48 flex-1"
          />
          <Button type="submit" size="sm" variant="danger" busy={busy === "decline"}>
            Decline
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDeclining(false)}>
            Cancel
          </Button>
        </form>
      ) : (
        <div className="flex items-center gap-2 border-t border-border px-2.5 py-2">
          <Button
            size="sm"
            variant="primary"
            busy={busy === "approve"}
            onClick={() => void run("approve", onApprove)}
          >
            <Icon name="check" size={12} />
            Approve
          </Button>
          <Button size="sm" disabled={busy !== null} onClick={() => setDeclining(true)}>
            <Icon name="x" size={12} />
            Decline
          </Button>
        </div>
      )}
    </section>
  );
}
