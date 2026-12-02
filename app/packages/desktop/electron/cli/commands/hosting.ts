// `infrawrench hosting`: Infrawrench Hosting from the terminal. Projects and
// their environments, deploys followed step by step, releases, rollback,
// promotion, canaries, routes with what each costs, logs, variables, a local
// run with an environment's variables, `app.yml`, and the month's usage.
// `infrawrench deploy` and `infrawrench up` are the same commands as
// `hosting deploy` and `hosting up`.
//
// Cloud only. Every request goes through client-core's hosting helpers
// (`../hosting/client.ts`), so a route is spelled in one place for every
// surface; the text rendering decodes what it reads with `../hosting/wire.ts`
// and prints with `../hosting/format.ts`.
//
// Which project: `--project <slug|name|id>`, else the project whose
// repository is this checkout's `origin`, else the organization's only one.
// Which environment: `--env <name|branch|id>`, else production (`up`: the
// checked-out branch's).
//
// Secrets are write-only: `env set --secret` reads the value from stdin (a
// pipe, or a prompt with echo off), never from argv, and nothing prints one
// back, because the API never returns one. `run` therefore starts the command
// without them, and without database references, whose values the API does
// not hand out either; it says which it left out.
//
// `--json` shapes (project is `{ id, slug, name }`, environment `{ id, name }`
// unless noted; anything else is the server's JSON as it was sent):
//   hosting projects        → { org, projects }
//   hosting project         → { org, ...detail }
//   deploy / up             → { org, project, environment, release }   (up adds
//                             branch, ahead, dirty; with --wait or up: the
//                             release as it settled)
//   releases                → { org, project, environment, releases }
//   release / apply / cancel / rollback / promote
//                           → { org, project, release }
//   canary / revoke-pins    → { org, project, environment }   (the server's environment)
//   routes                  → { org, project, environment, routes, costs }
//   logs                    → { org, project, environment, lines, cursor };
//                             with --follow, one JSON object per line (NDJSON)
//   env list                → { org, project, environment, variables }
//   env set / unset         → { org, project, variable } / { org, project, removed }
//   config export           → the YAML itself (with --out: { org, project, path })
//   config apply            → { org, project, ...result }
//   usage                   → { org, ...usage }
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Effect, Option, Stdio } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { parseDuration } from "../args";
import { bestEffort, currentOrg, type OrgInfo } from "../effect/cloud-api";
import { Canceled, CliExit, CliFailure, CliUsageError } from "../effect/errors";
import * as Print from "../effect/print";
import { confirm } from "../effect/prompt";
import { month as monthFlag, positiveInt } from "../effect/range-flags";
import { CliSession } from "../effect/session";
import { Unrecognized } from "../effect/wire";
import { c, formatMoney, safe } from "../output";
import { readSecretFromStdin } from "../secret-input";
import {
  decodeAs,
  hostingCall,
  projectDetail,
  requireCloud,
  resolveEnvironment,
  resolveProject,
} from "../hosting/client";
import { type Core, loadCore } from "../hosting/core";
import {
  commitTitle,
  databaseLine,
  known,
  type PlacementLabels,
  planLines,
  ROUTE_COLUMNS,
  relative,
  releaseHeadline,
  releaseLines,
  releaseStatusText,
  routeRows,
  serviceLine,
  shortSha,
  stepStrip,
  usageRows,
  variableValueText,
} from "../hosting/format";
import { currentCheckout } from "../hosting/git";
import {
  ConfigApplyResult,
  type Environment,
  LogPage,
  type LogLine,
  PlacementOptions,
  type ProjectDetail,
  ProjectSummaries,
  type ProjectSummary,
  Release,
  Releases,
  RouteCosts,
  Usage,
  type Variable,
} from "../hosting/wire";

// ---------------------------------------------------------------------------
// Flags
// ---------------------------------------------------------------------------

const projectFlag = Flag.String("project").pipe(
  Flag.withMetavar("slug"),
  Flag.withDescription(
    "The project (default: the one this checkout's origin deploys, or your only one)",
  ),
  Flag.optional,
);

const envFlag = Flag.String("env").pipe(
  Flag.withMetavar("name|branch"),
  Flag.withDescription("The environment (default: production)"),
  Flag.optional,
);

const yesFlag = Flag.Boolean("yes").pipe(
  Flag.withAlias("y"),
  Flag.withDescription("Do it without asking"),
  Flag.withDefault(false),
  Flag.withoutNegation,
);

const serviceFlag = Flag.String("service").pipe(
  Flag.withMetavar("name"),
  Flag.withDescription("One service"),
  Flag.optional,
);

const releaseArg = Argument.String("release").pipe(
  Argument.withDescription("A release number (14 or #14) of the environment, or a release id"),
);

const scope = { project: projectFlag, env: envFlag };

interface ScopeInput {
  readonly project: Option.Option<string>;
  readonly env: Option.Option<string>;
}

// ---------------------------------------------------------------------------
// Shared steps
// ---------------------------------------------------------------------------

/** How often a followed release or log is read again. */
let pollMs = 2000;

/** Tests follow a release without waiting two seconds a step. */
export function setHostingPollIntervalForTesting(ms: number): void {
  pollMs = ms;
}

const projectRef = (summary: ProjectSummary) => ({
  id: summary.project.id,
  slug: summary.project.slug,
  name: summary.project.name,
});
const environmentRef = (environment: Environment) => ({
  id: environment.id,
  name: environment.name,
});

/** The org, the project, its detail and the environment a command line names. */
const resolveScope = Effect.fnUntraced(function* (input: ScopeInput) {
  yield* requireCloud;
  const org = yield* currentOrg;
  const project = yield* resolveProject(Option.getOrUndefined(input.project));
  const { raw, detail } = yield* projectDetail(project.summary.project.id);
  const environment = yield* resolveEnvironment(detail, Option.getOrUndefined(input.env));
  return { org, project: project.summary, detail, detailRaw: raw, environment };
});

/** Placement key to label, for showing placements; empty when the endpoint cannot answer. */
const placementLabels = (org: OrgInfo) =>
  Effect.gen(function* () {
    const raw = yield* hostingCall((c, api, orgId) => c.fetchHostingPlacements(api, orgId), org);
    const options = yield* decodeAs(PlacementOptions, "placements")(raw);
    return new Map(options.map((o) => [o.key, o.label])) as PlacementLabels;
  }).pipe(bestEffort((): PlacementLabels => new Map()));

/** A release by number in `environment`, or by id. */
const findRelease = Effect.fnUntraced(function* (
  org: OrgInfo,
  projectId: string,
  environment: Environment,
  ref: string,
) {
  const numbered = /^#?(\d+)$/.exec(ref.trim());
  if (!numbered) {
    const raw = yield* hostingCall(
      (c, api, orgId) => c.getHostingRelease(api, orgId, projectId, ref.trim()),
      org,
    );
    return { raw, release: yield* decodeAs(Release, "release")(raw) };
  }
  const number = Number(numbered[1]);
  const raw = yield* hostingCall(
    (c, api, orgId) => c.listHostingReleases(api, orgId, projectId, environment.id, 200),
    org,
  );
  const releases = yield* decodeAs(Releases, "releases")(raw);
  const index = releases.findIndex((r) => r.number === number);
  if (index === -1) {
    return yield* new CliFailure({
      message: `${safe(environment.name)} has no release #${number}. Run \`infrawrench hosting releases --env ${safe(environment.name)}\` to list them.`,
    });
  }
  return { raw: raw[index], release: releases[index]! };
});

/** Ask before something that changes what serves, unless `-y`; refuses off a terminal. */
const confirmOrRefuse = Effect.fnUntraced(function* (yes: boolean, question: string) {
  if (yes) return true;
  const stdio = yield* Stdio.Stdio;
  if (!(yield* stdio.stdinIsTerminal)) {
    return yield* new CliUsageError({
      message: "Refusing without confirmation on a non-interactive terminal. Re-run with -y.",
    });
  }
  return yield* confirm(question);
});

const isUnrecognized = (value: unknown): value is Unrecognized => value instanceof Unrecognized;

/** Statuses a followed release stops at. A status this build does not know stops it too. */
const SETTLED = new Set(["planned", "live", "retained", "pruned", "failed", "cancelled"]);

/**
 * Read the release again until it settles, printing the step strip each time
 * it moves (text mode). Ctrl-C stops following; the release carries on.
 */
const follow = Effect.fnUntraced(function* (
  org: OrgInfo,
  projectId: string,
  start: { readonly raw: unknown; readonly release: Release },
) {
  const session = yield* CliSession;
  const core = yield* loadCore;
  let current = start;
  let shown = "";
  for (;;) {
    const { release } = current;
    if (session.output === "text") {
      const strip = `  ${stepStrip(release.steps)}  ${releaseStatusText(core, release.status)}`;
      if (strip !== shown) {
        yield* Print.line(strip);
        shown = strip;
      }
    }
    if (isUnrecognized(release.status) || SETTLED.has(release.status)) return current;
    yield* Effect.sleep(pollMs);
    const raw = yield* hostingCall(
      (c, api, orgId) => c.getHostingRelease(api, orgId, projectId, release.id),
      org,
    );
    current = { raw, release: yield* decodeAs(Release, "release")(raw) };
  }
});

/** What a followed release ended as, in words; failed and cancelled exit 1. */
const reportOutcome = Effect.fnUntraced(function* (
  core: Core,
  release: Release,
  environment: Environment,
  project: ProjectSummary,
) {
  const n = `#${release.number}`;
  const where = `--project ${safe(project.project.slug)} --env ${safe(environment.name)}`;
  const status = release.status;
  if (status === "live") {
    return yield* Print.line(`${c.green("✓")} ${n} is live at ${c.bold(safe(environment.url))}`);
  }
  if (status === "planned") {
    yield* Print.line();
    yield* Print.line(c.bold(`Plan for ${n}`));
    for (const line of release.plan ? planLines(core, release.plan) : [c.dim("No plan yet.")]) {
      yield* Print.line(`  ${line}`);
    }
    yield* Print.line();
    return yield* Print.line(
      c.dim(
        `Go ahead: infrawrench hosting apply ${release.number} ${where}   Drop it: infrawrench hosting cancel ${release.number} ${where}`,
      ),
    );
  }
  if (status === "failed") {
    const step = release.steps.find((s) => s.status === "failed");
    const at = step
      ? ` at ${safe(known(step.step, core.hostingDeployStepLabel).toLowerCase())}`
      : "";
    yield* Print.line(
      `${c.red("✗")} ${n} failed${at}${step?.message ? `: ${safe(step.message)}` : ""}`,
    );
    yield* Print.line(c.dim(`Details: infrawrench hosting release ${release.number} ${where}`));
    return yield* new CliExit({ exitCode: 1 });
  }
  if (status === "cancelled") {
    yield* Print.line(`${c.yellow("!")} ${n} was cancelled.`);
    return yield* new CliExit({ exitCode: 1 });
  }
  yield* Print.line(`${n} is ${releaseStatusText(core, status)}.`);
});

/** `--json` for a release command that followed: the settled release; exit 1 if it failed. */
const printReleaseJson = Effect.fnUntraced(function* (
  head: Record<string, unknown>,
  raw: unknown,
  release: Release,
) {
  yield* Print.json({ ...head, release: raw });
  if (release.status === "failed" || release.status === "cancelled") {
    return yield* new CliExit({ exitCode: 1 });
  }
});

// ---------------------------------------------------------------------------
// projects, project
// ---------------------------------------------------------------------------

const listProjects = Effect.gen(function* () {
  yield* requireCloud;
  const session = yield* CliSession;
  const core = yield* loadCore;
  const org = yield* currentOrg;
  const raw = yield* hostingCall((c, api, orgId) => c.listHostingProjects(api, orgId), org);
  if (session.output === "json") return yield* Print.json({ org: org.id, projects: raw });
  const projects = yield* decodeAs(ProjectSummaries, "projects")(raw);
  if (projects.length === 0) {
    return yield* Print.line(c.dim("No hosting projects yet. Create one from the Hosting tab."));
  }
  const now = Date.now();
  yield* Print.line(
    `${c.bold(safe(org.displayName))} ${c.dim(`· ${projects.length} project${projects.length === 1 ? "" : "s"}`)}`,
  );
  yield* Print.line();
  yield* Print.table(projects, [
    { header: "project", value: (p) => c.bold(safe(p.project.slug)) },
    { header: "name", value: (p) => safe(p.project.name) },
    { header: "repository", value: (p) => c.dim(safe(p.project.repository ?? "-")) },
    { header: "services", value: (p) => String(p.serviceCount), align: "right" },
    { header: "envs", value: (p) => String(p.environmentCount), align: "right" },
    {
      header: "production",
      value: (p) =>
        p.production
          ? `${p.production.releaseNumber !== null ? `#${p.production.releaseNumber} ` : ""}${
              p.production.releaseStatus !== null
                ? releaseStatusText(core, p.production.releaseStatus)
                : c.dim("never deployed")
            }${p.production.liveAt ? c.dim(` ${relative(core, p.production.liveAt, now)}`) : ""}`
          : c.dim("none"),
    },
    { header: "url", value: (p) => c.dim(safe(p.production?.url ?? "")) },
  ]);
  yield* Print.line();
  yield* Print.line(c.dim("`infrawrench hosting project <slug>` shows one project."));
});

const projects = Command.make("projects", {}, () => listProjects).pipe(
  Command.withDescription("Hosting projects: services, environments and production's release"),
);

const printProjectDetail = Effect.fnUntraced(function* (org: OrgInfo, detail: ProjectDetail) {
  const core = yield* loadCore;
  const labels = yield* placementLabels(org);
  const now = Date.now();
  const project = detail.project;
  yield* Print.line(
    `${c.bold(safe(project.name))} ${c.dim(`(${safe(project.slug)})`)}${project.repository ? `  ${c.dim("from")} ${safe(project.repository)}` : ""}`,
  );

  yield* Print.line();
  yield* Print.line(c.bold("environments"));
  const releases = new Map(detail.latestReleases.map((r) => [r.environmentId, r]));
  yield* Print.table(
    [...detail.environments].sort(
      (a, b) =>
        Number(b.kind === "production") - Number(a.kind === "production") ||
        a.name.localeCompare(b.name),
    ),
    [
      { header: "environment", value: (e) => c.bold(safe(e.name)) },
      { header: "kind", value: (e) => safe(isUnrecognized(e.kind) ? e.kind.raw : e.kind) },
      { header: "branch", value: (e) => c.dim(safe(e.branch ?? "-")) },
      {
        header: "latest release",
        value: (e) => {
          const r = releases.get(e.id);
          return r ? releaseHeadline(core, r, now) : c.dim("never deployed");
        },
      },
      { header: "url", value: (e) => c.dim(safe(e.url)) },
    ],
    { indent: 2 },
  );

  yield* Print.line();
  yield* Print.line(c.bold("services"));
  if (detail.services.length === 0) yield* Print.line(c.dim("  none"));
  for (const service of detail.services) {
    yield* Print.line(`  ${serviceLine(core, service, labels)}`);
  }

  yield* Print.line();
  yield* Print.line(c.bold("databases"));
  if (detail.databases.length === 0) yield* Print.line(c.dim("  none"));
  for (const database of detail.databases) yield* Print.line(`  ${databaseLine(core, database)}`);

  yield* Print.line();
  yield* Print.line(c.bold("domains"));
  const environments = new Map(detail.environments.map((e) => [e.id, e.name]));
  yield* Print.table(
    detail.domains,
    [
      { header: "hostname", value: (d) => safe(d.hostname) },
      { header: "environment", value: (d) => safe(environments.get(d.environmentId) ?? "-") },
      { header: "kind", value: (d) => c.dim(safe(isUnrecognized(d.kind) ? d.kind.raw : d.kind)) },
      {
        header: "status",
        value: (d) =>
          d.status === "active"
            ? c.green("active")
            : d.status === "failed"
              ? c.red("failed")
              : c.yellow(safe(isUnrecognized(d.status) ? d.status.raw : d.status)),
      },
    ],
    { indent: 2 },
  );
});

const project = Command.make(
  "project",
  {
    slug: Argument.String("slug").pipe(
      Argument.withDescription("The project (default: this checkout's, or your only one)"),
      Argument.optional,
    ),
  },
  Effect.fn("hosting.project")(function* (input) {
    yield* requireCloud;
    const session = yield* CliSession;
    const org = yield* currentOrg;
    const resolved = yield* resolveProject(Option.getOrUndefined(input.slug));
    const { raw, detail } = yield* projectDetail(resolved.summary.project.id);
    if (session.output === "json") {
      return yield* Print.json({ org: org.id, ...raw });
    }
    yield* printProjectDetail(org, detail);
  }),
).pipe(Command.withDescription("One project: environments, services, databases and domains"));

// ---------------------------------------------------------------------------
// deploy, up
// ---------------------------------------------------------------------------

const deployFlags = {
  ...scope,
  commit: Flag.String("commit").pipe(
    Flag.withMetavar("sha"),
    Flag.withDescription("Deploy this commit instead of the environment's branch head"),
    Flag.optional,
  ),
  plan: Flag.Boolean("plan").pipe(
    Flag.withDescription("Stop at the plan and print it (apply it with `hosting apply`)"),
    Flag.withDefault(false),
    Flag.withoutNegation,
  ),
  wait: Flag.Boolean("wait").pipe(
    Flag.withDescription("Follow the release step by step until it is live or failed"),
    Flag.withDefault(false),
    Flag.withoutNegation,
  ),
  revokePins: Flag.Boolean("revoke-pins").pipe(
    Flag.withDescription(
      "End every pin to older releases when this one goes live (a security fix)",
    ),
    Flag.withDefault(false),
    Flag.withoutNegation,
  ),
};

/** Start a release and, when asked, follow it to the end. */
const startDeploy = Effect.fnUntraced(function* (
  org: OrgInfo,
  project: ProjectSummary,
  environment: Environment,
  options: {
    readonly commit: string | undefined;
    readonly plan: boolean;
    readonly wait: boolean;
    readonly revokePins: boolean;
    readonly extraJson?: Record<string, unknown>;
  },
) {
  const session = yield* CliSession;
  const core = yield* loadCore;
  const json = session.output === "json";
  const projectId = project.project.id;
  const raw = yield* hostingCall(
    (c, api, orgId) =>
      c.deployHostingEnvironment(api, orgId, projectId, environment.id, {
        ...(options.commit ? { commitSha: options.commit } : {}),
        ...(options.plan ? { planOnly: true } : {}),
        ...(options.revokePins ? { revokePins: true } : {}),
      }),
    org,
  );
  const release = yield* decodeAs(Release, "release")(raw);
  const head = {
    org: org.id,
    project: projectRef(project),
    environment: environmentRef(environment),
    ...options.extraJson,
  };
  if (!json) {
    yield* Print.line(
      `${c.bold(`#${release.number}`)} ${c.dim("of")} ${safe(project.project.slug)}/${safe(environment.name)} ${c.dim(
        release.commitSha
          ? `at ${shortSha(release.commitSha)} ${commitTitle(release.commitMessage)}`
          : `from ${environment.branch ?? "its branch"}`,
      )}`,
    );
  }
  // A plan is only worth printing once it exists, so --plan follows too.
  if (!options.wait && !options.plan) {
    if (json) return yield* Print.json({ ...head, release: raw });
    yield* Print.line(`  ${stepStrip(release.steps)}  ${releaseStatusText(core, release.status)}`);
    return yield* Print.line(
      c.dim(
        `Started. Follow it: infrawrench hosting release ${release.number} --project ${safe(project.project.slug)} --env ${safe(environment.name)} (or deploy with --wait)`,
      ),
    );
  }
  const settled = yield* follow(org, projectId, { raw, release });
  if (json) return yield* printReleaseJson(head, settled.raw, settled.release);
  yield* reportOutcome(core, settled.release, environment, project);
});

const deployHandler = Effect.fn("hosting.deploy")(function* (input: {
  readonly project: Option.Option<string>;
  readonly env: Option.Option<string>;
  readonly commit: Option.Option<string>;
  readonly plan: boolean;
  readonly wait: boolean;
  readonly revokePins: boolean;
}) {
  const { org, project, environment } = yield* resolveScope(input);
  yield* startDeploy(org, project, environment, {
    commit: Option.getOrUndefined(input.commit),
    plan: input.plan,
    wait: input.wait,
    revokePins: input.revokePins,
  });
});

const DEPLOY_DESCRIPTION =
  "Deploy an environment (default production) from its branch head or --commit; --plan stops at the plan, --wait follows it";

const deployCommand = (name: string) =>
  Command.make(name, deployFlags, deployHandler).pipe(Command.withDescription(DEPLOY_DESCRIPTION));

const upFlags = {
  project: projectFlag,
  plan: deployFlags.plan,
};

const upHandler = Effect.fn("hosting.up")(function* (input: {
  readonly project: Option.Option<string>;
  readonly plan: boolean;
}) {
  yield* requireCloud;
  const session = yield* CliSession;
  const org = yield* currentOrg;
  const checkout = yield* currentCheckout;
  if (!checkout) {
    return yield* new CliFailure({
      message:
        "`hosting up` deploys the branch checked out here, and this is not a git checkout. Run it in a clone of the project's repository, or use `infrawrench hosting deploy --project <slug> --env <name>`.",
    });
  }
  if (!checkout.repository) {
    return yield* new CliFailure({
      message: checkout.remoteUrl
        ? `The origin remote (${safe(checkout.remoteUrl)}) is not a repository address this can match to a project. Pass --project, or use \`hosting deploy\`.`
        : "This checkout has no origin remote, so there is no repository to match to a project. Pass --project, or use `hosting deploy`.",
    });
  }
  const resolved = yield* resolveProject(Option.getOrUndefined(input.project));
  const project = resolved.summary;
  if (
    resolved.via === "only" &&
    project.project.repository?.toLowerCase() !== checkout.repository
  ) {
    return yield* new CliFailure({
      message: `No hosting project deploys from ${safe(checkout.repository)} (origin). Link the repository to a project, or pass --project.`,
    });
  }
  if (!checkout.branch) {
    return yield* new CliFailure({
      message: "HEAD is detached. Check out a branch: `up` deploys that branch's environment.",
    });
  }
  const branch = checkout.branch;
  const { detail } = yield* projectDetail(project.project.id);
  const environment =
    detail.environments.find((e) => e.branch === branch) ??
    (branch === detail.project.productionBranch
      ? detail.environments.find((e) => e.kind === "production")
      : undefined);
  if (!environment) {
    return yield* new CliFailure({
      message: `${safe(branch)} has no environment in ${safe(project.project.slug)} yet. Push the branch (git push -u origin ${safe(branch)}): the forge creates its preview environment on push. Nothing was pushed for you.`,
    });
  }

  // Say plainly what is deployed: the forge's branch, never this worktree.
  const notes: string[] = [];
  if (checkout.upstream === null) {
    notes.push(
      `${safe(branch)} has no remote-tracking branch here, so this cannot tell whether the forge has your commits. The deploy builds what the forge has for ${safe(branch)}.`,
    );
  } else if (checkout.ahead !== null && checkout.ahead > 0) {
    notes.push(
      `${checkout.ahead} commit${checkout.ahead === 1 ? "" : "s"} on ${safe(branch)} ${checkout.ahead === 1 ? "is" : "are"} not pushed. This deploys the forge's ${safe(branch)} (${safe(checkout.upstream)} as of your last fetch), not your local HEAD. Push first (git push) to deploy ${checkout.ahead === 1 ? "it" : "them"}; nothing is pushed for you.`,
    );
  }
  if (checkout.dirty) notes.push("Uncommitted changes in this worktree are not deployed.");
  for (const note of notes) yield* Print.errLine(c.yellow(`! ${note}`));

  if (session.output === "text") {
    yield* Print.line(
      `${c.dim("Deploying")} ${safe(project.project.slug)}/${safe(environment.name)} ${c.dim(`(${safe(environment.url)})`)}`,
    );
  }
  yield* startDeploy(org, project, environment, {
    commit: undefined,
    plan: input.plan,
    wait: true,
    revokePins: false,
    extraJson: { branch, ahead: checkout.ahead, dirty: checkout.dirty },
  });
});

const UP_DESCRIPTION =
  "Deploy the checked-out branch's environment (the project whose repository is origin) and follow it; pushes nothing";

const upCommand = (name: string) =>
  Command.make(name, upFlags, upHandler).pipe(Command.withDescription(UP_DESCRIPTION));

// ---------------------------------------------------------------------------
// releases, release, apply, cancel, rollback, promote, canary, revoke-pins
// ---------------------------------------------------------------------------

const releases = Command.make(
  "releases",
  {
    ...scope,
    limit: positiveInt("limit").pipe(
      Flag.withMetavar("n"),
      Flag.withDescription("How many, newest first (default 20, at most 200)"),
      Flag.optional,
    ),
  },
  Effect.fn("hosting.releases")(function* (input) {
    const session = yield* CliSession;
    const core = yield* loadCore;
    const { org, project, environment } = yield* resolveScope(input);
    const limit = Math.min(
      Option.getOrElse(input.limit, () => 20),
      200,
    );
    const raw = yield* hostingCall(
      (c, api, orgId) =>
        c.listHostingReleases(api, orgId, project.project.id, environment.id, limit),
      org,
    );
    if (session.output === "json") {
      return yield* Print.json({
        org: org.id,
        project: projectRef(project),
        environment: environmentRef(environment),
        releases: raw,
      });
    }
    const list = yield* decodeAs(Releases, "releases")(raw);
    const now = Date.now();
    yield* Print.line(
      `${c.bold(safe(project.project.slug))}/${c.bold(safe(environment.name))} ${c.dim(safe(environment.url))}`,
    );
    yield* Print.line();
    yield* Print.table(list, [
      {
        header: "#",
        value: (r) =>
          r.id === environment.currentReleaseId ? c.bold(`#${r.number}`) : `#${r.number}`,
        align: "right",
      },
      { header: "status", value: (r) => releaseStatusText(core, r.status) },
      {
        header: "trigger",
        value: (r) => safe(isUnrecognized(r.trigger) ? r.trigger.raw : r.trigger),
      },
      { header: "commit", value: (r) => c.dim(shortSha(r.commitSha)) },
      { header: "message", value: (r) => safe(commitTitle(r.commitMessage, 50)) },
      { header: "created", value: (r) => c.dim(relative(core, r.createdAt, now)) },
      {
        header: "retained until",
        value: (r) =>
          r.status === "retained" && r.retainedUntil
            ? c.dim(relative(core, r.retainedUntil, now))
            : "",
      },
    ]);
  }),
).pipe(Command.withDescription("An environment's releases, newest first"));

const release = Command.make(
  "release",
  { ...scope, release: releaseArg },
  Effect.fn("hosting.release")(function* (input) {
    const session = yield* CliSession;
    const core = yield* loadCore;
    const { org, project, detail, environment } = yield* resolveScope(input);
    const found = yield* findRelease(org, project.project.id, environment, input.release);
    if (session.output === "json") {
      return yield* Print.json({ org: org.id, project: projectRef(project), release: found.raw });
    }
    const labels = yield* placementLabels(org);
    const env = detail.environments.find((e) => e.id === found.release.environmentId) ?? null;
    for (const line of releaseLines(core, found.release, env, labels, Date.now())) {
      yield* Print.line(line);
    }
  }),
).pipe(Command.withDescription("One release: its steps, targets and plan"));

type ReleaseAction = "apply" | "cancel" | "rollback" | "promote";

/** Run one release action and print what it answered. */
const releaseAction = Effect.fnUntraced(function* (
  action: ReleaseAction,
  input: ScopeInput & { readonly release: string },
  ask: ((release: Release, environment: Environment) => string) | null,
  yes: boolean,
  wait: boolean,
) {
  const session = yield* CliSession;
  const core = yield* loadCore;
  const { org, project, detail, environment } = yield* resolveScope(input);
  const found = yield* findRelease(org, project.project.id, environment, input.release);
  const env = detail.environments.find((e) => e.id === found.release.environmentId) ?? environment;
  if (ask && !(yield* confirmOrRefuse(yes, ask(found.release, env)))) {
    return yield* Print.line(c.dim("Cancelled. Nothing was changed."));
  }
  const projectId = project.project.id;
  const id = found.release.id;
  const raw = yield* hostingCall((c, api, orgId) => {
    switch (action) {
      case "apply":
        return c.applyHostingRelease(api, orgId, projectId, id);
      case "cancel":
        return c.cancelHostingRelease(api, orgId, projectId, id);
      case "rollback":
        return c.rollbackHostingRelease(api, orgId, projectId, id);
      case "promote":
        return c.promoteHostingRelease(api, orgId, projectId, id);
    }
  }, org);
  const result = yield* decodeAs(Release, "release")(raw);
  const resultEnv = detail.environments.find((e) => e.id === result.environmentId) ?? env;
  const head = { org: org.id, project: projectRef(project) };
  if (wait) {
    const settled = yield* follow(org, projectId, { raw, release: result });
    if (session.output === "json")
      return yield* printReleaseJson(head, settled.raw, settled.release);
    return yield* reportOutcome(core, settled.release, resultEnv, project);
  }
  if (session.output === "json") return yield* Print.json({ ...head, release: raw });
  yield* Print.line(releaseHeadline(core, result, Date.now()));
  yield* Print.line(
    c.dim(`  ${safe(project.project.slug)}/${safe(resultEnv.name)} ${safe(resultEnv.url)}`),
  );
});

const apply = Command.make(
  "apply",
  { ...scope, release: releaseArg, wait: deployFlags.wait },
  Effect.fn("hosting.apply")(function* (input) {
    yield* releaseAction("apply", input, null, true, input.wait);
  }),
).pipe(Command.withDescription("Go ahead with a planned release (`deploy --plan`)"));

const cancel = Command.make(
  "cancel",
  { ...scope, release: releaseArg },
  Effect.fn("hosting.cancel")(function* (input) {
    yield* releaseAction("cancel", input, null, true, false);
  }),
).pipe(Command.withDescription("Stop a release that is not live yet"));

const rollback = Command.make(
  "rollback",
  {
    ...scope,
    release: releaseArg.pipe(
      Argument.withDescription(
        "The retained release to go back to (default: the newest retained one before the live release)",
      ),
      Argument.optional,
    ),
    yes: yesFlag,
  },
  Effect.fn("hosting.rollback")(function* (input) {
    let ref = Option.getOrUndefined(input.release);
    if (ref === undefined) {
      const core = yield* loadCore;
      const { org, project, environment } = yield* resolveScope(input);
      const raw = yield* hostingCall(
        (c, api, orgId) =>
          c.listHostingReleases(api, orgId, project.project.id, environment.id, 200),
        org,
      );
      const list = yield* decodeAs(Releases, "releases")(raw);
      const target = core.hostingRollbackTarget(list, Date.now());
      if (!target) {
        return yield* new CliFailure({
          message: `${safe(environment.name)} has no retained release to roll back to (each stays addressable for ${environment.skewWindowHours} h after the next one goes live).`,
        });
      }
      ref = String(target.number);
    }
    yield* releaseAction(
      "rollback",
      { project: input.project, env: input.env, release: ref },
      (target, env) =>
        `Roll ${safe(env.name)} back to #${target.number} (${shortSha(target.commitSha)} ${safe(commitTitle(target.commitMessage, 40))})? Its routes and variables come back too.`,
      input.yes,
      false,
    );
  }),
).pipe(
  Command.withDescription(
    "Flip back to a retained release, routes and variables included (asks unless -y)",
  ),
);

const promote = Command.make(
  "promote",
  { ...scope, release: releaseArg, wait: deployFlags.wait, yes: yesFlag },
  Effect.fn("hosting.promote")(function* (input) {
    if (Option.isNone(input.env) && /^#?\d+$/.test(input.release.trim())) {
      return yield* new CliUsageError({
        message:
          "Which preview? Pass --env <branch> with a release number (production's releases are not promoted), or give the release id.",
      });
    }
    yield* releaseAction(
      "promote",
      input,
      (target, env) =>
        `Deploy production from ${safe(env.name)}'s #${target.number} (${shortSha(target.commitSha)})?`,
      input.yes,
      input.wait,
    );
  }),
).pipe(Command.withDescription("Deploy production from a preview's release (asks unless -y)"));

const canary = Command.make(
  "canary",
  {
    ...scope,
    release: releaseArg,
    percent: Argument.Int("percent").pipe(
      Argument.withDescription("Percent of new sessions it gets, 0-100 (0 ends the split)"),
    ),
  },
  Effect.fn("hosting.canary")(function* (input) {
    if (input.percent < 0 || input.percent > 100) {
      return yield* new CliUsageError({
        message: `The percentage is from 0 to 100, got ${input.percent}.`,
      });
    }
    const session = yield* CliSession;
    const { org, project, environment } = yield* resolveScope(input);
    const found = yield* findRelease(org, project.project.id, environment, input.release);
    const raw = yield* hostingCall(
      (c, api, orgId) =>
        c.setHostingCanary(api, orgId, project.project.id, environment.id, {
          releaseId: found.release.id,
          weight: input.percent,
        }),
      org,
    );
    if (session.output === "json") {
      return yield* Print.json({ org: org.id, project: projectRef(project), environment: raw });
    }
    yield* Print.line(
      input.percent === 0
        ? `${c.green("✓")} The split on ${safe(environment.name)} has ended: every new session goes to the live release.`
        : `${c.green("✓")} #${found.release.number} gets ${input.percent}% of new sessions on ${safe(environment.name)}, sticky by the release cookie.`,
    );
  }),
).pipe(Command.withDescription("Send a share of new sessions to a release (0 ends the split)"));

const revokePins = Command.make(
  "revoke-pins",
  { ...scope, yes: yesFlag },
  Effect.fn("hosting.revokePins")(function* (input) {
    const session = yield* CliSession;
    const { org, project, environment } = yield* resolveScope(input);
    if (
      !(yield* confirmOrRefuse(
        input.yes,
        `Move every pinned browser on ${safe(environment.name)} to the live release and prune the older ones?`,
      ))
    ) {
      return yield* Print.line(c.dim("Cancelled. Nothing was changed."));
    }
    const raw = yield* hostingCall(
      (c, api, orgId) => c.revokeHostingPins(api, orgId, project.project.id, environment.id),
      org,
    );
    if (session.output === "json") {
      return yield* Print.json({ org: org.id, project: projectRef(project), environment: raw });
    }
    yield* Print.line(
      `${c.green("✓")} Every browser on ${safe(environment.name)} now gets the live release; older releases are pruned.`,
    );
  }),
).pipe(
  Command.withDescription(
    "End every pin to older releases at once, for a security fix (asks unless -y)",
  ),
);

// ---------------------------------------------------------------------------
// routes
// ---------------------------------------------------------------------------

const routes = Command.make(
  "routes",
  scope,
  Effect.fn("hosting.routes")(function* (input) {
    const session = yield* CliSession;
    const core = yield* loadCore;
    const { org, project, detail, detailRaw, environment } = yield* resolveScope(input);
    const costsRaw = yield* hostingCall(
      (c, api, orgId) => c.fetchHostingRouteCosts(api, orgId, project.project.id, environment.id),
      org,
    ).pipe(bestEffort(() => null));
    if (session.output === "json") {
      const allRoutes = detailRaw.routes;
      return yield* Print.json({
        org: org.id,
        project: projectRef(project),
        environment: environmentRef(environment),
        routes: allRoutes.filter((r) => r.environmentId === environment.id),
        costs: costsRaw,
      });
    }
    const costs =
      costsRaw === null
        ? null
        : yield* decodeAs(RouteCosts, "route costs")(costsRaw).pipe(bestEffort(() => null));
    const labels = yield* placementLabels(org);
    const envRoutes = detail.routes.filter((r) => r.environmentId === environment.id);
    yield* Print.line(
      `${c.bold(safe(project.project.slug))}/${c.bold(safe(environment.name))} ${c.dim(safe(environment.url))}`,
    );
    yield* Print.line();
    if (envRoutes.length === 0) {
      return yield* Print.line(
        c.dim("No routes yet: every request goes to the project's default service."),
      );
    }
    yield* Print.table(routeRows(core, envRoutes, detail.services, costs, labels), ROUTE_COLUMNS);
    if (costs === null) {
      yield* Print.line();
      yield* Print.line(c.dim("Costs are not available right now."));
    } else {
      yield* Print.line();
      yield* Print.line(
        c.dim("Requests and p95 over the last 30 days; cost/mo at that traffic, in your currency."),
      );
    }
  }),
).pipe(
  Command.withDescription(
    "An environment's routes: placement, weights, traffic and cost per route",
  ),
);

// ---------------------------------------------------------------------------
// logs
// ---------------------------------------------------------------------------

const LEVEL_TINT: Partial<Record<string, (s: string) => string>> = {
  error: c.red,
  warn: c.yellow,
  info: (s) => s,
  debug: c.dim,
};

function logLineText(line: LogLine): string {
  const at = line.at.replace("T", " ").slice(5, 19);
  const level = isUnrecognized(line.level) ? line.level.raw : line.level;
  const tint = LEVEL_TINT[level] ?? c.dim;
  const service = line.serviceName ? `${c.cyan(safe(line.serviceName))} ` : "";
  if (line.request) {
    const r = line.request;
    const status =
      r.status >= 500
        ? c.red(String(r.status))
        : r.status >= 400
          ? c.yellow(String(r.status))
          : c.green(String(r.status));
    return `${c.dim(at)} ${service}${safe(r.method)} ${safe(r.path)} ${status} ${c.dim(`${Math.round(r.durationMs)} ms`)}`;
  }
  return `${c.dim(at)} ${tint(level.padEnd(5))} ${service}${safe(line.message)}`;
}

const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
const LOG_SOURCES = ["request", "app", "build", "deploy"] as const;

/** A flag that takes one of `values`, checked before anything is fetched. */
const oneOf = <const V extends string>(
  flag: string,
  given: Option.Option<string>,
  values: ReadonlyArray<V>,
) =>
  Effect.gen(function* () {
    if (Option.isNone(given)) return undefined;
    const value = values.find((v) => v === given.value);
    if (value !== undefined) return value;
    return yield* new CliUsageError({
      message: `${flag} is one of ${values.join(", ")}; got "${safe(given.value)}".`,
    });
  });

/** `--since 30m|6h|2d`, or an ISO timestamp: the epoch ms lines start from. */
function sinceMs(text: string, now: number): number {
  if (/^\d+[mhdw]$/.test(text)) return now - parseDuration(text);
  const at = Date.parse(text);
  if (!Number.isFinite(at)) {
    throw new Error(`--since takes a span (30m, 6h, 2d) or a timestamp, got "${text}"`);
  }
  return at;
}

const logs = Command.make(
  "logs",
  {
    ...scope,
    service: serviceFlag,
    follow: Flag.Boolean("follow").pipe(
      Flag.withAlias("f"),
      Flag.withDescription("Keep printing lines as they arrive (Ctrl-C stops)"),
      Flag.withDefault(false),
      Flag.withoutNegation,
    ),
    since: Flag.String("since").pipe(
      Flag.withMetavar("30m|6h|2d|time"),
      Flag.withDescription("Only lines from then on (of the newest --limit)"),
      Flag.optional,
    ),
    level: Flag.String("level").pipe(
      Flag.withMetavar("debug|info|warn|error"),
      Flag.withDescription("Only lines at this level"),
      Flag.optional,
    ),
    source: Flag.String("source").pipe(
      Flag.withMetavar("request|app|build|deploy"),
      Flag.withDescription("Only lines from this source"),
      Flag.optional,
    ),
    grep: Flag.String("grep").pipe(
      Flag.withMetavar("text"),
      Flag.withDescription("Only lines containing this text"),
      Flag.optional,
    ),
    limit: positiveInt("limit").pipe(
      Flag.withMetavar("n"),
      Flag.withDescription("How many recent lines (default 200, at most 1000)"),
      Flag.optional,
    ),
  },
  Effect.fn("hosting.logs")(function* (input) {
    const session = yield* CliSession;
    const json = session.output === "json";
    const now = Date.now();
    const since = yield* Option.match(input.since, {
      onNone: () => Effect.succeed<number | null>(null),
      onSome: (text) =>
        Effect.try({
          try: () => sinceMs(text, now),
          catch: (e) => new CliUsageError({ message: (e as Error).message }),
        }),
    });
    const { org, project, detail, environment } = yield* resolveScope(input);
    let serviceId: string | undefined;
    if (Option.isSome(input.service)) {
      const wanted = input.service.value;
      const service = detail.services.find((s) => s.name === wanted || s.id === wanted);
      if (!service) {
        return yield* new CliFailure({
          message: `${safe(project.project.slug)} has no service "${safe(wanted)}". Its services: ${detail.services.map((s) => safe(s.name)).join(", ")}.`,
        });
      }
      serviceId = service.id;
    }
    const level = yield* oneOf("--level", input.level, LOG_LEVELS);
    const source = yield* oneOf("--source", input.source, LOG_SOURCES);
    const filters = {
      ...(serviceId ? { serviceId } : {}),
      ...(level ? { level } : {}),
      ...(source ? { source } : {}),
      ...(Option.isSome(input.grep) ? { q: input.grep.value } : {}),
    };
    const limit = Math.min(
      Option.getOrElse(input.limit, () => 200),
      1000,
    );
    const page = (after: string | undefined) =>
      hostingCall(
        (c, api, orgId) =>
          c.fetchHostingLogs(api, orgId, project.project.id, environment.id, {
            ...filters,
            limit,
            ...(after ? { after } : {}),
          }),
        org,
      );
    const keep = (line: LogLine) => since === null || Date.parse(line.at) >= since;

    const firstRaw = yield* page(undefined);
    const first = yield* decodeAs(LogPage, "logs")(firstRaw);
    const rawLines = firstRaw.lines.filter((_, i) => keep(first.lines[i]!));
    if (json && !input.follow) {
      return yield* Print.json({
        org: org.id,
        project: projectRef(project),
        environment: environmentRef(environment),
        lines: rawLines,
        cursor: first.cursor,
      });
    }
    if (json) for (const line of rawLines) yield* Print.write(`${JSON.stringify(line)}\n`);
    else {
      const shown = first.lines.filter(keep);
      if (shown.length === 0 && !input.follow) yield* Print.line(c.dim("No log lines."));
      for (const line of shown) yield* Print.line(logLineText(line));
    }
    if (!input.follow) return;
    let cursor = first.cursor ?? undefined;
    for (;;) {
      yield* Effect.sleep(pollMs);
      const nextRaw = yield* page(cursor);
      const next = yield* decodeAs(LogPage, "logs")(nextRaw);
      const raws = nextRaw.lines;
      for (const [i, line] of next.lines.entries()) {
        if (json) yield* Print.write(`${JSON.stringify(raws[i])}\n`);
        else yield* Print.line(logLineText(line));
      }
      cursor = next.cursor ?? cursor;
    }
  }),
).pipe(
  Command.withDescription(
    "An environment's logs: requests from the router, app output, build and deploy lines (UTC times)",
  ),
);

// ---------------------------------------------------------------------------
// env
// ---------------------------------------------------------------------------

const scopeText = (
  variable: Pick<Variable, "environmentId" | "serviceId">,
  detail: ProjectDetail,
): { environment: string; service: string } => ({
  environment:
    variable.environmentId === null
      ? c.dim("every")
      : safe(
          detail.environments.find((e) => e.id === variable.environmentId)?.name ??
            variable.environmentId,
        ),
  service:
    variable.serviceId === null
      ? c.dim("every")
      : safe(detail.services.find((s) => s.id === variable.serviceId)?.name ?? variable.serviceId),
});

/** `--service <name>` against the project's services. */
const findService = Effect.fnUntraced(function* (
  detail: ProjectDetail,
  wanted: Option.Option<string>,
) {
  if (Option.isNone(wanted)) return null;
  const service = detail.services.find((s) => s.name === wanted.value || s.id === wanted.value);
  if (service) return service;
  return yield* new CliFailure({
    message: `${safe(detail.project.slug)} has no service "${safe(wanted.value)}". Its services: ${detail.services.map((s) => safe(s.name)).join(", ") || "none"}.`,
  });
});

/** The project and, when `--env` is given, that environment (no default here: no env means every one). */
const resolveVariableScope = Effect.fnUntraced(function* (input: ScopeInput) {
  yield* requireCloud;
  const org = yield* currentOrg;
  const project = yield* resolveProject(Option.getOrUndefined(input.project));
  const { raw, detail } = yield* projectDetail(project.summary.project.id);
  const environment = Option.isSome(input.env)
    ? yield* resolveEnvironment(detail, input.env.value)
    : null;
  return { org, project: project.summary, detail, detailRaw: raw, environment };
});

const envScopeFlags = {
  project: projectFlag,
  env: envFlag.pipe(Flag.withDescription("One environment (default: every environment)")),
  service: serviceFlag,
};

const listVariables = Effect.fn("hosting.env.list")(function* (input: {
  readonly project: Option.Option<string>;
  readonly env: Option.Option<string>;
  readonly service: Option.Option<string>;
}) {
  const session = yield* CliSession;
  const core = yield* loadCore;
  const { org, project, detail, detailRaw, environment } = yield* resolveVariableScope(input);
  const service = yield* findService(detail, input.service);
  const rawVariables = detailRaw.variables;
  // With --env: what a service gets there, the most specific row per name.
  const shown = environment
    ? core.hostingEffectiveVariables(detail.variables, environment.id, service?.id ?? null)
    : detail.variables.filter(
        (v) => service === null || v.serviceId === null || v.serviceId === service.id,
      );
  if (session.output === "json") {
    const ids = new Set(shown.map((v) => v.id));
    return yield* Print.json({
      org: org.id,
      project: projectRef(project),
      environment: environment ? environmentRef(environment) : null,
      variables: rawVariables.filter((v) => ids.has(v.id)),
    });
  }
  yield* Print.line(
    `${c.bold(safe(project.project.slug))}${environment ? `/${c.bold(safe(environment.name))}` : ""} ${c.dim(
      environment
        ? `· what ${service ? safe(service.name) : "every service"} gets there`
        : "· every variable",
    )}`,
  );
  yield* Print.line();
  yield* Print.table(
    [...shown].sort((a, b) => a.name.localeCompare(b.name)),
    [
      { header: "name", value: (v) => c.bold(safe(v.name)) },
      { header: "value", value: (v) => variableValueText(v, detail.databases) },
      { header: "environment", value: (v) => scopeText(v, detail).environment },
      { header: "service", value: (v) => scopeText(v, detail).service },
    ],
  );
  yield* Print.line();
  yield* Print.line(c.dim("Secrets are write-only: their values never come back."));
});

const envList = Command.make("list", envScopeFlags, listVariables).pipe(
  Command.withDescription("Variables (secrets show only whether they are set)"),
);

const envSet = Command.make(
  "set",
  {
    ...envScopeFlags,
    assignment: Argument.String("NAME=value").pipe(
      Argument.withDescription("NAME=value, or NAME alone with --secret or --from-database"),
    ),
    secret: Flag.Boolean("secret").pipe(
      Flag.withDescription(
        "A secret: the value is read from stdin (a pipe, or typed with echo off), never from the command line, and never shown again",
      ),
      Flag.withDefault(false),
      Flag.withoutNegation,
    ),
    fromDatabase: Flag.String("from-database").pipe(
      Flag.withMetavar("name:output"),
      Flag.withDescription("A reference to a database node's output (e.g. db:connectionString)"),
      Flag.optional,
    ),
  },
  Effect.fn("hosting.env.set")(function* (input) {
    const session = yield* CliSession;
    const eq = input.assignment.indexOf("=");
    const name = (eq === -1 ? input.assignment : input.assignment.slice(0, eq)).trim();
    const inline = eq === -1 ? null : input.assignment.slice(eq + 1);
    const kinds = [inline !== null, input.secret, Option.isSome(input.fromDatabase)].filter(
      Boolean,
    );
    if (input.secret && inline !== null) {
      return yield* new CliUsageError({
        message:
          "A secret is never taken from the command line (it would land in your shell history). Give NAME alone with --secret and pipe the value, or type it at the prompt.",
      });
    }
    if (kinds.length !== 1) {
      return yield* new CliUsageError({
        message:
          "Give one value: NAME=value, NAME --secret (value from stdin), or NAME --from-database <name>:<output>.",
      });
    }
    if (!name) return yield* new CliUsageError({ message: "The variable needs a name." });

    const { org, project, detail, environment } = yield* resolveVariableScope(input);
    const service = yield* findService(detail, input.service);

    let value:
      | { kind: "plain"; value: string }
      | { kind: "secret"; value: string }
      | { kind: "database"; databaseId: string; output: string };
    if (Option.isSome(input.fromDatabase)) {
      const ref = input.fromDatabase.value;
      const colon = ref.indexOf(":");
      const dbName = colon === -1 ? ref : ref.slice(0, colon);
      const output = colon === -1 ? "" : ref.slice(colon + 1);
      if (!dbName || !output) {
        return yield* new CliUsageError({
          message: `--from-database takes <name>:<output>, e.g. db:connectionString; got "${safe(ref)}".`,
        });
      }
      const database = detail.databases.find((d) => d.name === dbName || d.id === dbName);
      if (!database) {
        return yield* new CliFailure({
          message: `${safe(project.project.slug)} has no database "${safe(dbName)}". Its databases: ${detail.databases.map((d) => safe(d.name)).join(", ") || "none"}.`,
        });
      }
      value = { kind: "database", databaseId: database.id, output };
    } else if (input.secret) {
      const typed = yield* Effect.promise(() =>
        readSecretFromStdin(`Value for ${name} (input hidden, Enter to finish): `),
      );
      if (typed === null) return yield* new Canceled();
      if (!typed) {
        return yield* new CliUsageError({ message: "No value on stdin. Nothing was set." });
      }
      value = { kind: "secret", value: typed };
    } else {
      value = { kind: "plain", value: inline ?? "" };
    }

    const raw = yield* hostingCall(
      (c, api, orgId) =>
        c.upsertHostingVariable(api, orgId, project.project.id, {
          name,
          environmentId: environment?.id ?? null,
          serviceId: service?.id ?? null,
          value,
        }),
      org,
    );
    if (session.output === "json") {
      return yield* Print.json({ org: org.id, project: projectRef(project), variable: raw });
    }
    const what =
      value.kind === "secret"
        ? " (secret)"
        : value.kind === "database"
          ? ` (from ${safe(input.fromDatabase.pipe(Option.getOrElse(() => "")))})`
          : "";
    yield* Print.line(
      `${c.green("✓")} Set ${c.bold(safe(name))}${what} for ${environment ? safe(environment.name) : "every environment"}, ${service ? safe(service.name) : "every service"}. ${c.dim("It takes effect on the next deploy.")}`,
    );
  }),
).pipe(
  Command.withDescription(
    "Set a variable: NAME=value, NAME --secret (from stdin, never echoed), or NAME --from-database db:output",
  ),
);

const envUnset = Command.make(
  "unset",
  {
    ...envScopeFlags,
    name: Argument.String("NAME").pipe(Argument.withDescription("The variable")),
  },
  Effect.fn("hosting.env.unset")(function* (input) {
    const session = yield* CliSession;
    const { org, project, detail, environment } = yield* resolveVariableScope(input);
    const service = yield* findService(detail, input.service);
    const candidates = detail.variables.filter(
      (v) =>
        v.name === input.name &&
        (environment === null || v.environmentId === environment.id) &&
        (service === null || v.serviceId === service.id),
    );
    const [only] = candidates;
    if (!only) {
      return yield* new CliFailure({
        message: `No variable ${safe(input.name)}${environment ? ` in ${safe(environment.name)}` : ""}${service ? ` for ${safe(service.name)}` : ""}.`,
      });
    }
    if (candidates.length > 1) {
      const scopes = candidates.map((v) => {
        const s = scopeText(v, detail);
        return `  environment ${s.environment}, service ${s.service}`;
      });
      return yield* new CliFailure({
        message: `${safe(input.name)} is set at ${candidates.length} scopes. Pass --env and/or --service for one:\n${scopes.join("\n")}`,
      });
    }
    yield* hostingCall(
      (c, api, orgId) => c.deleteHostingVariable(api, orgId, project.project.id, only.id),
      org,
    );
    if (session.output === "json") {
      return yield* Print.json({
        org: org.id,
        project: projectRef(project),
        removed: { id: only.id, name: only.name },
      });
    }
    yield* Print.line(
      `${c.green("✓")} Removed ${c.bold(safe(only.name))}. ${c.dim("It takes effect on the next deploy.")}`,
    );
  }),
).pipe(Command.withDescription("Remove a variable"));

const env = Command.make("env", envScopeFlags, listVariables).pipe(
  Command.withDescription("Variables: list (bare), set, unset"),
  Command.withSubcommands([envList, envSet, envUnset]),
);

// ---------------------------------------------------------------------------
// run
// ---------------------------------------------------------------------------

/** Run `command` with `env` laid over this process's environment; resolves with its exit status. */
function runLocal(command: ReadonlyArray<string>, env: Record<string, string>): Promise<number> {
  return new Promise((resolvePromise) => {
    const [file, ...args] = command;
    const child = spawn(file!, args, {
      stdio: "inherit",
      env: { ...process.env, ...env },
      windowsHide: true,
    });
    child.on("error", (error) => {
      process.stderr.write(`${c.red(`Could not start ${safe(file)}: ${safe(error.message)}`)}\n`);
      resolvePromise(127);
    });
    child.on("exit", (code, signal) => {
      if (code !== null) return resolvePromise(code);
      const signals: Partial<Record<string, number>> = {
        SIGINT: 2,
        SIGTERM: 15,
        SIGKILL: 9,
        SIGHUP: 1,
      };
      resolvePromise(128 + (signal ? (signals[signal] ?? 1) : 1));
    });
  });
}

const run = Command.make(
  "run",
  {
    ...scope,
    service: serviceFlag.pipe(
      Flag.withDescription(
        "Include that service's own variables (default: what every service gets)",
      ),
    ),
    command: Argument.String("command").pipe(
      Argument.withDescription(
        "The command and its arguments, after -- (hosting run -- npm run dev). Plain variables only: secrets are write-only and never come back, and database references are not resolved here",
      ),
      Argument.variadic(),
    ),
  },
  Effect.fn("hosting.run")(function* (input) {
    if (input.command.length === 0) {
      return yield* new CliUsageError({
        message: "Give the command after --, e.g. infrawrench hosting run -- npm run dev",
      });
    }
    const core = yield* loadCore;
    const { project, detail, environment } = yield* resolveScope(input);
    const service = yield* findService(detail, input.service);
    const effective = core.hostingEffectiveVariables(
      detail.variables,
      environment.id,
      service?.id ?? null,
    );
    const values: Record<string, string> = {};
    const skipped: string[] = [];
    for (const variable of effective) {
      const value = variable.value;
      if (value instanceof Unrecognized) skipped.push(`${variable.name} (${value.raw})`);
      else if (value.kind === "plain") values[variable.name] = value.value;
      else if (value.kind === "secret") skipped.push(`${variable.name} (secret)`);
      else {
        const db = detail.databases.find((d) => d.id === value.databaseId)?.name ?? "database";
        skipped.push(`${variable.name} (${db}:${value.output})`);
      }
    }
    // stderr, so the command's own output stays its own.
    yield* Print.errLine(
      c.dim(
        `${Object.keys(values).length} variable${Object.keys(values).length === 1 ? "" : "s"} from ${safe(project.project.slug)}/${safe(environment.name)}${service ? ` for ${safe(service.name)}` : ""}`,
      ),
    );
    if (skipped.length > 0) {
      yield* Print.errLine(
        c.yellow(
          `! Not set: ${skipped.map(safe).join(", ")}. Secrets are write-only and never come back from the API, and database references are resolved only when a release deploys.`,
        ),
      );
    }
    const status = yield* Effect.promise(() => runLocal(input.command, values));
    if (status !== 0) return yield* new CliExit({ exitCode: status });
  }),
).pipe(
  Command.withDescription(
    "Run a local command with an environment's plain variables (secrets and database references are left out)",
  ),
);

// ---------------------------------------------------------------------------
// config
// ---------------------------------------------------------------------------

const DEFAULT_APP_YML = ".infrawrench/app.yml";

/** `--file`, else `.infrawrench/app.yml` at the top of the checkout (or here). */
const appYmlPath = Effect.fnUntraced(function* (file: Option.Option<string>) {
  if (Option.isSome(file)) return resolve(file.value);
  const checkout = yield* currentCheckout;
  return join(checkout?.root ?? process.cwd(), DEFAULT_APP_YML);
});

const configExport = Command.make(
  "export",
  {
    project: projectFlag,
    file: Flag.String("file").pipe(
      Flag.withAlias("f"),
      Flag.withMetavar("path"),
      Flag.withDescription("Write it here (default: print it)"),
      Flag.optional,
    ),
    out: Flag.String("out").pipe(
      Flag.withMetavar("path"),
      Flag.withDescription("Same as --file"),
      Flag.optional,
    ),
  },
  Effect.fn("hosting.config.export")(function* (input) {
    yield* requireCloud;
    const session = yield* CliSession;
    const org = yield* currentOrg;
    const resolved = yield* resolveProject(Option.getOrUndefined(input.project));
    const yaml = yield* hostingCall(
      (c, api, orgId) => c.exportHostingConfig(api, orgId, resolved.summary.project.id),
      org,
    );
    const target = Option.orElse(input.out, () => input.file);
    if (Option.isNone(target)) return yield* Print.write(yaml.endsWith("\n") ? yaml : `${yaml}\n`);
    const path = resolve(target.value);
    yield* Effect.try({
      try: () => writeFileSync(path, yaml.endsWith("\n") ? yaml : `${yaml}\n`, "utf8"),
      catch: (e) => new CliFailure({ message: `Can't write ${path}: ${(e as Error).message}` }),
    });
    if (session.output === "json") {
      return yield* Print.json({ org: org.id, project: projectRef(resolved.summary), path });
    }
    yield* Print.line(c.dim(`Wrote ${path}`));
  }),
).pipe(Command.withDescription("The project as app.yml (stdout, or --file)"));

const configApply = Command.make(
  "apply",
  {
    project: projectFlag,
    file: Flag.String("file").pipe(
      Flag.withAlias("f"),
      Flag.withMetavar("path"),
      Flag.withDescription(`The file (default: ${DEFAULT_APP_YML} at the top of this checkout)`),
      Flag.optional,
    ),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDescription("Say what would change without changing it"),
      Flag.withDefault(false),
      Flag.withoutNegation,
    ),
  },
  Effect.fn("hosting.config.apply")(function* (input) {
    yield* requireCloud;
    const session = yield* CliSession;
    const org = yield* currentOrg;
    const path = yield* appYmlPath(input.file);
    if (!existsSync(path)) {
      return yield* new CliFailure({
        message: `No ${path}. Write one, export the project's (\`infrawrench hosting config export --file ${DEFAULT_APP_YML}\`) or pass --file.`,
      });
    }
    const yaml = readFileSync(path, "utf8");
    const resolved = yield* resolveProject(Option.getOrUndefined(input.project));
    const raw = yield* hostingCall(
      (c, api, orgId) =>
        c.applyHostingConfig(api, orgId, resolved.summary.project.id, {
          yaml,
          ...(input.dryRun ? { dryRun: true } : {}),
        }),
      org,
    );
    const result = yield* decodeAs(ConfigApplyResult, "config apply")(raw);
    if (session.output === "json") {
      yield* Print.json({
        org: org.id,
        project: projectRef(resolved.summary),
        ...raw,
      });
      if (result.problems.length > 0) return yield* new CliExit({ exitCode: 1 });
      return;
    }
    if (result.problems.length > 0) {
      yield* Print.line(
        c.red(
          `${path} has ${result.problems.length} problem${result.problems.length === 1 ? "" : "s"}; nothing was applied:`,
        ),
      );
      for (const p of result.problems) {
        yield* Print.line(`  ${c.dim(safe(p.path))}  ${safe(p.message)}`);
      }
      return yield* new CliExit({ exitCode: 1 });
    }
    if (result.summary.length === 0) {
      return yield* Print.line(c.dim("Already up to date. Nothing to apply."));
    }
    yield* Print.line(
      result.applied
        ? `${c.green("✓")} Applied to ${safe(resolved.summary.project.slug)}:`
        : `${c.bold("Would change")} ${safe(resolved.summary.project.slug)}:`,
    );
    for (const line of result.summary) yield* Print.line(`  ${safe(line)}`);
    yield* Print.line();
    yield* Print.line(
      c.dim(
        result.applied
          ? "It takes effect on the next deploy."
          : "Nothing was changed. Run it again without --dry-run to apply.",
      ),
    );
  }),
).pipe(
  Command.withDescription("Apply an app.yml to the project (takes effect on the next deploy)"),
);

const config = Command.make("config").pipe(
  Command.withDescription("The project as .infrawrench/app.yml: export, apply"),
  Command.withSubcommands([configExport, configApply]),
);

// ---------------------------------------------------------------------------
// usage
// ---------------------------------------------------------------------------

const usage = Command.make(
  "usage",
  { month: monthFlag },
  Effect.fn("hosting.usage")(function* (input) {
    yield* requireCloud;
    const session = yield* CliSession;
    const core = yield* loadCore;
    const org = yield* currentOrg;
    const month = Option.getOrUndefined(input.month);
    const raw = yield* hostingCall((c, api, orgId) => c.fetchHostingUsage(api, orgId, month), org);
    if (session.output === "json") {
      return yield* Print.json({ org: org.id, ...raw });
    }
    const decoded = yield* decodeAs(Usage, "usage")(raw);
    yield* Print.line(
      `${c.bold(safe(org.displayName))} ${c.dim(`· hosting usage, ${safe(decoded.month)}${month ? "" : " to date"}`)}`,
    );
    yield* Print.line();
    const rows = usageRows(core, decoded);
    yield* Print.table(rows, [
      { header: "meter", value: (r) => r.meter },
      { header: "used", value: (r) => r.used, align: "right" },
      { header: "included", value: (r) => c.dim(r.included), align: "right" },
      { header: "amount", value: (r) => r.amount, align: "right" },
    ]);
    const total = decoded.meters.reduce((sum, m) => sum + m.amount, 0);
    yield* Print.line();
    yield* Print.line(`${c.dim("total")} ${c.bold(formatMoney(total, decoded.currency))}`);
  }),
).pipe(Command.withDescription("This month's hosting usage per meter, priced (--month YYYY-MM)"));

// ---------------------------------------------------------------------------
// The word
// ---------------------------------------------------------------------------

export const hosting = Command.make("hosting", {}, () => listProjects).pipe(
  Command.withDescription(
    "Infrawrench Hosting: projects, deploys, releases, rollback, routes, logs, variables (bare: projects)",
  ),
  Command.withSubcommands([
    projects,
    project,
    deployCommand("deploy"),
    upCommand("up"),
    releases,
    release,
    apply,
    cancel,
    rollback,
    promote,
    canary,
    revokePins,
    routes,
    logs,
    env,
    run,
    config,
    usage,
  ]),
);

/** `infrawrench deploy`: `hosting deploy`. */
export const deploy = deployCommand("deploy");

/** `infrawrench up`: `hosting up`. */
export const up = upCommand("up");
