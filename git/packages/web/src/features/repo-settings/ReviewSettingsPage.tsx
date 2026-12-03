import { useMutation, useQuery } from "@tanstack/react-query";
import {
  CRYPTO_CHECK_SEVERITIES,
  type CryptoCheckSeverity,
  CryptoReviewOptions,
  DEFAULT_CRYPTO_CHECK_SEVERITY,
  DEFAULT_CRYPTO_REVIEW_OPTIONS,
  REVIEW_POINT_INFO,
  type ReviewSettingsUpdate,
  type ReviewerKind,
  STATIC_CHECK_INFO,
  type StaticCheckKind,
} from "@infrawrench/git-contract";
import { Schema } from "effect";
import { api } from "../../api/client";
import { queries, queryClient } from "../../api/queries";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { Checkbox, Select } from "../../components/forms";
import { Panel } from "../../components/Panel";
import { SettingsRow, SettingsSection } from "../../components/SideNav";
import { InlineError, QueryView } from "../../components/states";
import { useRepoRef, useRepository } from "../../layout/RepoLayout";

/** What the page says of a reviewer: the contract's for the forge's own, and its name alone for any other. */
const reviewerInfo = (kind: string): { readonly label: string; readonly description?: string } =>
  Object.hasOwn(REVIEW_POINT_INFO, kind)
    ? REVIEW_POINT_INFO[kind as ReviewerKind]
    : { label: kind };

/** What the page says of a static check: the contract's, and its name alone for one this build does not know. */
const staticCheckInfo = (
  kind: string,
): { readonly label: string; readonly description?: string } =>
  Object.hasOwn(STATIC_CHECK_INFO, kind)
    ? STATIC_CHECK_INFO[kind as StaticCheckKind]
    : { label: kind };

/** The `crypto` reviewer's `assessInventory`, as the server sent it or its default. */
const assessesInventory = (options: Readonly<Record<string, unknown>>): boolean => {
  const stored: unknown = options["crypto"] ?? {};
  const decoded = Schema.decodeUnknownOption(CryptoReviewOptions)(stored);
  return (
    (decoded._tag === "Some" ? decoded.value.assessInventory : undefined) ??
    DEFAULT_CRYPTO_REVIEW_OPTIONS.assessInventory
  );
};

const CRYPTO_SEVERITY_LABEL: Readonly<Record<CryptoCheckSeverity, string>> = {
  note: "Note",
  "should-fix": "Should fix",
  "must-fix": "Must fix",
};

function Switch({
  on,
  busy,
  disabled,
  label,
  onChange,
}: {
  on: boolean;
  busy: boolean;
  disabled: boolean;
  /** What is switched, for the button's accessible name. */
  label: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Badge tone={on ? "success" : "neutral"}>
        <span role="status">{on ? "On" : "Off"}</span>
      </Badge>
      {disabled ? null : (
        <Button
          size="sm"
          busy={busy}
          aria-label={`${on ? "Switch off" : "Switch on"}: ${label}`}
          onClick={() => onChange(!on)}
        >
          {on ? "Switch off" : "Switch on"}
        </Button>
      )}
    </span>
  );
}

/**
 * How a repository's branches are reviewed: whether each gets a page at its
 * first push, whether review agents read each version and which, whether a
 * must-fix finding holds a merge, and whether a page's merge conflicts and
 * failing checks are sent to its agent; and which static checks run on
 * every version, with their options. The static checks are rendered from the
 * contract's `STATIC_CHECK_INFO`, so a new one needs nothing here but its
 * own options, if it has any.
 */
export function ReviewSettingsPage() {
  const repo = useRepoRef();
  const repository = useRepository();
  const query = queries.reviewSettings.get({ params: repo });
  const settings = useQuery(query);
  const change = useMutation({
    mutationFn: (payload: ReviewSettingsUpdate) =>
      api.reviewSettings.update({ params: repo, payload }),
    onSuccess: (saved) => queryClient.setQueryData(query.queryKey, saved),
  });
  const saving = (key: keyof ReviewSettingsUpdate): boolean =>
    change.isPending && change.variables !== undefined && key in change.variables;
  const locked = repository.archived;

  return (
    <QueryView query={settings}>
      {(current) => (
        <>
          <SettingsSection title="Review">
            <Panel className="divide-y divide-border">
              <SettingsRow
                title="Must-fix findings block merging"
                detail="Until fixed, dismissed, or overridden by an administrator"
              >
                <Switch
                  label="Must-fix findings block merging"
                  on={current.mustFixBlocksMerge}
                  busy={saving("mustFixBlocksMerge")}
                  disabled={locked}
                  onChange={(next) => change.mutate({ mustFixBlocksMerge: next })}
                />
              </SettingsRow>
              <SettingsRow
                title="Send merge conflicts to the agent"
                detail="When a push leaves a branch page conflicting with its base"
              >
                <Switch
                  label="Send merge conflicts to the agent"
                  on={current.conflictsToAgent}
                  busy={saving("conflictsToAgent")}
                  disabled={locked}
                  onChange={(next) => change.mutate({ conflictsToAgent: next })}
                />
              </SettingsRow>
              <SettingsRow
                title="Send failing checks to the agent"
                detail="When a branch page's checks fail, to fix or say why not"
              >
                <Switch
                  label="Send failing checks to the agent"
                  on={current.ciFailuresToAgent}
                  busy={saving("ciFailuresToAgent")}
                  disabled={locked}
                  onChange={(next) => change.mutate({ ciFailuresToAgent: next })}
                />
              </SettingsRow>
              {change.error ? (
                <div className="px-3 py-2">
                  <InlineError error={change.error} />
                </div>
              ) : null}
            </Panel>
          </SettingsSection>
          <SettingsSection title="Static checks">
            <Panel className="divide-y divide-border">
              {[...new Set([...current.availableStaticChecks, ...current.staticChecks])].map(
                (kind) => (
                  <SettingsRow
                    key={kind}
                    title={staticCheckInfo(kind).label}
                    detail={staticCheckInfo(kind).description}
                  >
                    <Switch
                      label={staticCheckInfo(kind).label}
                      on={current.staticChecks.includes(kind)}
                      busy={saving("staticChecks")}
                      disabled={locked}
                      onChange={(next) =>
                        change.mutate({
                          staticChecks: next
                            ? [...current.staticChecks, kind]
                            : current.staticChecks.filter((item) => item !== kind),
                        })
                      }
                    />
                  </SettingsRow>
                ),
              )}
              {current.availableStaticChecks.includes("crypto") ? (
                <SettingsRow
                  title="Severity of new RSA and elliptic-curve cryptography"
                  detail="What a finding is raised at when a version introduces it"
                >
                  <Select
                    aria-label="Severity of new RSA and elliptic-curve cryptography"
                    className="w-36"
                    disabled={
                      locked || change.isPending || !current.staticChecks.includes("crypto")
                    }
                    value={
                      current.staticCheckOptions.crypto?.newClassicalSeverity ??
                      DEFAULT_CRYPTO_CHECK_SEVERITY
                    }
                    onChange={(event) =>
                      change.mutate({
                        staticCheckOptions: {
                          crypto: {
                            newClassicalSeverity: event.target.value as CryptoCheckSeverity,
                          },
                        },
                      })
                    }
                  >
                    {CRYPTO_CHECK_SEVERITIES.map((severity) => (
                      <option key={severity} value={severity}>
                        {CRYPTO_SEVERITY_LABEL[severity]}
                      </option>
                    ))}
                  </Select>
                </SettingsRow>
              ) : null}
            </Panel>
          </SettingsSection>
          <SettingsSection title="Review agents">
            <Panel className="divide-y divide-border">
              <SettingsRow title="Review each version">
                <Switch
                  label="Review agents"
                  on={current.reviewAgentsEnabled}
                  busy={saving("reviewAgentsEnabled")}
                  disabled={locked}
                  onChange={(next) => change.mutate({ reviewAgentsEnabled: next })}
                />
              </SettingsRow>
              {current.availableReviewerKinds.includes("crypto") ? (
                <SettingsRow
                  title="Assess the cryptography inventory"
                  detail="After each scan of the default branch, for what is new in it"
                >
                  <Switch
                    label="Assess the cryptography inventory"
                    on={assessesInventory(current.reviewPointOptions)}
                    busy={saving("reviewPointOptions")}
                    disabled={locked || !current.reviewAgentsEnabled}
                    onChange={(next) =>
                      change.mutate({ reviewPointOptions: { crypto: { assessInventory: next } } })
                    }
                  />
                </SettingsRow>
              ) : null}
              <fieldset
                disabled={locked || !current.reviewAgentsEnabled || change.isPending}
                className="px-3 py-2.5 disabled:opacity-60"
              >
                <legend className="sr-only">Reviewers</legend>
                <p aria-hidden="true" className="mb-2 text-xs font-medium text-on-surface">
                  Reviewers
                </p>
                <ul className="grid gap-2 sm:grid-cols-3">
                  {[...new Set([...current.availableReviewerKinds, ...current.reviewerKinds])].map(
                    (kind) => (
                      <li key={kind} title={reviewerInfo(kind).description}>
                        <Checkbox
                          label={reviewerInfo(kind).label}
                          checked={current.reviewerKinds.includes(kind)}
                          onChange={(event) =>
                            change.mutate({
                              reviewerKinds: event.target.checked
                                ? [...current.reviewerKinds, kind]
                                : current.reviewerKinds.filter((item) => item !== kind),
                            })
                          }
                        />
                      </li>
                    ),
                  )}
                </ul>
              </fieldset>
            </Panel>
          </SettingsSection>
        </>
      )}
    </QueryView>
  );
}
