/**
 * What starting work asks for, shared by the Start work page and the dialog
 * an issue opens: the agent that will write the branch and, for T3 Code, the
 * environment, the thread, the project and the model, then the title, the
 * branch to start from and the new branch's name. The page adds the ask; an
 * issue is its own ask (`agents.startWork`'s `issue`), so the dialog has none.
 * The model is always asked for (`T3Model.tsx`): the project's default to
 * begin with, and a choice the Start button waits for when the project has
 * none. Another agent starts work itself, with the MCP server's `start_work`,
 * so that choice shows how to install the server and nothing to submit.
 *
 * The app's own agent sessions are not offered here. A page one of them
 * already writes still names it (`Agent.tsx`), and the app still starts a
 * session from `/agents?git=&branch=`.
 */
import { useState, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { AgentLinkSet } from "@infrawrench/git-contract";
import { api } from "../../api/client";
import { invalidate, queries } from "../../api/queries";
import { AppLink, useGo } from "../../components/AppLink";
import { Field, Input, RadioCards, Select } from "../../components/forms";
import { Icon } from "../../components/icons";
import { RefPicker } from "../../components/RefPicker";
import { Loading } from "../../components/states";
import { useRepoRef, useRepository } from "../../layout/RepoLayout";
import { paths } from "../../lib/paths";
import { useSession } from "../../lib/session";
import { McpSetup } from "./Agent";
import { branchNameFor, titleFor } from "./branch";
import { isUnavailable, optional } from "./optional";
import { useT3ModelFields } from "./T3Model";

type Choice = "t3" | "mcp";

const NEW_THREAD = "";

/** What the work is: an ask written here, or an open issue. */
export type WorkSource =
  | { readonly kind: "ask"; readonly ask: string }
  | { readonly kind: "issue"; readonly number: number; readonly title: string };

export interface StartWork {
  /** True when the agent is one that starts work itself: there is nothing to submit. */
  readonly external: boolean;
  /** The agent choice, as a row of cards. */
  readonly agentPicker: ReactNode;
  /** How to install the MCP server, shown in place of everything else for another agent. */
  readonly mcpSetup: ReactNode;
  /** T3 Code's environment, thread, project and model. */
  readonly agentFields: ReactNode;
  readonly titleField: ReactNode;
  /** Start from and Branch. */
  readonly branchFields: ReactNode;
  /** Whether the agent's choices are made; the caller adds what it asks for itself. */
  readonly ready: boolean;
  readonly start: () => void;
  readonly pending: boolean;
  /** What starting refused, except a taken branch name, which the Branch field shows. */
  readonly error: unknown;
}

export function useStartWork(source: WorkSource): StartWork {
  const repo = useRepoRef();
  const repository = useRepository();
  const session = useSession();
  const go = useGo();
  const signedIn = session.data?.user != null;

  const [title, setTitle] = useState(source.kind === "issue" ? source.title : "");
  const [base, setBase] = useState(repository.defaultBranch);
  const [branch, setBranch] = useState("");
  const [named, setNamed] = useState(false);
  const [picked, setPicked] = useState<Choice | null>(null);
  const [environmentId, setEnvironmentId] = useState<string | null>(null);
  const [threadId, setThreadId] = useState(NEW_THREAD);
  const [projectId, setProjectId] = useState("");

  const environments = useQuery({ ...optional(queries.t3.list()), enabled: signedIn });
  // T3 Code first; a server without it leaves the one choice.
  const t3Offered = !isUnavailable(environments.error);
  const choice: Choice = t3Offered ? (picked ?? "t3") : "mcp";
  const connected = (environments.data?.environments ?? []).filter(
    (item) => item.status === "connected",
  );
  const environment = connected.find((item) => item.id === environmentId) ?? connected[0] ?? null;
  const threads = useQuery({
    ...optional(queries.t3.listThreads({ params: { environmentId: environment?.id ?? "" } })),
    enabled: choice === "t3" && environment !== null,
  });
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
    enabled:
      choice === "t3" && environment !== null && threads.data !== undefined && thread === null,
  });

  // Until the person titles the page, the title is the ask's first line or
  // the issue's, and until they name the branch, it follows the title.
  const titled = title.trim();
  const fallback = source.kind === "ask" ? source.ask : source.title;
  const name = named ? branch : branchNameFor(titled === "" ? fallback : titled);

  const agentOf = (): AgentLinkSet | undefined => {
    if (choice === "t3" && environment !== null) {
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
    }
    return undefined;
  };

  const mutation = useMutation({
    mutationFn: () => {
      const agent = agentOf();
      return api.agents.startWork({
        params: repo,
        payload: {
          ...(source.kind === "ask" ? { ask: source.ask.trim() } : { issue: source.number }),
          ...(titled === "" ? {} : { title: titled }),
          base,
          ...(name.trim() === "" ? {} : { branch: name.trim() }),
          ...(agent === undefined ? {} : { agent }),
        },
      });
    },
    onSuccess: (made) => {
      void invalidate("branches");
      void invalidate("repositories", "get");
      void invalidate("contents", "listBranches");
      void invalidate("review", "inbox");
      if (source.kind === "issue") void invalidate("issues");
      go(paths.branchPage(repo, made.page.key));
    },
  });

  const ready = choice === "t3" && environment !== null && model.ready;
  const refExists = mutation.error !== null && isRefExists(mutation.error);

  const agentPicker = (
    <RadioCards<Choice>
      legend="Agent"
      name="agent"
      value={choice}
      onChange={setPicked}
      options={[
        ...(t3Offered
          ? [{ value: "t3" as const, label: "T3 Code", icon: <Icon name="code" size={13} /> }]
          : []),
        { value: "mcp", label: "Another agent", icon: <Icon name="terminal" size={13} /> },
      ]}
    />
  );

  const mcpSetup = (
    <div className="space-y-3">
      <McpSetup />
      <p className="text-xs text-on-surface-muted">
        The agent starts work itself with its <code className="font-mono">start_work</code> tool
        {source.kind === "issue" ? (
          <>
            , given <code className="font-mono">issue: {source.number}</code>
          </>
        ) : null}
        .
      </p>
    </div>
  );

  const agentFields =
    environments.data === undefined ? (
      <Loading shape="rows" count={2} />
    ) : environment === null ? (
      <p className="flex flex-wrap items-center gap-x-2 text-xs text-on-surface-muted">
        No T3 Code environment connected
        <AppLink
          href={paths.settings("t3")}
          className="font-medium text-on-surface hover:underline"
        >
          Connect one
        </AppLink>
      </p>
    ) : (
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
        {threads.data !== undefined ? (
          <Field label="Thread">
            {(control) => (
              <Select
                {...control}
                value={threadId}
                onChange={(event) => setThreadId(event.target.value)}
              >
                <option value={NEW_THREAD}>New thread</option>
                {threads.data.threads.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.projectName === null ? item.title : `${item.projectName}: ${item.title}`}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        {threads.data !== undefined && thread === null && projects.length > 0 ? (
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

  const titleField = (
    <Field label="Title">
      {(control) => (
        <Input
          {...control}
          value={title}
          maxLength={256}
          autoComplete="off"
          placeholder={
            source.kind === "ask" ? (titleFor(source.ask) ?? "The ask's first line") : source.title
          }
          onChange={(event) => setTitle(event.target.value)}
        />
      )}
    </Field>
  );

  const branchFields = (
    <div className="grid gap-3 sm:grid-cols-[auto_minmax(0,1fr)]">
      <div className="space-y-1">
        <span className="block text-xs font-medium text-on-surface">Start from</span>
        <RefPicker
          repo={repo}
          value={base}
          branchesOnly
          label="base"
          onSelect={(picked) => setBase(picked)}
        />
      </div>
      <Field label="Branch" error={refExists ? mutation.error?.message : undefined}>
        {(control) => (
          <Input
            {...control}
            value={name}
            maxLength={255}
            spellCheck={false}
            autoComplete="off"
            className="font-mono"
            onChange={(event) => {
              setNamed(true);
              setBranch(event.target.value);
            }}
          />
        )}
      </Field>
    </div>
  );

  return {
    external: choice === "mcp",
    agentPicker,
    mcpSetup,
    agentFields,
    titleField,
    branchFields,
    ready,
    start: () => mutation.mutate(),
    pending: mutation.isPending,
    error: refExists ? null : mutation.error,
  };
}

const isRefExists = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: unknown }).code === "ref_exists";
