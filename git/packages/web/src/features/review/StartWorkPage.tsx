/**
 * Starting work from an ask: what `useStartWork` asks for (`start-work.tsx`)
 * and the ask itself. The forge makes the branch and its page, starts the
 * T3 Code thread and goes to the page. An issue starts work from a dialog of
 * its own (`issues/StartWorkDialog.tsx`), with the same fields and no ask.
 */
import { useState, type FormEvent } from "react";
import { Button, ButtonLink, buttonClass } from "../../components/Button";
import { MarkdownEditor } from "../../components/MarkdownEditor";
import { Page, PageHeader } from "../../components/Panel";
import { EmptyState, InlineError, Loading } from "../../components/states";
import { useRepoRef, useRepository } from "../../layout/RepoLayout";
import { paths } from "../../lib/paths";
import { signInHref, useSession } from "../../lib/session";
import { useStartWork } from "./start-work";

export function StartWorkPage() {
  const repo = useRepoRef();
  const repository = useRepository();
  const session = useSession();
  const signedIn = session.data?.user != null;

  const [ask, setAsk] = useState("");
  const [uploading, setUploading] = useState(false);
  const work = useStartWork({ kind: "ask", ask });

  if (session.data === undefined) return <Loading shape="page" />;
  if (!signedIn) {
    return (
      <Page>
        <EmptyState
          action={
            <a href={signInHref()} className={buttonClass("primary")}>
              Sign in
            </a>
          }
        >
          Sign in to start work
        </EmptyState>
      </Page>
    );
  }
  if (!repository.viewer.canPush || repository.archived) {
    return (
      <Page>
        <EmptyState action={<ButtonLink href={paths.branches(repo)}>Branches</ButtonLink>}>
          {repository.archived
            ? "This repository is archived"
            : "Only people who can push here can start work"}
        </EmptyState>
      </Page>
    );
  }

  // An ask with a file still uploading would start with its placeholder in it.
  const ready = work.ready && ask.trim() !== "" && !uploading;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) work.start();
  };

  return (
    <Page width="narrow">
      <PageHeader title="Start work" />
      <form onSubmit={submit} className="space-y-4">
        {work.agentPicker}
        {work.external ? (
          work.mcpSetup
        ) : (
          <>
            {work.agentFields}
            {work.titleField}
            <MarkdownEditor
              label="Ask"
              placeholder="What should change"
              value={ask}
              onChange={setAsk}
              rows={7}
              autoFocus
              onSubmit={() => ready && work.start()}
              attachTo={repo}
              references={repo}
              onUploadingChange={setUploading}
            />
            {work.branchFields}
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" variant="primary" busy={work.pending} disabled={!ready}>
                Start work
              </Button>
              <ButtonLink href={paths.branches(repo)}>Cancel</ButtonLink>
              <InlineError error={work.error} />
            </div>
          </>
        )}
      </form>
    </Page>
  );
}
