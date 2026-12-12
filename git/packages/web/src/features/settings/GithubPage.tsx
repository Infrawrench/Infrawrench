import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { invalidate, queries } from "../../api/queries";
import { useGo } from "../../components/AppLink";
import { Button } from "../../components/Button";
import { Icon } from "../../components/icons";
import { Panel } from "../../components/Panel";
import { RelativeTime } from "../../components/people";
import { SettingsSection } from "../../components/SideNav";
import { EmptyState, InlineError, QueryView } from "../../components/states";
import { paths } from "../../lib/paths";
import { BulkGithubSync } from "./BulkGithubSync";
import { GITHUB_OUTCOME_TEXT, type GithubOutcome } from "./github";

/** Settings > GitHub: the person's GitHub account, connected through the forge's GitHub App. */
export function GithubPage({
  outcome,
  namespace,
  source,
}: {
  outcome?: GithubOutcome | undefined;
  namespace?: string | undefined;
  source?: string | undefined;
}) {
  const go = useGo();
  const connection = useQuery({ ...queries.githubAccount.get(), staleTime: 0 });
  const returnTo = namespace ? paths.githubSync(namespace, source) : paths.settings("github");
  const connect = useMutation({
    mutationFn: async () => {
      const { authorizeUrl } = await api.githubAccount.connect({
        payload: { returnTo },
      });
      go(authorizeUrl);
    },
  });
  const disconnect = useMutation({
    mutationFn: () => api.githubAccount.disconnect(),
    onSuccess: () => void invalidate("githubAccount"),
  });
  return (
    <SettingsSection title="GitHub">
      {outcome !== undefined ? (
        <p
          role={outcome === "connected" ? "status" : "alert"}
          className={`text-xs ${outcome === "connected" ? "text-on-surface-muted" : "text-danger"}`}
        >
          {GITHUB_OUTCOME_TEXT[outcome]}
        </p>
      ) : null}
      <QueryView query={connection}>
        {({ configured, account, installUrl }) => (
          <Panel>
            {!configured ? (
              <EmptyState>GitHub sync is not set up on this site</EmptyState>
            ) : account === null ? (
              <EmptyState
                action={
                  <Button
                    variant="primary"
                    busy={connect.isPending}
                    onClick={() => connect.mutate()}
                  >
                    Connect GitHub
                  </Button>
                }
              >
                No GitHub account connected
                <InlineError error={connect.error} />
              </EmptyState>
            ) : (
              <div className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                <Icon name="user" size={16} className="text-on-surface-muted" />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="font-mono text-xs font-medium text-on-surface">{account.login}</p>
                  <p className="text-xs text-on-surface-muted">
                    Connected <RelativeTime iso={account.connectedAt} />
                  </p>
                  <InlineError error={connect.error ?? disconnect.error} />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {installUrl !== null ? (
                    <a
                      href={installUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-on-surface-secondary hover:underline"
                    >
                      Install the GitHub App
                      <Icon name="externalLink" size={11} />
                    </a>
                  ) : null}
                  <Button size="sm" busy={connect.isPending} onClick={() => connect.mutate()}>
                    Reconnect
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    busy={disconnect.isPending}
                    onClick={() => disconnect.mutate()}
                  >
                    Disconnect
                  </Button>
                </div>
              </div>
            )}
          </Panel>
        )}
      </QueryView>
      {namespace ? (
        <Panel>
          <div className="space-y-3 p-4">
            <h3 className="text-sm font-semibold text-on-surface">
              Enable two-way sync for <span className="font-mono">{namespace}</span>
            </h3>
            <BulkGithubSync namespace={namespace} initialSource={source} />
          </div>
        </Panel>
      ) : null}
    </SettingsSection>
  );
}
