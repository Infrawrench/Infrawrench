// Text for `infrawrench hosting`: pure functions from decoded rows to lines,
// so the release view, the step strip, the plan and the route table are
// unit-tested without a network. Labels come from client-core's `display.ts`
// (handed in as `core`, which the CLI loads at run time); an enum value this
// build does not know (`Unrecognized`) prints as its own word. Every string
// from the API goes through `safe()` before it is coloured.
import { Unrecognized } from "../effect/wire";
import { c, type Column, formatMoney, safe } from "../output";
import type { Core } from "./core";
import type {
  Database,
  Environment,
  Placement,
  Plan,
  PlanChange,
  Release,
  ReleaseStatus,
  Route,
  RouteCosts,
  Service,
  Step,
  StepStatus,
  Usage,
  Variable,
} from "./wire";

/** `f(value)` for a known enum value; the raw word for one this build does not know. */
export function known<K extends string>(value: K | Unrecognized, f: (k: K) => string): string {
  return value instanceof Unrecognized ? value.raw : f(value);
}

const rawOf = (value: string | Unrecognized): string =>
  value instanceof Unrecognized ? value.raw : value;

/** `3f9a2c1`, or a dash. */
export const shortSha = (sha: string | null): string => (sha ? sha.slice(0, 7) : "-");

/** The first line of a commit message, at most `max` characters. */
export function commitTitle(message: string | null, max = 60): string {
  if (!message) return "";
  const first = message.split("\n")[0]!.trim();
  return first.length > max ? `${first.slice(0, max - 1)}…` : first;
}

// ---------------------------------------------------------------------------
// Status words
// ---------------------------------------------------------------------------

/** A release status, coloured by how it reads at a glance. */
export function releaseStatusText(core: Core, status: ReleaseStatus): string {
  if (status instanceof Unrecognized) return c.dim(safe(status.raw));
  const label = core.hostingReleaseStatusLabel(status).toLowerCase();
  switch (core.hostingReleaseStatusTone(status)) {
    case "progress":
      return c.yellow(label);
    case "success":
      return c.green(label);
    case "danger":
      return c.red(label);
    default:
      return c.dim(label);
  }
}

const STEP_GLYPHS: Partial<Record<string, (s: string) => string>> = {
  done: (s) => c.green(`✓ ${s}`),
  running: (s) => c.yellow(`● ${s}`),
  failed: (s) => c.red(`✗ ${s}`),
  skipped: (s) => c.dim(`- ${s}`),
  pending: (s) => c.dim(`○ ${s}`),
};

function stepMark(status: StepStatus, word: string): string {
  const glyph = STEP_GLYPHS[rawOf(status)];
  return glyph ? glyph(word) : c.dim(`? ${word}`);
}

/**
 * The deploy's steps on one line, each with its state:
 * `✓ build  ✓ plan  ● provision  ○ expand  ○ upload  ○ flip  ○ retain`.
 */
export function stepStrip(steps: ReadonlyArray<Step>): string {
  return steps.map((s) => stepMark(s.status, safe(rawOf(s.step)))).join("  ");
}

// ---------------------------------------------------------------------------
// Durations and times
// ---------------------------------------------------------------------------

/** How long a step took, or has been running; empty when it never started. */
export function stepDuration(core: Core, step: Step, now: number): string {
  if (!step.startedAt) return "";
  const start = Date.parse(step.startedAt);
  const end = step.finishedAt ? Date.parse(step.finishedAt) : now;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "";
  return core.formatHostingDuration(Math.max(0, end - start));
}

/**
 * From the first step starting to the last finishing (client-core's
 * `hostingReleaseDurationMs`, which takes the strict step type); null while
 * nothing has finished.
 */
export function releaseDurationMs(steps: ReadonlyArray<Step>): number | null {
  const times = (pick: (s: Step) => string | null) =>
    steps.map((s) => Date.parse(pick(s) ?? "")).filter(Number.isFinite);
  const starts = times((s) => s.startedAt);
  const ends = times((s) => s.finishedAt);
  if (starts.length === 0 || ends.length === 0) return null;
  return Math.max(0, Math.max(...ends) - Math.min(...starts));
}

/** `5 min ago`, or a dash. */
export const relative = (core: Core, at: string | null, now: number): string =>
  at ? core.formatHostingRelativeTime(at, now) : "-";

// ---------------------------------------------------------------------------
// Placements
// ---------------------------------------------------------------------------

/** Placement key to its label, from the placements endpoint (when it answered). */
export type PlacementLabels = ReadonlyMap<string, string>;

/** A placement in words: the placements endpoint's label, else client-core's. */
export function placementText(core: Core, placement: Placement, labels: PlacementLabels): string {
  if (placement instanceof Unrecognized) return safe(placement.raw);
  const key = core.hostingPlacementKey(placement);
  const label = labels.get(key);
  if (label) {
    return placement.region ? `${safe(label)}, ${safe(placement.region)}` : safe(label);
  }
  return safe(core.hostingPlacementLabel(placement));
}

/** A placement key in words, when only the key is at hand (a release target, a route cost). */
export function placementKeyText(key: string, labels: PlacementLabels): string {
  return safe(labels.get(key) ?? (key === "infrawrench" ? "Infrawrench" : key));
}

// ---------------------------------------------------------------------------
// A release
// ---------------------------------------------------------------------------

/** `#14 live · push 3f9a2c1 fix: empty cart · 5 min ago`. */
export function releaseHeadline(core: Core, release: Release, now: number): string {
  const commit = release.commitSha
    ? ` ${c.dim(shortSha(release.commitSha))} ${safe(commitTitle(release.commitMessage))}`
    : "";
  return `${c.bold(`#${release.number}`)} ${releaseStatusText(core, release.status)} ${c.dim("·")} ${safe(
    rawOf(release.trigger),
  )}${commit} ${c.dim(`· ${relative(core, release.createdAt, now)}`)}`;
}

const CHANGE_MARKS: Partial<Record<string, string>> = {
  add: c.green("+"),
  change: c.yellow("~"),
  remove: c.red("-"),
};

const changeMark = (change: PlanChange): string => CHANGE_MARKS[rawOf(change)] ?? c.dim("?");
const isSame = (change: PlanChange): boolean => change === "same";

/** A plan as lines: refusals and warnings first, then everything it changes. */
export function planLines(core: Core, plan: Plan): string[] {
  const lines: string[] = [];
  const order: Partial<Record<string, number>> = { refusal: 0, warning: 1, info: 2 };
  const issues = [...plan.issues].sort(
    (a, b) => (order[rawOf(a.severity)] ?? 3) - (order[rawOf(b.severity)] ?? 3),
  );
  for (const issue of issues) {
    const subject = issue.subject ? `${safe(issue.subject)}: ` : "";
    const severity = rawOf(issue.severity);
    const text = `${subject}${safe(issue.message)}`;
    if (severity === "refusal") lines.push(c.red(`✗ refused: ${text}`));
    else if (severity === "warning") lines.push(c.yellow(`! ${text}`));
    else lines.push(c.dim(`i ${text}`));
  }
  if (plan.location) {
    const where = plan.location.jurisdiction
      ? `${safe(plan.location.metro.name)}, inside ${safe(plan.location.jurisdiction)}`
      : safe(plan.location.metro.name);
    lines.push(`${c.dim("location")} ${where}`);
    for (const p of plan.location.placements) {
      const resolved = {
        ...p,
        reason: p.reason instanceof Unrecognized ? ("none" as const) : p.reason,
      };
      const text = core.describeHostingPlacement(resolved, plan.location.metro.id);
      lines.push(`  ${c.dim(safe(p.placementKey))} ${p.refused ? c.red(safe(text)) : safe(text)}`);
    }
  }
  for (const s of plan.services) {
    if (isSame(s.change)) continue;
    const runtime = known(s.runtime, core.hostingRuntimeLabel);
    const on = s.placements.length > 0 ? ` on ${s.placements.map((p) => safe(p)).join(", ")}` : "";
    lines.push(
      `${changeMark(s.change)} service ${c.bold(safe(s.name))} ${c.dim(`(${safe(runtime)}${on})`)}${s.detail ? `: ${safe(s.detail)}` : ""}`,
    );
  }
  for (const r of plan.routes) {
    if (isSame(r.change)) continue;
    lines.push(
      `${changeMark(r.change)} route ${safe(r.routeKey)}${r.detail ? `: ${safe(r.detail)}` : ""}`,
    );
  }
  for (const v of plan.variables) {
    if (isSame(v.change)) continue;
    lines.push(`${changeMark(v.change)} variable ${safe(v.name)}`);
  }
  for (const d of plan.domains) {
    if (isSame(d.change)) continue;
    lines.push(`${changeMark(d.change)} domain ${safe(d.hostname)}`);
  }
  for (const r of plan.resources) {
    if (isSame(r.change)) continue;
    lines.push(
      `${changeMark(r.change)} resource ${safe(r.name)} ${c.dim(`(${safe(r.pluginId)})`)}${r.detail ? `: ${safe(r.detail)}` : ""}`,
    );
  }
  for (const m of plan.migrations) {
    const phase = rawOf(m.phase);
    lines.push(
      `${c.cyan("»")} migration ${safe(m.name)} ${c.dim(`(${safe(phase)})`)}${m.held ? c.yellow(" held until older releases are pruned") : ""}`,
    );
  }
  if (lines.length === 0) lines.push(c.dim("Nothing changes."));
  return lines;
}

/** Every line of `hosting release`: the headline, steps, targets and plan. */
export function releaseLines(
  core: Core,
  release: Release,
  environment: Pick<Environment, "name" | "url"> | null,
  labels: PlacementLabels,
  now: number,
): string[] {
  const lines: string[] = [releaseHeadline(core, release, now)];
  const facts: Array<[string, string]> = [];
  if (environment) {
    facts.push(["environment", `${safe(environment.name)} ${c.dim(safe(environment.url))}`]);
  }
  if (release.branch) facts.push(["branch", safe(release.branch)]);
  if (release.commitSha) {
    facts.push([
      "commit",
      `${safe(release.commitSha)} ${safe(commitTitle(release.commitMessage))}`,
    ]);
  }
  if (release.createdBy) facts.push(["by", safe(release.createdBy)]);
  if (release.liveAt) facts.push(["live", relative(core, release.liveAt, now)]);
  if (release.retainedUntil && release.status === "retained") {
    facts.push([
      "retained until",
      `${safe(release.retainedUntil)} (${relative(core, release.retainedUntil, now)})`,
    ]);
  }
  const took = releaseDurationMs(release.steps);
  if (took !== null) facts.push(["took", core.formatHostingDuration(took)]);
  const width = Math.max(...facts.map(([k]) => k.length));
  for (const [key, value] of facts) lines.push(`  ${c.dim(key.padEnd(width))}  ${value}`);

  lines.push("", c.bold("steps"));
  for (const step of release.steps) {
    const label = known(step.step, core.hostingDeployStepLabel);
    const took = stepDuration(core, step, now);
    const message = step.message
      ? `  ${step.status === "failed" ? c.red(safe(step.message)) : c.dim(safe(step.message))}`
      : "";
    lines.push(
      `  ${stepMark(step.status, safe(label).padEnd(28))}${c.dim(took.padStart(9))}${message}`,
    );
  }

  lines.push("", c.bold("targets"));
  if (release.targets.length === 0) lines.push(c.dim("  none yet"));
  else {
    const rows = release.targets.map((t) => [
      safe(t.serviceName),
      placementKeyText(t.placementKey, labels),
      safe(known(t.runtime, core.hostingRuntimeLabel)),
      safe(t.region ?? "-"),
      safe(t.version ?? "-"),
      targetStatusText(t.status),
      t.message ? c.dim(safe(t.message)) : "",
    ]);
    lines.push(
      ...tableLines(
        ["service", "placement", "runtime", "region", "version", "status", ""],
        rows,
        2,
      ),
    );
  }

  if (release.plan) {
    lines.push("", c.bold("plan"));
    for (const line of planLines(core, release.plan)) lines.push(`  ${line}`);
  }
  return lines;
}

function targetStatusText(status: Release["targets"][number]["status"]): string {
  switch (status) {
    case "healthy":
      return c.green("healthy");
    case "unhealthy":
      return c.red("unhealthy");
    case "uploading":
      return c.yellow("uploading");
    case "pending":
      return c.dim("waiting");
    case "pruned":
      return c.dim("pruned");
    default:
      return c.dim(safe(status.raw));
  }
}

/** Aligned rows under a dimmed header, as strings (the CLI's `printTable`, as lines). */
export function tableLines(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
  indent = 0,
  rightAligned: ReadonlySet<number> = new Set(),
): string[] {
  const visible = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, "").length;
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => visible(r[i] ?? ""))));
  const pad = " ".repeat(indent);
  const fit = (cell: string, i: number) => {
    const gap = " ".repeat(Math.max(0, widths[i]! - visible(cell)));
    return rightAligned.has(i) ? gap + cell : cell + gap;
  };
  const trim = (s: string) => s.replace(/\s+$/, "");
  return [
    trim(pad + headers.map((h, i) => c.dim(fit(h.toUpperCase(), i))).join("  ")),
    ...rows.map((r) => trim(pad + r.map((cell, i) => fit(cell, i)).join("  "))),
  ];
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/** One row per route target: where it goes, its weight, its traffic and its cost. */
export interface RouteRow {
  readonly route: string;
  readonly service: string;
  readonly weight: string;
  readonly placement: string;
  readonly requests: string;
  readonly p95: string;
  readonly cost: string;
}

/** `GET,POST api.example.com/api/*`. */
export function routeText(route: Pick<Route, "methods" | "host" | "path">): string {
  const methods =
    route.methods && route.methods.length > 0 ? `${route.methods.map(safe).join(",")} ` : "";
  return `${methods}${safe(route.host ?? "")}${safe(route.path)}`;
}

export function routeRows(
  core: Core,
  routes: ReadonlyArray<Route>,
  services: ReadonlyArray<Pick<Service, "id" | "name">>,
  costs: RouteCosts | null,
  labels: PlacementLabels,
): RouteRow[] {
  const names = new Map(services.map((s) => [s.id, s.name]));
  const rows: RouteRow[] = [];
  for (const route of [...routes].sort((a, b) => a.order - b.order)) {
    const total = route.targets.reduce((sum, t) => sum + Math.max(0, t.weight), 0);
    route.targets.forEach((target, i) => {
      const key =
        target.placement instanceof Unrecognized
          ? null
          : core.hostingPlacementKey(target.placement);
      const cost =
        key === null
          ? undefined
          : costs?.routes.find((r) => r.routeId === route.id && r.placementKey === key);
      const weight =
        route.targets.length > 1 && total > 0
          ? `${Math.round((Math.max(0, target.weight) / total) * 100)}%`
          : "";
      rows.push({
        route: i === 0 ? routeText(route) : "",
        service: safe(names.get(target.serviceId) ?? target.serviceId),
        weight,
        placement: placementText(core, target.placement, labels),
        requests: cost ? core.formatHostingCount(cost.requests) : "-",
        p95:
          cost?.p95Ms !== null && cost?.p95Ms !== undefined ? `${Math.round(cost.p95Ms)} ms` : "-",
        cost:
          cost && cost.monthlyCost !== null && costs
            ? formatMoney(cost.monthlyCost, costs.currency)
            : "-",
      });
    });
    if (route.fallback) {
      rows.push({
        route: "",
        service: c.dim("fallback"),
        weight: "",
        placement: c.dim(placementText(core, route.fallback, labels)),
        requests: "",
        p95: "",
        cost: "",
      });
    }
  }
  return rows;
}

export const ROUTE_COLUMNS: Column<RouteRow>[] = [
  { header: "route", value: (r) => r.route },
  { header: "service", value: (r) => r.service },
  { header: "weight", value: (r) => r.weight, align: "right" },
  { header: "placement", value: (r) => r.placement },
  { header: "requests", value: (r) => r.requests, align: "right" },
  { header: "p95", value: (r) => r.p95, align: "right" },
  { header: "cost/mo", value: (r) => r.cost, align: "right" },
];

// ---------------------------------------------------------------------------
// Project detail parts
// ---------------------------------------------------------------------------

export function serviceLine(core: Core, service: Service, labels: PlacementLabels): string {
  const shape = known(service.shape, core.hostingShapeLabel);
  const scaling =
    service.scaling.policy instanceof Unrecognized
      ? safe(service.scaling.policy.raw)
      : core.describeHostingScaling({ ...service.scaling, policy: service.scaling.policy });
  return `${c.bold(safe(service.name))}  ${safe(shape)}  ${c.dim("on")} ${placementText(core, service.placement, labels)}  ${c.dim(scaling)}`;
}

export function databaseLine(core: Core, database: Database): string {
  const kind = known(database.kind, core.hostingDatabaseKindLabel);
  const source = known(database.source, core.hostingDatabaseSourceLabel);
  const status = rawOf(database.status);
  const tint = status === "ready" ? c.green : status === "failed" ? c.red : c.yellow;
  return `${c.bold(safe(database.name))}  ${safe(kind)}  ${c.dim(safe(source))}${database.region ? c.dim(`, ${safe(database.region)}`) : ""}  ${tint(safe(status))}${database.statusMessage ? c.dim(` ${safe(database.statusMessage)}`) : ""}`;
}

/** A variable's value as the CLI shows it: plain values, never a secret. */
export function variableValueText(
  variable: Variable,
  databases: ReadonlyArray<Pick<Database, "id" | "name">>,
): string {
  const value = variable.value;
  if (value instanceof Unrecognized) return c.dim(`(${safe(value.raw)})`);
  switch (value.kind) {
    case "plain":
      return safe(value.value);
    case "secret":
      return c.dim(value.set ? "(secret, set)" : "(secret, not set)");
    case "database": {
      const name = databases.find((d) => d.id === value.databaseId)?.name ?? value.databaseId;
      return c.cyan(`${safe(name)}:${safe(value.output)}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------

export function usageRows(
  core: Core,
  usage: Usage,
): Array<{ meter: string; used: string; included: string; amount: string }> {
  return usage.meters.map((m) => {
    const meter = m.meter;
    const quantity = (q: number) =>
      meter instanceof Unrecognized
        ? core.formatHostingCount(q)
        : core.formatHostingUsageQuantity(meter, q);
    return {
      meter: safe(known(meter, core.hostingUsageMeterLabel)),
      used: quantity(m.quantity),
      included: m.included > 0 ? quantity(m.included) : "-",
      amount: formatMoney(m.amount, usage.currency),
    };
  });
}
