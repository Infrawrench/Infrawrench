import { useCallback, useEffect, useState, type ReactNode } from "react";
import { T, Var, useGT, useLocale } from "gt-react";
import type {
  HostingDeployPlan,
  HostingPlanChange,
  HostingPlanIssue,
  HostingRelease,
} from "@infrawrench/client-core";
import { Modal } from "../components/Modal.js";
import { useLiveRefresh } from "../live/index.js";
import { useProjectScope } from "./context.js";
import { shortSha } from "./graph.js";
import { Glyph } from "./icons.js";
import {
  Chip,
  ErrorLine,
  PRIMARY,
  SECONDARY,
  SECTION_TITLE,
  StatusDot,
  errorText,
  formatKm,
  toneOfChange,
  toneOfRelease,
  useHostingLabels,
} from "./parts.js";

function ChangeBadge({ change }: { change: HostingPlanChange }) {
  const labels = useHostingLabels();
  const sign = change === "add" ? "+" : change === "remove" ? "-" : change === "change" ? "~" : "=";
  return (
    <Chip tone={toneOfChange(change)} className="w-20 justify-center">
      <span className="font-mono">{sign}</span>
      {labels.change[change]}
    </Chip>
  );
}

function Section({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  if (count === 0) return null;
  return (
    <section className="space-y-1.5">
      <h3 className={SECTION_TITLE}>
        {title} <span className="text-on-surface-faint">({count})</span>
      </h3>
      <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
        {children}
      </ul>
    </section>
  );
}

function Line({
  change,
  name,
  detail,
}: {
  change: HostingPlanChange;
  name: ReactNode;
  detail?: ReactNode;
}) {
  return (
    <li className="flex items-start gap-3 px-3 py-2 text-sm">
      <ChangeBadge change={change} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-on-surface">{name}</div>
        {detail ? <div className="mt-0.5 text-xs text-on-surface-tertiary">{detail}</div> : null}
      </div>
    </li>
  );
}

const ISSUE_TONE: Record<HostingPlanIssue["severity"], "info" | "warning" | "danger"> = {
  info: "info",
  warning: "warning",
  refusal: "danger",
};

/** Whether a plan can be applied: nothing in it is refused. */
export function planRefused(plan: HostingDeployPlan | null): boolean {
  return plan?.issues.some((i) => i.severity === "refusal") ?? false;
}

/** Everything a release would change, read before it is applied. */
export function PlanBody({ plan }: { plan: HostingDeployPlan }) {
  const gt = useGT();
  const locale = useLocale();
  const { placements } = useProjectScope();
  const placementLabel = (key: string) => placements?.find((p) => p.key === key)?.label ?? key;
  const issues = plan.issues.slice().sort((a, b) => order(a.severity) - order(b.severity));
  const migrations = plan.migrations;
  const changed = <X extends { change: HostingPlanChange }>(list: readonly X[]) =>
    list.filter((x) => x.change !== "same");
  const services = plan.services;
  const routes = changed(plan.routes);
  const variables = changed(plan.variables);
  const domains = changed(plan.domains);
  const resources = changed(plan.resources);

  return (
    <div className="space-y-5">
      {issues.length > 0 ? (
        <ul className="space-y-1.5">
          {issues.map((issue, i) => (
            <li
              key={`${issue.subject}:${i}`}
              className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-sm ${
                issue.severity === "refusal"
                  ? "border-danger/40 bg-danger/5"
                  : issue.severity === "warning"
                    ? "border-warning/40 bg-warning/5"
                    : "border-border bg-surface"
              }`}
            >
              <StatusDot tone={ISSUE_TONE[issue.severity]} />
              <div className="min-w-0">
                <span className="font-medium text-on-surface">{issue.subject}</span>
                <span className="text-on-surface-secondary">: {issue.message}</span>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {plan.location ? (
        <section className="space-y-1.5">
          <h3 className={SECTION_TITLE}>{gt("Location")}</h3>
          <div className="rounded-lg border border-border bg-surface p-3 text-sm">
            <p className="text-on-surface-secondary">
              <T>
                Resolved from <Var>{plan.location.metro.name}</Var>
              </T>
              {plan.location.jurisdiction ? ` · ${plan.location.jurisdiction}` : ""}
            </p>
            <ul className="mt-2 space-y-1">
              {plan.location.placements.map((p) => (
                <li key={p.placementKey} className="flex items-center gap-2 text-xs">
                  <span className="min-w-0 flex-1 truncate text-on-surface-tertiary">
                    {placementLabel(p.placementKey)}
                  </span>
                  {p.refused ? (
                    <Chip tone="danger">{p.refused}</Chip>
                  ) : (
                    <>
                      <span className="text-on-surface">{p.regionLabel ?? p.region ?? "-"}</span>
                      <span className="text-on-surface-faint">
                        {formatKm(p.distanceKm, locale) ?? ""}
                      </span>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}

      <Section title={gt("Services")} count={services.length}>
        {services.map((s) => (
          <Line
            key={s.serviceId}
            change={s.change}
            name={s.name}
            detail={
              <>
                {s.runtime}
                {s.placements.length > 0 ? ` · ${s.placements.map(placementLabel).join(", ")}` : ""}
                {s.detail ? ` · ${s.detail}` : ""}
              </>
            }
          />
        ))}
      </Section>
      <Section title={gt("Resources")} count={resources.length}>
        {resources.map((r) => (
          <Line key={`${r.pluginId}:${r.name}`} change={r.change} name={r.name} detail={r.detail} />
        ))}
      </Section>
      <Section title={gt("Migrations")} count={migrations.length}>
        {migrations.map((m) => (
          <li key={m.name} className="flex items-center gap-3 px-3 py-2 text-sm">
            <Chip tone={m.held ? "warning" : "neutral"} className="w-20 justify-center">
              {m.phase === "expand" ? gt("Expand") : gt("Contract")}
            </Chip>
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-on-surface">
              {m.name}
            </span>
            {m.held ? (
              <Chip tone="warning" title={gt("Runs once no retained release needs the old shape")}>
                {gt("Held")}
              </Chip>
            ) : null}
          </li>
        ))}
      </Section>
      <Section title={gt("Routes")} count={routes.length}>
        {routes.map((r) => (
          <Line
            key={r.routeKey}
            change={r.change}
            name={<span className="font-mono text-xs">{r.routeKey}</span>}
            detail={r.detail}
          />
        ))}
      </Section>
      <Section title={gt("Variables")} count={variables.length}>
        {variables.map((v) => (
          <Line
            key={v.name}
            change={v.change}
            name={<span className="font-mono text-xs">{v.name}</span>}
          />
        ))}
      </Section>
      <Section title={gt("Domains")} count={domains.length}>
        {domains.map((d) => (
          <Line key={d.hostname} change={d.change} name={d.hostname} />
        ))}
      </Section>
    </div>
  );
}

function order(severity: HostingPlanIssue["severity"]): number {
  return severity === "refusal" ? 0 : severity === "warning" ? 1 : 2;
}

/** A release's plan in a dialog, with Apply and Cancel while it waits. */
export function PlanDialog({ releaseId, onClose }: { releaseId: string; onClose: () => void }) {
  const gt = useGT();
  const labels = useHostingLabels();
  const { client, projectId, canDeploy, reload } = useProjectScope();
  const [release, setRelease] = useState<HostingRelease | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setRelease(await client.getRelease(projectId, releaseId));
      setError(null);
    } catch (e) {
      setError(errorText(e, gt("Could not load the plan.")));
    }
  }, [client, projectId, releaseId, gt]);
  useEffect(() => {
    void load();
  }, [load]);
  const waiting = release === null || release.status === "building";
  useLiveRefresh("hosting", {}, load, { fallbackMs: 3_000, enabled: waiting });

  const act = async (action: "apply" | "cancel") => {
    setBusy(true);
    setError(null);
    try {
      const next =
        action === "apply"
          ? await client.applyRelease(projectId, releaseId)
          : await client.cancelRelease(projectId, releaseId);
      setRelease(next);
      await reload();
      onClose();
    } catch (e) {
      setError(errorText(e, gt("That did not work.")));
    } finally {
      setBusy(false);
    }
  };

  const refused = planRefused(release?.plan ?? null);
  const sha = shortSha(release?.commitSha);

  return (
    <Modal onClose={onClose} ariaLabel={gt("Deploy plan")}>
      <div className="flex max-h-[85vh] w-[min(46rem,94vw)] flex-col rounded-xl border border-border bg-surface-raised shadow-xl">
        <header className="flex items-start gap-3 border-b border-border p-4">
          <span className="flex size-8 items-center justify-center rounded-lg border border-border bg-surface-inset text-on-surface-secondary">
            <Glyph name="layers" size={16} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold text-on-surface">
              {release ? (
                <T>
                  Plan for release #<Var>{release.number}</Var>
                </T>
              ) : (
                gt("Deploy plan")
              )}
            </h2>
            {release ? (
              <p className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-on-surface-tertiary">
                <StatusDot
                  tone={toneOfRelease(release.status)}
                  pulse={release.status === "building"}
                />
                {labels.releaseStatus[release.status]}
                {sha ? <span className="font-mono">{sha}</span> : null}
                {release.commitMessage ? (
                  <span className="truncate">{release.commitMessage}</span>
                ) : null}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            className="rounded-md p-1.5 text-on-surface-faint hover:bg-surface-overlay hover:text-on-surface"
            aria-label={gt("Close")}
            onClick={onClose}
          >
            <Glyph name="close" size={16} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <ErrorLine message={error} />
          {release === null && !error ? (
            <p className="text-sm text-on-surface-faint">
              <T>Loading...</T>
            </p>
          ) : null}
          {release && !release.plan ? (
            <p className="text-sm text-on-surface-faint">
              {release.status === "building" ? (
                <T>Building. The plan appears when the build finishes.</T>
              ) : (
                <T>This release has no plan.</T>
              )}
            </p>
          ) : null}
          {release?.plan ? <PlanBody plan={release.plan} /> : null}
        </div>
        {release?.status === "planned" && canDeploy ? (
          <footer className="flex items-center justify-between gap-3 border-t border-border p-4">
            <p className="text-xs text-on-surface-tertiary">
              {refused ? <T>Fix the refusals above before applying.</T> : null}
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                className={SECONDARY}
                disabled={busy}
                onClick={() => void act("cancel")}
              >
                <T>Cancel release</T>
              </button>
              <button
                type="button"
                className={PRIMARY}
                disabled={busy || refused}
                onClick={() => void act("apply")}
              >
                <Glyph name="rocket" size={13} />
                <T>Apply</T>
              </button>
            </div>
          </footer>
        ) : null}
      </div>
    </Modal>
  );
}
