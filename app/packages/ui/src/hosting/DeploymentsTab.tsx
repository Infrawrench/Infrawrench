import { useCallback, useEffect, useState } from "react";
import { T, Var, useGT, useLocale } from "gt-react";
import type { HostingRelease, HostingService } from "@infrawrench/client-core";
import { useLiveRefresh } from "../live/index.js";
import { useProjectScope } from "./context.js";
import { shortSha } from "./graph.js";
import { Glyph } from "./icons.js";
import {
  Chip,
  ErrorLine,
  GHOST,
  StatusDot,
  errorText,
  formatDateTime,
  toneOfRelease,
  toneOfTarget,
  useHostingLabels,
  useRelativeTime,
} from "./parts.js";

/** An environment's releases, newest first: rollback, promote and the plan from each. */
export function DeploymentsTab({ service }: { service?: HostingService | undefined }) {
  const gt = useGT();
  const locale = useLocale();
  const labels = useHostingLabels();
  const relative = useRelativeTime();
  const { client, projectId, environment, canDeploy, reload, openPlan } = useProjectScope();
  const [releases, setReleases] = useState<HostingRelease[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const environmentId = environment?.id ?? null;

  const load = useCallback(async () => {
    if (!environmentId) return;
    try {
      setReleases(await client.listReleases(projectId, environmentId, 30));
      setError(null);
    } catch (e) {
      setError(errorText(e, gt("Could not load releases.")));
    }
  }, [client, projectId, environmentId, gt]);

  useEffect(() => {
    setReleases(null);
    void load();
  }, [load]);
  useLiveRefresh("hosting", {}, load, { fallbackMs: 5_000, enabled: environmentId !== null });

  const act = async (
    release: HostingRelease,
    action: "rollback" | "promote" | "cancel",
  ): Promise<void> => {
    setBusy(release.id);
    setError(null);
    try {
      if (action === "rollback") await client.rollback(projectId, release.id);
      else if (action === "promote") await client.promote(projectId, release.id);
      else await client.cancelRelease(projectId, release.id);
      await Promise.all([load(), reload()]);
    } catch (e) {
      setError(errorText(e, gt("That did not work.")));
    } finally {
      setBusy(null);
    }
  };

  const shown =
    releases?.filter(
      (r) =>
        !service || r.targets.length === 0 || r.targets.some((t) => t.serviceId === service.id),
    ) ?? null;

  return (
    <div className="space-y-3">
      <ErrorLine message={error} />
      {shown === null && !error ? (
        <p className="text-sm text-on-surface-faint">
          <T>Loading...</T>
        </p>
      ) : null}
      {shown && shown.length === 0 ? (
        <p className="text-sm text-on-surface-faint">
          <T>No releases yet</T>
        </p>
      ) : null}
      <ol className="space-y-2">
        {shown?.map((release) => {
          const target = service ? release.targets.find((t) => t.serviceId === service.id) : null;
          const sha = shortSha(release.commitSha);
          return (
            <li key={release.id} className="rounded-lg border border-border bg-surface p-3">
              <div className="flex items-start gap-2">
                <StatusDot
                  tone={toneOfRelease(release.status)}
                  pulse={release.status === "building" || release.status === "deploying"}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-semibold text-on-surface">#{release.number}</span>
                    <Chip tone={toneOfRelease(release.status)}>
                      {labels.releaseStatus[release.status]}
                    </Chip>
                    {target ? (
                      <Chip tone={toneOfTarget(target.status)}>
                        {labels.targetStatus[target.status]}
                      </Chip>
                    ) : null}
                    {release.trigger === "rollback" ? <Chip>{gt("Rollback")}</Chip> : null}
                    {release.trigger === "promote" ? <Chip>{gt("Promoted")}</Chip> : null}
                  </div>
                  <p className="mt-1 truncate text-xs text-on-surface-secondary">
                    {sha ? (
                      <span className="mr-1.5 font-mono text-on-surface-tertiary">{sha}</span>
                    ) : null}
                    {release.commitMessage ?? release.branch ?? ""}
                  </p>
                  <p
                    className="mt-0.5 text-[11px] text-on-surface-faint"
                    title={formatDateTime(release.createdAt, locale)}
                  >
                    {release.createdBy ? (
                      <T>
                        <Var>{release.createdBy}</Var>, <Var>{relative(release.createdAt)}</Var>
                      </T>
                    ) : (
                      relative(release.createdAt)
                    )}
                    {release.status === "retained" && release.retainedUntil ? (
                      <>
                        {" · "}
                        <T>
                          addressable until{" "}
                          <Var>{formatDateTime(release.retainedUntil, locale)}</Var>
                        </T>
                      </>
                    ) : null}
                  </p>
                </div>
                <div className="flex flex-shrink-0 items-center gap-1">
                  {release.plan ? (
                    <button type="button" className={GHOST} onClick={() => openPlan(release.id)}>
                      {gt("Plan")}
                    </button>
                  ) : null}
                  {canDeploy && release.status === "retained" ? (
                    <button
                      type="button"
                      className={GHOST}
                      disabled={busy !== null}
                      onClick={() => void act(release, "rollback")}
                    >
                      <Glyph name="rollback" size={12} />
                      {gt("Roll back")}
                    </button>
                  ) : null}
                  {canDeploy &&
                  environment?.kind === "preview" &&
                  (release.status === "live" || release.status === "retained") ? (
                    <button
                      type="button"
                      className={GHOST}
                      disabled={busy !== null}
                      onClick={() => void act(release, "promote")}
                    >
                      <Glyph name="promote" size={12} />
                      {gt("Promote")}
                    </button>
                  ) : null}
                  {canDeploy &&
                  (release.status === "building" ||
                    release.status === "planned" ||
                    release.status === "deploying") ? (
                    <button
                      type="button"
                      className={GHOST}
                      disabled={busy !== null}
                      onClick={() => void act(release, "cancel")}
                    >
                      {gt("Cancel")}
                    </button>
                  ) : null}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
