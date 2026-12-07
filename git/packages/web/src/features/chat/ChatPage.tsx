/**
 * The Chat tab: the reader's chats with the repository down the side, and
 * the conversation beside them. `/chat` is a new chat: its first message
 * creates the chat, goes to `/chat/:id` and is sent there as its first turn.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ChatAvailability, ChatSummary, ChatTurnOptions } from "@infrawrench/git-contract";
import { api } from "../../api/client";
import { invalidate, queries, queryClient } from "../../api/queries";
import { AppLink, useGo } from "../../components/AppLink";
import { ButtonLink, buttonClass } from "../../components/Button";
import { Icon } from "../../components/icons";
import { RelativeTime } from "../../components/people";
import { RefPicker } from "../../components/RefPicker";
import { EmptyState, ErrorState, Loading } from "../../components/states";
import { useRepoRef, useRepository } from "../../layout/RepoLayout";
import { paths, type RepoRef } from "../../lib/paths";
import { signInHref, useSession } from "../../lib/session";
import { pageColumn } from "../../lib/shell";
import { usePageTitle } from "../../lib/title";
import { Composer, FILL_PAGE } from "./Composer";
import { Conversation } from "./Conversation";
import { composerTriggerClass } from "./ModelPicker";
import { startTurn } from "./live";

export function ChatPage({ chatId }: { chatId?: string | undefined }) {
  const repo = useRepoRef();
  const session = useSession();
  usePageTitle(chatId === undefined ? "New chat" : null, "Chat", `${repo.owner}/${repo.repo}`);

  if (session.data === undefined) return <Loading shape="page" />;
  if (session.data.user === null) {
    return (
      <div className={pageColumn("wide")}>
        <EmptyState
          action={
            <a href={signInHref()} className={buttonClass("primary")}>
              Sign in
            </a>
          }
        >
          Sign in to chat with this repository
        </EmptyState>
      </div>
    );
  }
  return <SignedInChat repo={repo} chatId={chatId} />;
}

function SignedInChat({ repo, chatId }: { repo: RepoRef; chatId: string | undefined }) {
  const list = useQuery(queries.chats.list({ params: repo }));
  if (list.isPending) return <Loading shape="page" />;
  if (list.error !== null) {
    return (
      <div className={pageColumn("wide")}>
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      </div>
    );
  }
  const { chats, availability } = list.data;
  return (
    <div
      className={`${pageColumn("wide")} grid items-start gap-6 md:grid-cols-[15rem_minmax(0,1fr)]`}
    >
      <ChatList repo={repo} chats={chats} current={chatId} />
      <section aria-label="Conversation" className="min-w-0">
        {chatId === undefined ? (
          <NewChat repo={repo} availability={availability} />
        ) : (
          <Conversation key={chatId} repo={repo} chatId={chatId} availability={availability} />
        )}
      </section>
    </div>
  );
}

function ChatList({
  repo,
  chats,
  current,
}: {
  repo: RepoRef;
  chats: ReadonlyArray<ChatSummary>;
  current: string | undefined;
}) {
  return (
    <nav aria-label="Chats" className="space-y-2 md:sticky md:top-16">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-on-surface">Chats</h2>
        <ButtonLink
          href={paths.chat(repo)}
          size="sm"
          aria-current={current === undefined ? "page" : undefined}
        >
          <Icon name="messageSquarePlus" size={12} />
          New chat
        </ButtonLink>
      </div>
      {chats.length === 0 ? (
        <p className="px-2 py-1 text-xs text-on-surface-muted">No chats yet</p>
      ) : (
        <ul className="space-y-px">
          {chats.map((chat) => {
            const active = chat.id === current;
            return (
              <li key={chat.id}>
                <AppLink
                  href={paths.chat(repo, chat.id)}
                  aria-current={active ? "page" : undefined}
                  className={`flex items-center gap-2 rounded px-2 py-1.5 text-xs hover:bg-surface-sunken ${
                    active ? "bg-surface-sunken text-on-surface" : "text-on-surface-secondary"
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate">{chat.title}</span>
                  {chat.container ? (
                    <span
                      className="size-1.5 shrink-0 rounded-full bg-success"
                      title="Container running"
                    >
                      <span className="sr-only">Container running</span>
                    </span>
                  ) : null}
                  <RelativeTime iso={chat.updatedAt} className="shrink-0 text-on-surface-muted" />
                </AppLink>
              </li>
            );
          })}
        </ul>
      )}
    </nav>
  );
}

/** `/chat`: the composer, and the branch the new chat reads. */
function NewChat({ repo, availability }: { repo: RepoRef; availability: ChatAvailability }) {
  const repository = useRepository();
  const go = useGo();
  const [ref, setRef] = useState(repository.defaultBranch);
  const [error, setError] = useState<string | null>(null);

  if (!availability.chat) {
    return <EmptyState>{availability.reason ?? "Chat is not available here"}</EmptyState>;
  }

  const send = async (message: string, options: ChatTurnOptions): Promise<boolean> => {
    setError(null);
    let chat: ChatSummary;
    try {
      chat = await api.chats.create({
        params: repo,
        payload: ref === repository.defaultBranch ? {} : { ref },
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The chat could not be started");
      return false;
    }
    // The new chat has nothing stored yet: show it as empty while its first turn streams.
    queryClient.setQueryData(queries.chats.get({ params: { ...repo, chatId: chat.id } }).queryKey, {
      ...chat,
      items: [],
      watching: 0,
    });
    void invalidate("chats", "list");
    void startTurn(repo, chat.id, { ...options, message }, []);
    go(paths.chat(repo, chat.id));
    return true;
  };

  return (
    <div className={`${FILL_PAGE} mx-auto flex w-full max-w-[46rem] flex-col justify-end gap-3`}>
      {error === null ? null : (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      <Composer
        onSend={send}
        running={false}
        autoFocus
        controls={
          repository.isEmpty ? null : (
            <RefPicker
              repo={repo}
              value={ref}
              kind="branch"
              branchesOnly
              label="branch"
              side="top"
              triggerClassName={composerTriggerClass}
              onSelect={(name) => setRef(name)}
            />
          )
        }
      />
    </div>
  );
}
