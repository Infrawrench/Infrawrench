/**
 * What has to be done by hand before the branch is merged, at the top of
 * its page under the ask: a checklist the agent that wrote the branch fills
 * and a person ticks off. People with write access add, reword and remove
 * steps too.
 */
import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import type { DeployStep } from "@infrawrench/git-contract";
import { api } from "../../api/client";
import { invalidate } from "../../api/queries";
import { Button } from "../../components/Button";
import { Textarea } from "../../components/forms";
import { Icon } from "../../components/icons";
import { Markdown } from "../../components/Markdown";
import { RelativeTime, UserLink } from "../../components/people";
import { InlineError } from "../../components/states";
import { useRepoRef } from "../../layout/RepoLayout";

/** Everything a change to a step shows up in: the list, and the counts in the branch's state. */
function refreshDeploySteps(): void {
  void invalidate("deploySteps");
  void invalidate("versions", "branchState");
}

function Who({ step }: { step: DeployStep }) {
  if (step.author !== null) return <UserLink user={step.author} />;
  if (step.agent !== null) {
    return (
      <span className="inline-flex items-center gap-1">
        <Icon name="bot" size={11} />
        {step.agent.name}
      </span>
    );
  }
  return null;
}

function StepRow({
  step,
  branchKey,
  canEdit,
}: {
  step: DeployStep;
  branchKey: string;
  canEdit: boolean;
}) {
  const repo = useRepoRef();
  const params = { ...repo, branch: branchKey, stepId: step.id };
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(step.body);
  const update = useMutation({
    mutationFn: (payload: { body?: string; done?: boolean }) =>
      api.deploySteps.update({ params, payload }),
    onSuccess: () => {
      setEditing(false);
      refreshDeploySteps();
    },
  });
  const remove = useMutation({
    mutationFn: () => api.deploySteps.remove({ params }),
    onSuccess: refreshDeploySteps,
  });
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (draft.trim() !== "") update.mutate({ body: draft.trim() });
  };

  return (
    <li className="flex gap-3 py-3 first:pt-0 last:pb-0">
      <input
        type="checkbox"
        aria-label={step.done ? "Mark as not done" : "Mark as done"}
        checked={step.done}
        disabled={!canEdit || update.isPending}
        onChange={(event) => update.mutate({ done: event.target.checked })}
        className="mt-1 size-4 shrink-0 accent-[var(--color-accent)]"
      />
      <div className="min-w-0 flex-1 space-y-1">
        {editing ? (
          <form onSubmit={save} className="space-y-1.5">
            <Textarea
              aria-label="Step"
              rows={3}
              value={draft}
              autoFocus
              onChange={(event) => setDraft(event.target.value)}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="submit"
                size="sm"
                variant="primary"
                busy={update.isPending}
                disabled={draft.trim() === ""}
              >
                Save
              </Button>
              <Button size="sm" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <div
            className={`text-sm break-words ${step.done ? "text-on-surface-muted line-through" : "text-on-surface"}`}
          >
            <Markdown source={step.body} references={repo} />
          </div>
        )}
        <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-on-surface-muted">
          <Who step={step} />
          <RelativeTime iso={step.createdAt} />
          {step.done && step.doneBy !== null ? (
            <span className="inline-flex items-center gap-1">
              · done by <UserLink user={step.doneBy} />
            </span>
          ) : null}
          {canEdit && !editing ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setDraft(step.body);
                  setEditing(true);
                }}
                className="ml-1 inline-flex items-center gap-1 rounded px-1 hover:text-on-surface"
              >
                <Icon name="pencil" size={11} />
                Edit
              </button>
              <button
                type="button"
                disabled={remove.isPending}
                onClick={() => remove.mutate()}
                className="inline-flex items-center gap-1 rounded px-1 hover:text-danger disabled:opacity-60"
              >
                <Icon name="trash" size={11} />
                Remove
              </button>
            </>
          ) : null}
        </p>
        <InlineError error={update.error ?? remove.error} />
      </div>
    </li>
  );
}

/**
 * The checklist. Nothing at all while there are no steps and the viewer
 * cannot add one; a button to add the first one when they can.
 */
export function DeploySteps({
  branchKey,
  steps,
  canEdit,
}: {
  branchKey: string;
  steps: ReadonlyArray<DeployStep>;
  /** The viewer has write access and the page is open. */
  canEdit: boolean;
}) {
  const repo = useRepoRef();
  const [adding, setAdding] = useState(false);
  const [body, setBody] = useState("");
  const add = useMutation({
    mutationFn: () =>
      api.deploySteps.add({
        params: { ...repo, branch: branchKey },
        payload: { steps: [{ body: body.trim() }] },
      }),
    onSuccess: () => {
      setBody("");
      setAdding(false);
      refreshDeploySteps();
    },
  });
  if (steps.length === 0 && !canEdit) return null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (body.trim() !== "") add.mutate();
  };
  const done = steps.filter((step) => step.done).length;
  const form = adding ? (
    <form onSubmit={submit} className="space-y-1.5">
      <Textarea
        aria-label="New step"
        placeholder="What has to be done by hand before merging"
        rows={2}
        value={body}
        autoFocus
        onChange={(event) => setBody(event.target.value)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          size="sm"
          variant="primary"
          busy={add.isPending}
          disabled={body.trim() === ""}
        >
          Add step
        </Button>
        <Button size="sm" onClick={() => setAdding(false)}>
          Cancel
        </Button>
        <InlineError error={add.error} />
      </div>
    </form>
  ) : canEdit ? (
    <button
      type="button"
      onClick={() => setAdding(true)}
      className="inline-flex items-center gap-1 text-xs font-medium text-on-surface-secondary hover:text-on-surface"
    >
      <Icon name="plus" size={12} />
      Add a step
    </button>
  ) : null;

  if (steps.length === 0) return <div className="max-w-3xl">{form}</div>;
  const allDone = done === steps.length;
  return (
    <section
      aria-labelledby="branch-deploy-steps"
      className={`max-w-3xl rounded-md border px-4 py-3 ${allDone ? "border-border" : "border-warning/50 bg-warning/5"}`}
    >
      <h2
        id="branch-deploy-steps"
        className="mb-3 flex items-center gap-2 text-sm font-semibold text-on-surface"
      >
        <Icon
          name={allDone ? "checkCircle" : "listChecks"}
          size={15}
          className={allDone ? "text-success" : "text-warning"}
        />
        Before merging
        <span className="text-xs font-normal text-on-surface-muted">
          {done} of {steps.length} done
        </span>
      </h2>
      <ul className="divide-y divide-border">
        {steps.map((step) => (
          <StepRow key={step.id} step={step} branchKey={branchKey} canEdit={canEdit} />
        ))}
      </ul>
      {form === null ? null : <div className="mt-3 border-t border-border pt-3">{form}</div>}
    </section>
  );
}
