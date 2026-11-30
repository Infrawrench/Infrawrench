/**
 * Sending an open issue to a branch page: Start work's fields
 * (`review/start-work.tsx`) with the issue as the ask. The title starts as
 * the issue's and can be changed; the page's body is the issue's description
 * and the line that closes it, written by the forge (`agents.startWork`'s
 * `issue`).
 */
import type { FormEvent } from "react";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/controls";
import { Icon } from "../../components/icons";
import { InlineError } from "../../components/states";
import { useStartWork } from "../review/start-work";

export function StartWorkDialog({
  issue,
  onClose,
}: {
  issue: { number: number; title: string };
  onClose: () => void;
}) {
  const work = useStartWork({ kind: "issue", number: issue.number, title: issue.title });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (work.ready) work.start();
  };
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={`Start work on #${issue.number}`}
      footer={
        work.external ? (
          <Button onClick={onClose}>Close</Button>
        ) : (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button
              variant="primary"
              busy={work.pending}
              disabled={!work.ready}
              onClick={() => work.start()}
            >
              <Icon name="gitBranch" size={13} />
              Start work
            </Button>
          </>
        )
      }
    >
      <form onSubmit={submit} className="space-y-4">
        {work.agentPicker}
        {work.external ? (
          work.mcpSetup
        ) : (
          <>
            {work.agentFields}
            {work.titleField}
            {work.branchFields}
            <InlineError error={work.error} />
          </>
        )}
        {/* Enter in a field submits. */}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
