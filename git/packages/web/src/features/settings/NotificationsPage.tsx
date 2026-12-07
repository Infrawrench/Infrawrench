import { useMutation, useQuery } from "@tanstack/react-query";
import {
  NOTIFICATION_KINDS,
  type NotificationKind,
  type NotificationSettingsUpdate,
} from "@infrawrench/git-contract";
import { api } from "../../api/client";
import { queries, queryClient } from "../../api/queries";
import { Switch } from "../../components/controls";
import { Checkbox } from "../../components/forms";
import { Panel } from "../../components/Panel";
import { SettingsRow, SettingsSection } from "../../components/SideNav";
import { InlineError, QueryView } from "../../components/states";

/** What each kind is called on the page, in the order the contract lists them. */
export const NOTIFICATION_KIND_LABEL: Readonly<Record<NotificationKind, string>> = {
  mention: "Someone mentions you",
  assigned: "Someone assigns you an issue or a branch",
  review: "Someone reviews a branch you proposed",
  state: "An issue or a branch of yours is closed, reopened or merged",
  comment: "Someone comments on an issue or a branch you take part in",
};

/**
 * What the signed-in person is mailed about issues and branches: whether
 * anything is sent, and for which reasons. Each change is saved as it is
 * made. The address is the one on their Infrawrench account, shown and not
 * changed here.
 */
export function NotificationsPage() {
  const query = queries.account.getNotifications();
  const settings = useQuery(query);
  const change = useMutation({
    mutationFn: (payload: NotificationSettingsUpdate) => api.account.setNotifications({ payload }),
    onSuccess: (saved) => queryClient.setQueryData(query.queryKey, saved),
  });
  const pending = change.isPending ? change.variables : undefined;

  return (
    <QueryView query={settings}>
      {(current) => {
        // What was asked for shows while it is saved; a refusal puts the old answer back.
        const email = pending?.email ?? current.email;
        const kinds = { ...current.kinds, ...pending?.kinds };
        return (
          <>
            <SettingsSection title="Email">
              <Panel>
                <SettingsRow title="Email notifications" detail={`Sent to ${current.address}`}>
                  <Switch
                    label="Email notifications"
                    on={email}
                    busy={pending?.email !== undefined}
                    disabled={false}
                    onChange={(next) => change.mutate({ email: next })}
                  />
                </SettingsRow>
              </Panel>
            </SettingsSection>
            <SettingsSection title="Send an email when">
              <Panel className="divide-y divide-border">
                {NOTIFICATION_KINDS.map((kind) => (
                  <div key={kind} className="px-3 py-2.5">
                    <Checkbox
                      label={NOTIFICATION_KIND_LABEL[kind]}
                      checked={kinds[kind]}
                      disabled={!email || change.isPending}
                      onChange={(event) =>
                        change.mutate({ kinds: { [kind]: event.target.checked } })
                      }
                    />
                  </div>
                ))}
              </Panel>
              {change.error ? <InlineError error={change.error} /> : null}
            </SettingsSection>
          </>
        );
      }}
    </QueryView>
  );
}
