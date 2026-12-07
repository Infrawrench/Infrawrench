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
import type { AgentLinkSet, T3Environment, T3ModelChoice } from "@infrawrench/git-contract";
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

const retry = (what: () => unknown) => (
  <Button size="sm" variant="ghost" onClick={() => void what()}>
    Retry
  </Button>
);

/**
 * The person's connected environments and the one picked, with what to show
 * in place of the fields while there is none to pick: the list failing,
 * still loading, or empty.
 */
function useT3Environments(enabled: boolean): {
  readonly offered: boolean;
  readonly connected: ReadonlyArray<T3Environment>;
  readonly environment: T3Environment | null;
  readonly pick: (environmentId: string) => void;
  /** Null once there is an environment to show fields for. */
  readonly instead: ReactNode;
  /** The list has answered or failed: nothing more is coming. */
  readonly settled: boolean;
} {
  const session = useSession();
  const signedIn = session.data?.user != null;
  const [environmentId, setEnvironmentId] = useState<string | null>(null);
  const environments = useQuery({ ...optional(queries.t3.list()), enabled: signedIn && enabled });
  const offered = !isUnavailable(environments.error);
  const connected = (environments.data?.environments ?? []).filter(
    (item) => item.status === "connected",
  );
  const environment = connected.find((item) => item.id === environmentId) ?? connected[0] ?? null;

  let instead: ReactNode = null;
  if (environments.error !== null && offered) {
    instead = (
      <p role="alert" className="flex flex-wrap items-center gap-x-2 text-xs text-danger">
        T3 Code environments could not be listed ({reason(environments.error)})
        {retry(environments.refetch)}
      </p>
    );
  } else if (environments.data === undefined) {
    instead = <Loading shape="rows" count={2} />;
  } else if (environment === null) {
    instead = (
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
  }
  return {
    offered,
    connected,
    environment,
    pick: setEnvironmentId,
    instead,
    settled: environments.data !== undefined || environments.error !== null,
  };
}

function EnvironmentField({
  connected,
  value,
  onChange,
}: {
  connected: ReadonlyArray<T3Environment>;
  value: string;
  onChange: (environmentId: string) => void;
}) {
  return (
    <Field label="Environment">
      {(control) => (
        <Select {...control} value={value} onChange={(event) => onChange(event.target.value)}>
          {connected.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

export interface T3EnvironmentFields {
  /** False where the server does not serve T3 Code at all. */
  readonly offered: boolean;
  /** The Environment and Model fields, or why there are none. */
  readonly fields: ReactNode;
  /** False only while a list is still loading: with no environment there is nothing to wait for. */
  readonly ready: boolean;
  /** The environment new threads start on and the model they run. Undefined with no environment. */
  readonly choice: () =>
    { readonly environmentId: string; readonly model: T3ModelChoice | undefined } | undefined;
}

/**
 * The environment and model for threads that do not exist yet, where there
 * is no thread or project to pick: a chat that starts them itself. `repo` is
 * the repository whose project's default model is chosen to begin with, or
 * null before there is one.
 */
export function useT3EnvironmentFields({
  enabled,
  repo,
}: {
  enabled: boolean;
  repo: { owner: string; repo: string } | null;
}): T3EnvironmentFields {
  const { offered, connected, environment, pick, instead, settled } = useT3Environments(enabled);
  const model = useT3ModelFields({
    environmentId: environment?.id ?? null,
    repo,
    enabled: enabled && environment !== null,
  });
  return {
    offered,
    fields:
      environment === null ? (
        instead
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <EnvironmentField connected={connected} value={environment.id} onChange={pick} />
          {model.fields}
        </div>
      ),
    ready: environment === null ? settled : model.ready,
    choice: () =>
      environment === null ? undefined : { environmentId: environment.id, model: model.choice },
  };
}

export function useT3AgentFields({ enabled }: { enabled: boolean }): T3AgentFields {
  const repo = useRepoRef();
  // Asked for whether or not the fields show: `offered` decides if they are offered at all.
  const { offered, connected, environment, pick, instead } = useT3Environments(true);
  const [threadId, setThreadId] = useState(NEW_THREAD);
  const [projectId, setProjectId] = useState("");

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

  let fields: ReactNode;
  if (environment === null) {
    fields = instead;
  } else {
    fields = (
      <div className="grid gap-3 sm:grid-cols-2">
        <EnvironmentField
          connected={connected}
          value={environment.id}
          onChange={(environmentId) => {
            pick(environmentId);
            setThreadId(NEW_THREAD);
            setProjectId("");
          }}
        />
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
