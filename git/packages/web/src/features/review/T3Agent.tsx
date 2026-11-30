/**
 * The T3 Code fields of naming a branch's agent: the environment, the thread
 * (a new one, or one that already runs), the project and the model. Shared
 * by starting work (`start-work.tsx`) and by connecting an agent to a page
 * that has none (`Agent.tsx`), which send the same `AgentLinkSet`.
 *
 * Every list here is asked of somebody's machine, which can be asleep, slow
 * or refusing. None of them may leave the fields loading for good: a list
 * that fails says why, with Retry, and the work can still start where it
 * does not need it (a new thread needs no thread list, and a model can be
 * left to the project or the forge).
 */
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { AgentLinkSet } from "@infrawrench/git-contract";
import { queries } from "../../api/queries";
import { AppLink } from "../../components/AppLink";
import { Button } from "../../components/Button";
import { Field, Select } from "../../components/forms";
import { Loading } from "../../components/states";
import { useRepoRef } from "../../layout/RepoLayout";
import { paths } from "../../lib/paths";
import { useSession } from "../../lib/session";
import { isUnavailable, optional } from "./optional";
import { useT3ModelFields } from "./T3Model";

const NEW_THREAD = "";

export interface T3AgentFields {
  /** False where the server does not serve T3 Code at all. */
  readonly offered: boolean;
  /** The fields, or why there are none (loading, no environment, a refusal). */
  readonly fields: ReactNode;
  /** Whether an agent can be named now. */
  readonly ready: boolean;
  /** What to send, once `ready`. */
  readonly agent: () => AgentLinkSet | undefined;
}

/** What a list from the environment failed with, as a sentence. */
const reason = (error: Error): string => error.message || "No answer";

export function useT3AgentFields({ enabled }: { enabled: boolean }): T3AgentFields {
  const repo = useRepoRef();
  const session = useSession();
  const signedIn = session.data?.user != null;
  const [environmentId, setEnvironmentId] = useState<string | null>(null);
  const [threadId, setThreadId] = useState(NEW_THREAD);
  const [projectId, setProjectId] = useState("");

  const environments = useQuery({ ...optional(queries.t3.list()), enabled: signedIn });
  const offered = !isUnavailable(environments.error);
  const connected = (environments.data?.environments ?? []).filter(
    (item) => item.status === "connected",
  );
  const environment = connected.find((item) => item.id === environmentId) ?? connected[0] ?? null;
  const threads = useQuery({
    ...optional(queries.t3.listThreads({ params: { environmentId: environment?.id ?? "" } })),
    enabled: enabled && environment !== null,
  });
  // A list that failed is as settled as one that answered: the work starts on a new thread.
  const threadsSettled = threads.data !== undefined || threads.error !== null;
  const thread = (threads.data?.threads ?? []).find((item) => item.id === threadId) ?? null;
  const projects = [
    ...new Map(
      (threads.data?.threads ?? []).flatMap((item) =>
        item.projectId === null ? [] : [[item.projectId, item.projectName ?? item.projectId]],
      ),
    ),
  ] as Array<[string, string]>;

  // A thread that already runs has its model: only a new one is given one.
  const model = useT3ModelFields({
    environmentId: environment?.id ?? null,
    repo,
    enabled: enabled && environment !== null && threadsSettled && thread === null,
  });

  const agent = (): AgentLinkSet | undefined => {
    if (environment === null) return undefined;
    const project = thread?.projectId ?? (projectId === "" ? projects[0]?.[0] : projectId);
    return {
      kind: "t3",
      displayName: thread?.title ?? `T3 Code on ${environment.label}`,
      t3EnvironmentId: environment.id,
      externalRefs: {
        ...(thread === null ? {} : { threadId: thread.id }),
        ...(project === undefined ? {} : { projectId: project }),
      },
      ...(thread === null && model.choice !== undefined ? { t3Model: model.choice } : {}),
    };
  };

  const retry = (what: () => unknown) => (
    <Button size="sm" variant="ghost" onClick={() => void what()}>
      Retry
    </Button>
  );

  let fields: ReactNode;
  if (environments.error !== null && offered) {
    fields = (
      <p role="alert" className="flex flex-wrap items-center gap-x-2 text-xs text-danger">
        T3 Code environments could not be listed ({reason(environments.error)})
        {retry(environments.refetch)}
      </p>
    );
  } else if (environments.data === undefined) {
    fields = <Loading shape="rows" count={2} />;
  } else if (environment === null) {
    fields = (
      <p className="flex flex-wrap items-center gap-x-2 text-xs text-on-surface-muted">
        No T3 Code environment connected
        <AppLink
          href={paths.settings("t3")}
          className="font-medium text-on-surface hover:underline"
        >
          Connect one
        </AppLink>
      </p>
    );
  } else {
    fields = (
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Environment">
          {(control) => (
            <Select
              {...control}
              value={environment.id}
              onChange={(event) => {
                setEnvironmentId(event.target.value);
                setThreadId(NEW_THREAD);
                setProjectId("");
              }}
            >
              {connected.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Thread">
          {(control) => (
            <Select
              {...control}
              value={thread === null ? NEW_THREAD : threadId}
              disabled={threads.data === undefined}
              onChange={(event) => setThreadId(event.target.value)}
            >
              <option value={NEW_THREAD}>
                {threads.data === undefined && threads.error === null
                  ? "Loading threads"
                  : "New thread"}
              </option>
              {(threads.data?.threads ?? []).map((item) => (
                <option key={item.id} value={item.id}>
                  {item.projectName === null ? item.title : `${item.projectName}: ${item.title}`}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {threads.error !== null ? (
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-on-surface-muted sm:col-span-2">
            This environment did not list its threads ({reason(threads.error)}). The work starts on
            a new thread.
            {retry(threads.refetch)}
          </p>
        ) : null}
        {thread === null && projects.length > 0 ? (
          <Field label="Project">
            {(control) => (
              <Select
                {...control}
                value={projectId === "" ? projects[0]![0] : projectId}
                onChange={(event) => setProjectId(event.target.value)}
              >
                {projects.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        {model.fields}
      </div>
    );
  }

  return {
    offered,
    fields,
    ready: environment !== null && threadsSettled && model.ready,
    agent,
  };
}
