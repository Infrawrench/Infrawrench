import { useEffect, useId, useMemo, useState } from "react";
import { T, Var, useGT, useLocale } from "gt-react";
import type {
  HostingEnvironment,
  HostingLocation,
  HostingLocationResolution,
  HostingRelease,
} from "@infrawrench/client-core";
import { ConfirmDeleteModal } from "../components/ConfirmDeleteModal.js";
import { Modal } from "../components/Modal.js";
import { Drawer } from "./Drawer.js";
import { LocationPicker, describeLocation } from "./LocationPicker.js";
import { useProjectScope } from "./context.js";
import { Glyph } from "./icons.js";
import { PluginGlyph } from "./nodes.js";
import {
  Chip,
  CopyButton,
  DANGER,
  ErrorLine,
  GHOST,
  INPUT,
  INPUT_FIXED,
  LABEL,
  PRIMARY,
  SECONDARY,
  SECTION_TITLE,
  SELECT,
  errorText,
  formatKm,
  useHostingLabels,
} from "./parts.js";

export type EnvironmentDrawerTab = "location" | "domains" | "traffic";
type Tab = EnvironmentDrawerTab;

function sameLocation(a: HostingLocation | null, b: HostingLocation | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Where the environment lives, and what each placement resolves to from there. */
function LocationTab({ environment }: { environment: HostingEnvironment }) {
  const gt = useGT();
  const locale = useLocale();
  const labels = useHostingLabels();
  const { client, projectId, catalog, placements, logos, limits, canWrite, reload } =
    useProjectScope();
  const skewId = useId();
  const [location, setLocation] = useState<HostingLocation | null>(environment.location);
  const [skew, setSkew] = useState(String(environment.skewWindowHours));
  const [resolution, setResolution] = useState<HostingLocationResolution | null>(null);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLocation(environment.location);
    setSkew(String(environment.skewWindowHours));
  }, [environment]);

  // Each choice is resolved by the server, a moment after it settles.
  useEffect(() => {
    if (!location) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      client.resolveLocation(projectId, environment.id, location).then(
        (r) => {
          if (cancelled) return;
          setResolution(r);
          setResolveError(null);
        },
        (e: unknown) => {
          if (!cancelled) setResolveError(errorText(e, gt("Could not resolve the location.")));
        },
      );
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, projectId, environment.id, location, gt]);

  const maxSkew = limits?.maxSkewWindowHours ?? 168;
  const skewHours = Number.parseInt(skew, 10);
  const skewValid = Number.isFinite(skewHours) && skewHours >= 0 && skewHours <= maxSkew;
  const dirty =
    !sameLocation(location, environment.location) ||
    (skewValid && skewHours !== environment.skewWindowHours);

  const save = async () => {
    if (!location) return;
    setSaving(true);
    setError(null);
    try {
      await client.updateEnvironment(projectId, environment.id, {
        location,
        ...(skewValid ? { skewWindowHours: skewHours } : {}),
      });
      await reload();
    } catch (e) {
      setError(errorText(e, gt("Could not save the environment.")));
    } finally {
      setSaving(false);
    }
  };

  const placementName = (key: string) => placements?.find((p) => p.key === key);
  const anchorReason =
    resolution?.anchorReason === "stateful"
      ? gt("next to a database")
      : resolution?.anchorReason === "default"
        ? gt("the area's default")
        : null;

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <LocationPicker
          catalog={catalog}
          value={location}
          disabled={!canWrite || saving}
          onChange={(next) => next && setLocation(next)}
        />
        <div className="rounded-lg border border-border bg-surface-inset p-3">
          <ErrorLine message={resolveError} />
          {resolution ? (
            <div className="space-y-2">
              <p className="text-sm text-on-surface-secondary">
                <T>
                  Resolves from <Var>{resolution.metro.name}</Var>
                </T>
                {anchorReason ? (
                  <span className="text-on-surface-faint"> ({anchorReason})</span>
                ) : null}
                {resolution.jurisdiction ? (
                  <>
                    {" · "}
                    {labels.jurisdiction[resolution.jurisdiction]}
                  </>
                ) : null}
              </p>
              <ul className="space-y-1">
                {resolution.placements.map((p) => {
                  const option = placementName(p.placementKey);
                  const km = formatKm(p.distanceKm, locale);
                  return (
                    <li key={p.placementKey} className="flex items-center gap-2 text-xs">
                      {option?.pluginId ? (
                        <PluginGlyph svg={logos[option.pluginId]} size={12} />
                      ) : (
                        <Glyph name="rocket" size={12} />
                      )}
                      <span className="min-w-0 flex-1 truncate text-on-surface-secondary">
                        {option?.label ?? p.placementKey}
                      </span>
                      {p.refused ? (
                        <Chip tone="danger" title={p.refused}>
                          <Glyph name="alert" size={11} />
                          {p.refused}
                        </Chip>
                      ) : (
                        <>
                          <span className="text-on-surface">
                            {p.regionLabel ?? p.region ?? gt("No region")}
                          </span>
                          {km ? <span className="text-on-surface-faint">{km}</span> : null}
                          {p.reason === "override" ? <Chip>{gt("Override")}</Chip> : null}
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : !resolveError ? (
            <p className="text-xs text-on-surface-faint">
              <T>Resolving...</T>
            </p>
          ) : null}
        </div>
      </section>
      <section className="space-y-2">
        <label htmlFor={skewId} className={LABEL}>
          {gt("Skew window (hours)")}
        </label>
        <input
          id={skewId}
          type="number"
          min={0}
          max={maxSkew}
          className={`${INPUT_FIXED} w-32`}
          disabled={!canWrite || saving}
          value={skew}
          onChange={(e) => setSkew(e.target.value)}
        />
        <p className="text-xs text-on-surface-faint">
          <T>
            How long a browser stays on the release it loaded after a deploy. Up to{" "}
            <Var>{maxSkew}</Var> hours on this plan.
          </T>
        </p>
      </section>
      <ErrorLine message={error} />
      {canWrite ? (
        <div className="flex justify-end gap-2">
          <button
            type="button"
            className={SECONDARY}
            disabled={!dirty || saving}
            onClick={() => {
              setLocation(environment.location);
              setSkew(String(environment.skewWindowHours));
            }}
          >
            <T>Discard</T>
          </button>
          <button
            type="button"
            className={PRIMARY}
            disabled={!dirty || saving || !skewValid}
            onClick={() => void save()}
          >
            {saving ? gt("Saving...") : gt("Save")}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function DomainsTab({ environment }: { environment: HostingEnvironment }) {
  const gt = useGT();
  const { client, projectId, detail, canWrite, reload } = useProjectScope();
  const hostId = useId();
  const [hostname, setHostname] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const domains = detail.domains.filter((d) => d.environmentId === environment.id);

  const run = async (key: string, action: () => Promise<unknown>, fallback: string) => {
    setBusy(key);
    setError(null);
    try {
      await action();
      await reload();
      return true;
    } catch (e) {
      setError(errorText(e, fallback));
      return false;
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      {canWrite ? (
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const host = hostname.trim().toLowerCase();
            if (!host) return;
            void run(
              "add",
              () => client.addDomain(projectId, environment.id, host),
              gt("Could not add the domain."),
            ).then((ok) => ok && setHostname(""));
          }}
        >
          <div className="flex-1">
            <label htmlFor={hostId} className={LABEL}>
              {gt("Custom domain")}
            </label>
            <input
              id={hostId}
              className={INPUT}
              value={hostname}
              onChange={(e) => setHostname(e.target.value)}
              // i18n-ignore: example hostname
              placeholder="shop.example.com"
            />
          </div>
          <button type="submit" className={PRIMARY} disabled={!hostname.trim() || busy !== null}>
            <Glyph name="plus" size={13} />
            <T>Add</T>
          </button>
        </form>
      ) : null}
      <ErrorLine message={error} />
      <ul className="space-y-2">
        {domains.map((d) => (
          <li key={d.id} className="rounded-lg border border-border bg-surface p-3">
            <div className="flex items-center gap-2">
              <Glyph name="link" size={14} className="text-on-surface-tertiary" />
              <span className="min-w-0 flex-1 truncate font-mono text-sm text-on-surface">
                {d.hostname}
              </span>
              <Chip
                tone={
                  d.status === "active" ? "success" : d.status === "failed" ? "danger" : "warning"
                }
              >
                {d.status === "active"
                  ? gt("Active")
                  : d.status === "failed"
                    ? gt("Failed")
                    : gt("Pending")}
              </Chip>
              {d.kind === "platform" ? <Chip>{gt("Platform")}</Chip> : null}
              {canWrite && d.kind === "custom" && d.status !== "active" ? (
                <button
                  type="button"
                  className={GHOST}
                  disabled={busy !== null}
                  onClick={() =>
                    void run(
                      d.id,
                      () => client.verifyDomain(projectId, environment.id, d.id),
                      gt("Could not verify the domain."),
                    )
                  }
                >
                  {busy === d.id ? gt("Checking...") : gt("Verify")}
                </button>
              ) : null}
              {canWrite && d.kind === "custom" ? (
                <button
                  type="button"
                  className={GHOST}
                  aria-label={gt("Remove {hostname}", { hostname: d.hostname })}
                  title={gt("Remove")}
                  disabled={busy !== null}
                  onClick={() =>
                    void run(
                      `rm:${d.id}`,
                      () => client.removeDomain(projectId, environment.id, d.id),
                      gt("Could not remove the domain."),
                    )
                  }
                >
                  <Glyph name="trash" size={13} />
                </button>
              ) : null}
            </div>
            {d.kind === "custom" && d.status !== "active" && d.verification.length > 0 ? (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="text-on-surface-faint">
                    <tr>
                      <th className="py-1 pr-3 font-medium">{gt("Type")}</th>
                      <th className="py-1 pr-3 font-medium">{gt("Name")}</th>
                      <th className="py-1 font-medium">{gt("Value")}</th>
                    </tr>
                  </thead>
                  <tbody className="font-mono text-on-surface-secondary">
                    {d.verification.map((r) => (
                      <tr key={`${r.type}:${r.name}:${r.value}`} className="align-top">
                        <td className="py-1 pr-3">{r.type}</td>
                        <td className="py-1 pr-3">
                          <span className="inline-flex items-center gap-1 break-all">
                            {r.name}
                            <CopyButton value={r.name} label={gt("Copy name")} />
                          </span>
                        </td>
                        <td className="py-1">
                          <span className="inline-flex items-center gap-1 break-all">
                            {r.value}
                            <CopyButton value={r.value} label={gt("Copy value")} />
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Canary weight, ending the skew window, and deleting a preview. */
function TrafficTab({
  environment,
  onDeleted,
}: {
  environment: HostingEnvironment;
  onDeleted: () => void;
}) {
  const gt = useGT();
  const { client, projectId, canDeploy, canWrite, reload } = useProjectScope();
  const releaseId = useId();
  const weightId = useId();
  const [releases, setReleases] = useState<HostingRelease[] | null>(null);
  const [candidate, setCandidate] = useState("");
  const [weight, setWeight] = useState(10);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    client.listReleases(projectId, environment.id, 20).then(
      (list) => !cancelled && setReleases(list),
      (e: unknown) => !cancelled && setError(errorText(e, gt("Could not load releases."))),
    );
    return () => {
      cancelled = true;
    };
  }, [client, projectId, environment.id, gt]);

  /** Releases that can take a share of traffic beside the current one. */
  const candidates = useMemo(
    () =>
      (releases ?? []).filter(
        (r) =>
          r.id !== environment.currentReleaseId &&
          (r.status === "live" || r.status === "retained" || r.status === "deploying"),
      ),
    [releases, environment.currentReleaseId],
  );
  useEffect(() => {
    if (!candidate && candidates[0]) setCandidate(candidates[0].id);
  }, [candidate, candidates]);

  const run = async (action: () => Promise<unknown>, done: string, fallback: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      await reload();
      setNotice(done);
    } catch (e) {
      setError(errorText(e, fallback));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <h3 className={SECTION_TITLE}>{gt("Canary")}</h3>
        {releases !== null && candidates.length === 0 ? (
          <p className="text-sm text-on-surface-faint">
            <T>No other release can take traffic right now.</T>
          </p>
        ) : (
          <>
            <div>
              <label htmlFor={releaseId} className={LABEL}>
                {gt("Release")}
              </label>
              <select
                id={releaseId}
                className={SELECT}
                disabled={!canDeploy || busy || releases === null}
                value={candidate}
                onChange={(e) => setCandidate(e.target.value)}
              >
                {releases === null ? <option value="">{gt("Loading...")}</option> : null}
                {candidates.map((r) => (
                  <option key={r.id} value={r.id}>
                    #{r.number}
                    {r.commitMessage ? ` ${r.commitMessage}` : ""}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={weightId} className={LABEL}>
                {gt("Share of traffic: {weight}%", { weight })}
              </label>
              <input
                id={weightId}
                type="range"
                min={0}
                max={100}
                step={1}
                className="w-full accent-[var(--color-accent)]"
                disabled={!canDeploy || busy || !candidate}
                value={weight}
                onChange={(e) => setWeight(Number(e.target.value))}
              />
            </div>
            {canDeploy ? (
              <div className="flex justify-end">
                <button
                  type="button"
                  className={PRIMARY}
                  disabled={busy || !candidate}
                  onClick={() =>
                    void run(
                      () =>
                        client.canary(projectId, environment.id, {
                          releaseId: candidate,
                          weight,
                        }),
                      gt("Traffic split updated."),
                      gt("Could not change the traffic split."),
                    )
                  }
                >
                  <T>Apply split</T>
                </button>
              </div>
            ) : null}
          </>
        )}
      </section>

      {canDeploy ? (
        <section className="space-y-2">
          <h3 className={SECTION_TITLE}>{gt("Skew window")}</h3>
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-on-surface-secondary">
              <T>Move every browser pinned to an older release onto the current one.</T>
            </p>
            <button
              type="button"
              className={`${SECONDARY} shrink-0 whitespace-nowrap`}
              disabled={busy}
              onClick={() => setConfirmRevoke(true)}
            >
              <T>End skew window now</T>
            </button>
          </div>
        </section>
      ) : null}

      <ErrorLine message={error} />
      {notice ? (
        <p role="status" className="text-xs text-success">
          {notice}
        </p>
      ) : null}

      {canWrite && environment.kind === "preview" ? (
        <section className="space-y-2 rounded-lg border border-border p-3">
          <h3 className={SECTION_TITLE}>{gt("Danger zone")}</h3>
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-on-surface-secondary">
              <T>Delete this preview environment, its releases and its domains.</T>
            </p>
            <button type="button" className={DANGER} onClick={() => setDeleting(true)}>
              <T>Delete environment</T>
            </button>
          </div>
        </section>
      ) : null}

      {confirmRevoke ? (
        <Modal onClose={() => setConfirmRevoke(false)} ariaLabel={gt("End skew window now")}>
          <div className="w-[min(28rem,92vw)] space-y-4 rounded-xl border border-border bg-surface-raised p-5 shadow-xl">
            <h2 className="text-base font-semibold text-on-surface">
              <T>End skew window now?</T>
            </h2>
            <p className="text-sm text-on-surface-secondary">
              <T>
                Open tabs on an older release get the current one on their next request. Use this
                when an older release must stop serving, such as after a security fix.
              </T>
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" className={SECONDARY} onClick={() => setConfirmRevoke(false)}>
                <T>Cancel</T>
              </button>
              <button
                type="button"
                className={PRIMARY}
                disabled={busy}
                onClick={() => {
                  setConfirmRevoke(false);
                  void run(
                    () => client.revokePins(projectId, environment.id),
                    gt("Every browser is on the current release."),
                    gt("Could not end the skew window."),
                  );
                }}
              >
                <T>End it now</T>
              </button>
            </div>
          </div>
        </Modal>
      ) : null}
      {deleting ? (
        <ConfirmDeleteModal
          kind={gt("environment")}
          name={environment.name}
          onClose={() => setDeleting(false)}
          onConfirm={async () => {
            await client.deleteEnvironment(projectId, environment.id);
            setDeleting(false);
            onDeleted();
            await reload();
          }}
        />
      ) : null}
    </div>
  );
}

/** The Internet node: the environment's location, its domains and its traffic. */
export function EnvironmentDrawer({
  environment,
  onClose,
  onDeleted,
  initialTab = "location",
}: {
  environment: HostingEnvironment;
  onClose: () => void;
  onDeleted: () => void;
  initialTab?: Tab | undefined;
}) {
  const gt = useGT();
  const { catalog } = useProjectScope();
  const [tab, setTab] = useState<Tab>(initialTab);
  useEffect(() => setTab(initialTab), [initialTab]);
  return (
    <Drawer<Tab>
      title={environment.name}
      icon={<Glyph name="globe" size={16} />}
      subtitle={
        <span>
          {environment.kind === "production" ? gt("Production") : gt("Preview")}
          {" · "}
          {describeLocation(environment.location, catalog)}
        </span>
      }
      tabs={[
        { id: "location", label: gt("Location") },
        { id: "domains", label: gt("Domains") },
        { id: "traffic", label: gt("Traffic") },
      ]}
      tab={tab}
      onTab={setTab}
      onClose={onClose}
    >
      {tab === "location" ? <LocationTab environment={environment} /> : null}
      {tab === "domains" ? <DomainsTab environment={environment} /> : null}
      {tab === "traffic" ? <TrafficTab environment={environment} onDeleted={onDeleted} /> : null}
    </Drawer>
  );
}
