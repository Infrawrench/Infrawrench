import { useCallback, useEffect, useMemo, useState } from "react";
import { T, Var, useGT, useLocale } from "gt-react";
import {
  hostingPlacementKey,
  type HostingPlacement,
  type HostingRoute,
  type HostingRouteCost,
} from "@infrawrench/client-core";
import type { HostingRouteCostsReport, HostingRouteInput } from "./client.js";
import { useProjectScope } from "./context.js";
import { Glyph } from "./icons.js";
import {
  ErrorLine,
  GHOST,
  INPUT,
  PRIMARY,
  SECONDARY,
  SELECT,
  SELECT_FIXED,
  Toggle,
  errorText,
  formatMoney,
} from "./parts.js";

interface TargetDraft {
  serviceId: string;
  placementKey: string;
  weight: number;
}

interface RouteDraft {
  key: string;
  /** The saved route's id, for its cost row. */
  id: string | null;
  host: string;
  path: string;
  methods: string;
  targets: TargetDraft[];
  fallbackKey: string;
  websockets: boolean;
  streaming: boolean;
}

let draftCounter = 0;

function draftOf(route: HostingRoute): RouteDraft {
  return {
    key: route.id,
    id: route.id,
    host: route.host ?? "",
    path: route.path,
    methods: route.methods?.join(", ") ?? "",
    targets: route.targets.map((t) => ({
      serviceId: t.serviceId,
      placementKey: hostingPlacementKey(t.placement),
      weight: t.weight,
    })),
    fallbackKey: route.fallback ? hostingPlacementKey(route.fallback) : "",
    websockets: route.requirements?.websockets ?? false,
    streaming: route.requirements?.streaming ?? false,
  };
}

/**
 * The environment's route table as an editable list: host, path and methods
 * to weighted targets, each on a placement, with a fallback and what the route
 * needs. Saving replaces the whole table; it takes effect on the next deploy.
 */
export function RoutesView() {
  const gt = useGT();
  const locale = useLocale();
  const { client, projectId, detail, environment, placements, canWrite, reload } =
    useProjectScope();
  const environmentId = environment?.id ?? null;
  const saved = useMemo(
    () =>
      detail.routes
        .filter((r) => r.environmentId === environmentId)
        .slice()
        .sort((a, b) => a.order - b.order),
    [detail.routes, environmentId],
  );
  const [drafts, setDrafts] = useState<RouteDraft[]>(() => saved.map(draftOf));
  const [costs, setCosts] = useState<HostingRouteCostsReport | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setDrafts(saved.map(draftOf));
  }, [saved]);

  useEffect(() => {
    if (!environmentId) return;
    let cancelled = false;
    client.routeCosts(projectId, environmentId).then(
      (r) => !cancelled && setCosts(r),
      () => !cancelled && setCosts(null),
    );
    return () => {
      cancelled = true;
    };
  }, [client, projectId, environmentId, saved]);

  /** Every placement a route can name: the options, plus any a saved route already uses. */
  const known = useMemo(() => {
    const map = new Map<string, { placement: HostingPlacement; label: string }>();
    map.set("infrawrench", { placement: { kind: "infrawrench" }, label: gt("Infrawrench") });
    for (const o of placements ?? []) map.set(o.key, { placement: o.placement, label: o.label });
    for (const r of saved) {
      for (const t of r.targets) {
        const key = hostingPlacementKey(t.placement);
        if (!map.has(key)) map.set(key, { placement: t.placement, label: key });
      }
    }
    for (const s of detail.services) {
      const key = hostingPlacementKey(s.placement);
      if (!map.has(key)) map.set(key, { placement: s.placement, label: key });
    }
    return map;
  }, [placements, saved, detail.services, gt]);

  const toInput = useCallback(
    (d: RouteDraft): HostingRouteInput => {
      const methods = d.methods
        .split(/[\s,]+/)
        .map((m) => m.trim().toUpperCase())
        .filter(Boolean);
      return {
        host: d.host.trim() || null,
        path: d.path.trim() || "/*",
        methods: methods.length > 0 ? methods : null,
        targets: d.targets.map((t) => ({
          serviceId: t.serviceId,
          placement: known.get(t.placementKey)?.placement ?? { kind: "infrawrench" },
          weight: t.weight,
        })),
        fallback: d.fallbackKey ? (known.get(d.fallbackKey)?.placement ?? null) : null,
        requirements:
          d.websockets || d.streaming
            ? {
                websockets: d.websockets,
                streaming: d.streaming,
                maxRequestBodyBytes: null,
                maxDurationSeconds: null,
              }
            : null,
      };
    },
    [known],
  );

  const save = async (next: RouteDraft[], done: string) => {
    if (!environmentId) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await client.replaceRoutes(projectId, environmentId, next.map(toInput));
      await reload();
      setNotice(done);
    } catch (e) {
      setError(errorText(e, gt("Could not save the routes.")));
    } finally {
      setSaving(false);
    }
  };

  const update = (key: string, change: (d: RouteDraft) => RouteDraft) =>
    setDrafts((list) => list.map((d) => (d.key === key ? change(d) : d)));
  const firstService = detail.services[0];
  const addRoute = () => {
    if (!firstService) return;
    draftCounter += 1;
    setDrafts((list) => [
      ...list,
      {
        key: `new-${draftCounter}`,
        id: null,
        host: "",
        path: "/*",
        methods: "",
        targets: [
          {
            serviceId: firstService.id,
            placementKey: hostingPlacementKey(firstService.placement),
            weight: 100,
          },
        ],
        fallbackKey: "",
        websockets: false,
        streaming: false,
      },
    ]);
  };

  const dirty = JSON.stringify(drafts) !== JSON.stringify(saved.map(draftOf));
  const disabled = !canWrite || saving;
  const costOf = (d: RouteDraft, placementKey: string): HostingRouteCost | null =>
    costs?.routes.find((c) => c.routeId === d.id && c.placementKey === placementKey) ?? null;

  /** Point a target at the cheapest alternative and save at once. */
  const moveToCheapest = (d: RouteDraft, index: number, cost: HostingRouteCost) => {
    const cheapest = cheapestAlternative(cost);
    if (!cheapest) return;
    const next = drafts.map((r) =>
      r.key === d.key
        ? {
            ...r,
            targets: r.targets.map((t, i) =>
              i === index ? { ...t, placementKey: cheapest.placementKey } : t,
            ),
          }
        : r,
    );
    setDrafts(next);
    void save(next, gt("Moved. Takes effect on the next deploy."));
  };

  const options = [...known.entries()];

  return (
    <div className="mx-auto w-full max-w-6xl space-y-4 p-6">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-on-surface">{gt("Routes")}</h2>
        {canWrite ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              className={SECONDARY}
              disabled={!dirty || saving}
              onClick={() => setDrafts(saved.map(draftOf))}
            >
              <T>Discard</T>
            </button>
            <button
              type="button"
              className={PRIMARY}
              disabled={!dirty || saving}
              onClick={() => void save(drafts, gt("Saved. Takes effect on the next deploy."))}
            >
              {saving ? gt("Saving...") : gt("Save routes")}
            </button>
          </div>
        ) : null}
      </div>
      <ErrorLine message={error} />
      {notice ? (
        <p role="status" className="text-xs text-success">
          {notice}
        </p>
      ) : null}
      {drafts.length === 0 ? (
        <p className="text-sm text-on-surface-faint">
          <T>No routes. Every request goes to the first service.</T>
        </p>
      ) : null}
      <ol className="space-y-3">
        {drafts.map((d, routeIndex) => {
          const total = d.targets.reduce((sum, t) => sum + Math.max(0, t.weight), 0);
          return (
            <li key={d.key} className="rounded-xl border border-border bg-surface-raised p-4">
              <div className="grid grid-cols-1 gap-2 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,0.8fr)_auto]">
                <input
                  className={`${INPUT} font-mono`}
                  aria-label={gt("Host")}
                  disabled={disabled}
                  value={d.host}
                  placeholder={gt("Any host")}
                  onChange={(e) => update(d.key, (r) => ({ ...r, host: e.target.value }))}
                />
                <input
                  className={`${INPUT} font-mono`}
                  aria-label={gt("Path")}
                  disabled={disabled}
                  value={d.path}
                  placeholder="/api/*"
                  onChange={(e) => update(d.key, (r) => ({ ...r, path: e.target.value }))}
                />
                <input
                  className={`${INPUT} font-mono`}
                  aria-label={gt("Methods")}
                  disabled={disabled}
                  value={d.methods}
                  placeholder={gt("Any method")}
                  onChange={(e) => update(d.key, (r) => ({ ...r, methods: e.target.value }))}
                />
                <div className="flex items-center justify-end gap-1">
                  <button
                    type="button"
                    className={GHOST}
                    aria-label={gt("Move up")}
                    title={gt("Move up")}
                    disabled={disabled || routeIndex === 0}
                    onClick={() =>
                      setDrafts((list) => {
                        const next = list.slice();
                        const [item] = next.splice(routeIndex, 1);
                        if (item) next.splice(routeIndex - 1, 0, item);
                        return next;
                      })
                    }
                  >
                    <Glyph name="chevronDown" size={13} className="rotate-180" />
                  </button>
                  <button
                    type="button"
                    className={GHOST}
                    aria-label={gt("Remove route")}
                    title={gt("Remove route")}
                    disabled={disabled}
                    onClick={() => setDrafts((list) => list.filter((r) => r.key !== d.key))}
                  >
                    <Glyph name="trash" size={13} />
                  </button>
                </div>
              </div>

              <table className="mt-3 w-full table-fixed text-left text-sm">
                <thead className="text-xs text-on-surface-faint">
                  <tr>
                    <th className="w-[22%] pb-1 pr-2 font-medium">{gt("Service")}</th>
                    <th className="w-[30%] pb-1 pr-2 font-medium">{gt("Placement")}</th>
                    <th className="w-32 pb-1 pr-2 font-medium">{gt("Weight")}</th>
                    <th className="pb-1 pr-2 font-medium">{gt("Cost")}</th>
                    <th className="w-8" />
                  </tr>
                </thead>
                <tbody>
                  {d.targets.map((t, i) => {
                    const cost = costOf(d, t.placementKey);
                    const cheapest = cost ? cheapestAlternative(cost) : null;
                    const share = total > 0 ? Math.round((Math.max(0, t.weight) / total) * 100) : 0;
                    const money = cost
                      ? formatMoney(cost.monthlyCost, costs?.currency ?? "USD", locale)
                      : null;
                    const cheaperMoney = cheapest
                      ? formatMoney(cheapest.monthlyCost, costs?.currency ?? "USD", locale)
                      : null;
                    return (
                      <tr key={i} className="align-top">
                        <td className="py-1 pr-2">
                          <select
                            className={SELECT}
                            aria-label={gt("Service")}
                            disabled={disabled}
                            value={t.serviceId}
                            onChange={(e) =>
                              update(d.key, (r) => ({
                                ...r,
                                targets: r.targets.map((x, j) =>
                                  j === i ? { ...x, serviceId: e.target.value } : x,
                                ),
                              }))
                            }
                          >
                            {detail.services.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="py-1 pr-2">
                          <select
                            className={SELECT}
                            aria-label={gt("Placement")}
                            disabled={disabled}
                            value={t.placementKey}
                            onChange={(e) =>
                              update(d.key, (r) => ({
                                ...r,
                                targets: r.targets.map((x, j) =>
                                  j === i ? { ...x, placementKey: e.target.value } : x,
                                ),
                              }))
                            }
                          >
                            {options.map(([key, o]) => (
                              <option key={key} value={key}>
                                {o.label}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="py-1 pr-2">
                          <div className="flex items-center gap-1">
                            <input
                              type="number"
                              min={0}
                              max={100}
                              className={INPUT}
                              aria-label={gt("Weight")}
                              disabled={disabled}
                              value={t.weight}
                              onChange={(e) => {
                                const n = Number.parseInt(e.target.value, 10);
                                update(d.key, (r) => ({
                                  ...r,
                                  targets: r.targets.map((x, j) =>
                                    j === i
                                      ? {
                                          ...x,
                                          weight: Number.isFinite(n)
                                            ? Math.min(100, Math.max(0, n))
                                            : 0,
                                        }
                                      : x,
                                  ),
                                }));
                              }}
                            />
                            {d.targets.length > 1 ? (
                              <span className="text-xs text-on-surface-faint">{share}%</span>
                            ) : null}
                          </div>
                        </td>
                        <td className="py-1 pr-2 text-xs">
                          {cost ? (
                            <div className="space-y-0.5">
                              <div className="text-on-surface-secondary">
                                {money ? (
                                  <T>
                                    <Var>{money}</Var>/mo
                                  </T>
                                ) : (
                                  gt("Not priced")
                                )}
                                {cost.p95Ms !== null ? (
                                  <span className="text-on-surface-faint">
                                    {" · "}
                                    {gt("p95 {ms} ms", { ms: Math.round(cost.p95Ms) })}
                                  </span>
                                ) : null}
                              </div>
                              {cheapest && canWrite ? (
                                <button
                                  type="button"
                                  className="text-accent hover:underline disabled:opacity-50"
                                  disabled={saving || dirty}
                                  title={
                                    dirty ? gt("Save or discard your changes first") : undefined
                                  }
                                  onClick={() => moveToCheapest(d, i, cost)}
                                >
                                  {cheaperMoney ? (
                                    <T>
                                      Move to{" "}
                                      <Var>
                                        {known.get(cheapest.placementKey)?.label ??
                                          cheapest.placementKey}
                                      </Var>{" "}
                                      (<Var>{cheaperMoney}</Var>/mo)
                                    </T>
                                  ) : (
                                    <T>
                                      Move to{" "}
                                      <Var>
                                        {known.get(cheapest.placementKey)?.label ??
                                          cheapest.placementKey}
                                      </Var>
                                    </T>
                                  )}
                                </button>
                              ) : null}
                            </div>
                          ) : (
                            <span className="text-on-surface-faint">-</span>
                          )}
                        </td>
                        <td className="py-1">
                          <button
                            type="button"
                            className={GHOST}
                            aria-label={gt("Remove target")}
                            title={gt("Remove target")}
                            disabled={disabled || d.targets.length === 1}
                            onClick={() =>
                              update(d.key, (r) => ({
                                ...r,
                                targets: r.targets.filter((_, j) => j !== i),
                              }))
                            }
                          >
                            <Glyph name="minus" size={13} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
                {canWrite && firstService ? (
                  <button
                    type="button"
                    className={GHOST}
                    disabled={disabled}
                    onClick={() =>
                      update(d.key, (r) => ({
                        ...r,
                        targets: [
                          ...r.targets,
                          {
                            serviceId: r.targets[0]?.serviceId ?? firstService.id,
                            placementKey: "infrawrench",
                            weight: 10,
                          },
                        ],
                      }))
                    }
                  >
                    <Glyph name="plus" size={12} />
                    <T>Add target</T>
                  </button>
                ) : null}
                <label className="flex items-center gap-2 text-xs text-on-surface-tertiary">
                  {gt("Fallback")}
                  <select
                    className={`${SELECT_FIXED} w-48 py-1 text-xs`}
                    disabled={disabled}
                    value={d.fallbackKey}
                    onChange={(e) => update(d.key, (r) => ({ ...r, fallbackKey: e.target.value }))}
                  >
                    <option value="">{gt("None")}</option>
                    {options.map(([key, o]) => (
                      <option key={key} value={key}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>
                <Toggle
                  checked={d.websockets}
                  disabled={disabled}
                  label={gt("Needs WebSockets")}
                  onChange={(v) => update(d.key, (r) => ({ ...r, websockets: v }))}
                />
                <Toggle
                  checked={d.streaming}
                  disabled={disabled}
                  label={gt("Streams responses")}
                  onChange={(v) => update(d.key, (r) => ({ ...r, streaming: v }))}
                />
              </div>
            </li>
          );
        })}
      </ol>
      {canWrite ? (
        <button
          type="button"
          className={SECONDARY}
          disabled={disabled || !firstService}
          onClick={addRoute}
        >
          <Glyph name="plus" size={13} />
          <T>Add route</T>
        </button>
      ) : null}
    </div>
  );
}

/** The cheapest priced alternative, when it is cheaper than where the route runs now. */
export function cheapestAlternative(
  cost: HostingRouteCost,
): { placementKey: string; monthlyCost: number | null } | null {
  let best: { placementKey: string; monthlyCost: number | null } | null = null;
  for (const alt of cost.alternatives) {
    if (alt.monthlyCost === null || alt.placementKey === cost.placementKey) continue;
    if (!best || (best.monthlyCost !== null && alt.monthlyCost < best.monthlyCost)) best = alt;
  }
  if (!best || best.monthlyCost === null) return null;
  if (cost.monthlyCost !== null && best.monthlyCost >= cost.monthlyCost) return null;
  return best;
}
