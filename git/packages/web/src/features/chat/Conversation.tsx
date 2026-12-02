/**
 * One chat: its title and what it costs, its container, the conversation as
 * a log, the call it waits on the person for, and the composer.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { Chat, ChatAvailability, ChatSummary } from "@infrawrench/git-contract";
import { api } from "../../api/client";
import { invalidate, queries, queryClient } from "../../api/queries";
import { useGo } from "../../components/AppLink";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/controls";
import { Input } from "../../components/forms";
import { Icon, Spinner } from "../../components/icons";
import { Markdown } from "../../components/Markdown";
import { Menu } from "../../components/Menu";
import { InlineError, QueryView } from "../../components/states";
import { paths, type RepoRef } from "../../lib/paths";
import { usePageTitle } from "../../lib/title";
import { Composer } from "./Composer";
import { formatCost, pendingApproval, prettyInput, type ToolView, type ViewItem } from "./items";
import { chatRequest, forgetTurn, startTurn, stopTurn, useLiveTurn } from "./live";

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
    // Answering in another window: look again until it is done.
    refetchInterval: (query) =>
      query.state.data?.status === "running" && !live.running ? 3000 : false,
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
  const items: ReadonlyArray<ViewItem> = live.items ?? chat.items;
  const elsewhere = chat.status === "running" && !live.running;
  const pending = live.running || elsewhere ? null : pendingApproval(items);
  const container = live.container ?? chat.container;
  const costMicros = live.costMicros ?? chat.costMicros;
  usePageTitle(chat.title, "Chat", `${repo.owner}/${repo.repo}`);

  const send = (request: Parameters<typeof startTurn>[2]) =>
    startTurn(repo, chat.id, request, items);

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
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <ChatHeader repo={repo} chat={chat} costMicros={costMicros} container={container} />
      <div role="log" aria-live="polite" aria-label="Messages" className="space-y-4">
        {items.length === 0 && !live.running ? (
          <p className="text-xs text-on-surface-muted">No messages yet</p>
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
        {live.running && items.at(-1)?.kind !== "assistant" ? (
          <p role="status" className="flex items-center gap-2 text-xs text-on-surface-muted">
            <Spinner size={12} />
            Answering
          </p>
        ) : null}
        {elsewhere ? (
          <p role="status" className="flex items-center gap-2 text-xs text-on-surface-muted">
            <Spinner size={12} />
            Answering in another window
          </p>
        ) : null}
        {live.error === null ? null : (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-md border border-danger/40 px-3 py-2 text-xs text-danger"
          >
            <Icon name="alertCircle" className="mt-px" />
            {live.error}
          </p>
        )}
        <div ref={end} />
      </div>
      {availability.chat ? (
        <Composer
          running={live.running}
          disabled={elsewhere}
          onSend={(message) => send({ message })}
          onStop={() => stopTurn(chat.id)}
        />
      ) : (
        <p className="text-xs text-on-surface-muted">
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
      </div>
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

function ItemView({ item, repo }: { item: ViewItem; repo: RepoRef }) {
  switch (item.kind) {
    case "user":
      return (
        <div className="flex justify-end">
          <div className="max-w-[85%] rounded-md border border-border bg-surface px-3 py-2 text-xs whitespace-pre-wrap text-on-surface">
            <span className="sr-only">You: </span>
            {item.text}
          </div>
        </div>
      );
    case "assistant":
      return <Markdown source={item.text} references={repo} className="text-xs" />;
    case "tool":
      return <ToolRow tool={item} />;
  }
}

const STATE_LABEL: Record<ToolView["state"], string> = {
  running: "Running",
  ok: "Done",
  error: "Failed",
  declined: "Declined",
  pending: "Waiting for approval",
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
  }
}

function ToolRow({ tool }: { tool: ToolView }) {
  return (
    <div className="space-y-0.5">
      <div className="flex min-w-0 items-center gap-2 text-xs" title={tool.summary ?? undefined}>
        <ToolStateIcon state={tool.state} />
        <span className="sr-only">{STATE_LABEL[tool.state]}:</span>
        <span className="shrink-0 text-on-surface-secondary">{tool.title}</span>
        <span className="min-w-0 truncate font-mono text-[11px] text-on-surface-muted">
          {tool.input}
        </span>
      </div>
      {tool.state === "error" && tool.summary !== null ? (
        <p className="pl-5 text-[11px] text-danger">{tool.summary}</p>
      ) : null}
    </div>
  );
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
      className="space-y-2 rounded-md border border-warning/50 bg-surface p-3"
    >
      <div className="flex items-center gap-2 text-xs">
        <Icon name="clock" size={12} className="text-warning" />
        <span className="font-medium text-on-surface">{tool.title}</span>
      </div>
      <pre className="code-surface max-h-80 overflow-auto rounded border border-border px-3 py-2 font-mono text-[11px] whitespace-pre-wrap text-on-surface">
        {prettyInput(tool.input)}
      </pre>
      {declining ? (
        <form
          className="flex flex-wrap items-center gap-2"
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
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="primary"
            busy={busy === "approve"}
            onClick={() => void run("approve", onApprove)}
          >
            Approve
          </Button>
          <Button size="sm" disabled={busy !== null} onClick={() => setDeclining(true)}>
            Decline
          </Button>
        </div>
      )}
    </section>
  );
}
