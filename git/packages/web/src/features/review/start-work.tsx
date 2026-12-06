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
 * An agent machine is offered where the repository's organisation turned
 * them on and the person can push (`viewer.canUseAgentMachines`). It has
 * nothing to choose: the app makes the machine once the page exists.
 *
 * The app's own agent sessions are not offered here. A page one of them
 * already writes still names it (`Agent.tsx`), and the app still starts a
 * session from `/agents?git=&branch=`.
 */
import { useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import type { AgentLinkSet } from "@infrawrench/git-contract";
import { api } from "../../api/client";
import { invalidate } from "../../api/queries";
import { useGo } from "../../components/AppLink";
import { Field, Input, RadioCards } from "../../components/forms";
import { Icon } from "../../components/icons";
import { RefPicker } from "../../components/RefPicker";
import { useRepoRef, useRepository } from "../../layout/RepoLayout";
import { paths } from "../../lib/paths";
import { McpSetup } from "./Agent";
import { branchNameFor, titleFor } from "./branch";
import { useT3AgentFields } from "./T3Agent";

type Choice = "t3" | "machine" | "mcp";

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
  /** T3 Code's environment, thread, project and model. Nothing for an agent machine. */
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
  const go = useGo();

  const [title, setTitle] = useState(source.kind === "issue" ? source.title : "");
  const [base, setBase] = useState(repository.defaultBranch);
  const [branch, setBranch] = useState("");
  const [named, setNamed] = useState(false);
  const [picked, setPicked] = useState<Choice | null>(null);

  // T3 Code first; a server without it leaves an agent machine, where there are any.
  const machines = repository.viewer.canUseAgentMachines;
  const t3 = useT3AgentFields({ enabled: picked === null || picked === "t3" });
  const fallback: Choice = t3.offered ? "t3" : machines ? "machine" : "mcp";
  const choice: Choice =
    picked === null || (picked === "t3" && !t3.offered) || (picked === "machine" && !machines)
      ? fallback
      : picked;

  // Until the person titles the page, the title is the ask's first line or
  // the issue's, and until they name the branch, it follows the title.
  const titled = title.trim();
  const untitled = source.kind === "ask" ? source.ask : source.title;
  const name = named ? branch : branchNameFor(titled === "" ? untitled : titled);

  const agentOf = (): AgentLinkSet | undefined => (choice === "t3" ? t3.agent() : undefined);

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
          ...(choice === "machine" ? { machine: true } : {}),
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

  const ready = choice === "machine" || (choice === "t3" && t3.ready);
  const refExists = mutation.error !== null && isRefExists(mutation.error);

  const agentPicker = (
    <RadioCards<Choice>
      legend="Agent"
      name="agent"
      value={choice}
      onChange={setPicked}
      options={[
        ...(t3.offered
          ? [{ value: "t3" as const, label: "T3 Code", icon: <Icon name="code" size={13} /> }]
          : []),
        ...(machines
          ? [
              {
                value: "machine" as const,
                label: "Agent machine",
                icon: <Icon name="cloud" size={13} />,
              },
            ]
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

  const agentFields = choice === "t3" ? t3.fields : null;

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
