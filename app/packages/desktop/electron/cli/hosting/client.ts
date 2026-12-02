// How `infrawrench hosting` reaches the cloud: client-core's hosting fetch
// helpers (`client-core/src/hosting/api.ts`, the one place the routes are
// spelled) over the CLI's own session. `CloudApi.json` is the transport, so
// the token, the 401 refresh and the typed failures are the ones every other
// command has: a typed failure is carried through the helper's Promise and
// comes back out as itself. The helper's answer is the server's JSON, which
// `--json` prints as is; the text rendering decodes it with `./wire`.
//
// Also here: which project and environment a command line means.
import { Effect, Result, Schema } from "effect";
import type { CloudFetch } from "@infrawrench/client-core" with { "resolution-mode": "import" };
import { CloudApi, currentOrg, decodeBody, type OrgInfo } from "../effect/cloud-api";
import {
  CliFailure,
  type CloudRequestFailed,
  type EndpointUnavailable,
  type MalformedResponse,
  type NotSignedIn,
} from "../effect/errors";
import { CliSession } from "../effect/session";
import { safe } from "../output";
import { type Core, loadCore } from "./core";
import { currentCheckout } from "./git";
import {
  type Environment,
  ProjectDetail,
  ProjectSummaries,
  type ProjectDetail as ProjectDetailType,
  type ProjectSummary,
} from "./wire";

type CloudCallError = NotSignedIn | CloudRequestFailed | EndpointUnavailable | MalformedResponse;

/** A typed failure on its way through a client-core helper's Promise. */
class Carried extends Error {
  constructor(readonly failure: CloudCallError) {
    super(failure.message);
  }
}

/** A `CloudFetch` over the CLI's session: only `org` is used by the hosting helpers. */
function fetchOver(api: CloudApi["Service"]): CloudFetch {
  const unused = (what: string) => () =>
    Promise.reject(new Error(`${what} is not used by the hosting helpers.`));
  return {
    baseUrl: "",
    org: async <T>(orgId: string, path: string, init?: RequestInit): Promise<T | null> => {
      const result = await Effect.runPromise(Effect.result(api.json(orgId, path, init)));
      if (Result.isFailure(result)) throw new Carried(result.failure);
      return (result.success ?? null) as T | null;
    },
    api: unused("CloudFetch.api"),
    raw: unused("CloudFetch.raw"),
  };
}

type Settled<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly failure: CloudCallError | CliFailure };

/**
 * Run one client-core hosting helper for the `--org` org. A cloud failure is
 * the typed failure it would be anywhere else; a helper's own refusal (a
 * body it expected and did not get) is a `CliFailure` with its sentence.
 */
export const hostingCall = <A>(
  call: (core: Core, api: CloudFetch, orgId: string) => Promise<A>,
  org?: OrgInfo,
) =>
  Effect.gen(function* () {
    const api = yield* CloudApi;
    const core = yield* loadCore;
    const orgId = org?.id ?? (yield* currentOrg).id;
    const fetch = fetchOver(api);
    const settled = yield* Effect.promise((): Promise<Settled<A>> =>
      call(core, fetch, orgId).then(
        (value) => ({ ok: true, value }),
        (error: unknown) => {
          if (error instanceof Carried) return { ok: false, failure: error.failure };
          if (error instanceof Error) {
            return { ok: false, failure: new CliFailure({ message: error.message }) };
          }
          throw error;
        },
      ),
    );
    if (!settled.ok) return yield* settled.failure;
    return settled.value;
  });

/** A helper's answer decoded with `schema`; `what` names it in a malformed-response error. */
export const decodeAs = <A>(schema: Schema.ConstraintDecoder<A>, what: string) =>
  decodeBody(schema, `hosting ${what}`);

/** Hosting lives in the cloud org; a desktop workspace has none of it. */
export const requireCloud = Effect.gen(function* () {
  const session = yield* CliSession;
  if (session.local) {
    return yield* new CliFailure({
      message: "Hosting lives in Infrawrench Cloud. Drop --local.",
    });
  }
});

// ---------------------------------------------------------------------------
// Which project
// ---------------------------------------------------------------------------

/** The project a command line names, with how it was found. */
export interface ResolvedProject {
  readonly summary: ProjectSummary;
  /** `flag`: --project; `checkout`: the origin remote; `only`: the organization's only project. */
  readonly via: "flag" | "checkout" | "only";
}

const projectList = (summaries: ReadonlyArray<ProjectSummary>) =>
  summaries.map((s) => `  ${safe(s.project.slug)}  ${safe(s.project.name)}`).join("\n");

/**
 * `--project <id|slug|name>`; else the project whose repository is this
 * checkout's `origin`; else the organization's only project.
 */
export const resolveProject = Effect.fnUntraced(function* (wanted: string | undefined) {
  const core = yield* loadCore;
  const raw = yield* hostingCall((c, api, orgId) => c.listHostingProjects(api, orgId));
  const summaries = yield* decodeAs(ProjectSummaries, "projects")(raw);
  if (wanted !== undefined) {
    const found = core.matchHostingProject(
      summaries.map((s) => ({ ...s.project, summary: s })),
      wanted,
    );
    if (found.match) return { summary: found.match.summary, via: "flag" } as ResolvedProject;
    return yield* new CliFailure({
      message:
        found.candidates.length > 1
          ? `"${safe(wanted)}" matches ${found.candidates.length} projects: ${found.candidates
              .map((p) => safe(p.slug))
              .join(", ")}. Use the slug.`
          : `No hosting project matches "${safe(wanted)}". Run \`infrawrench hosting projects\` to list them.`,
    });
  }
  const checkout = yield* currentCheckout;
  if (checkout?.repository) {
    const matches = core.hostingProjectsForRepository(
      summaries.map((s) => ({ repository: s.project.repository, summary: s })),
      checkout.repository,
    );
    const [only] = matches;
    if (only && matches.length === 1) {
      return { summary: only.summary, via: "checkout" } as ResolvedProject;
    }
    if (matches.length > 1) {
      return yield* new CliFailure({
        message: `Several projects deploy from ${safe(checkout.repository)}. Pass --project:\n${projectList(matches.map((m) => m.summary))}`,
      });
    }
  }
  const [only] = summaries;
  if (only && summaries.length === 1) return { summary: only, via: "only" } as ResolvedProject;
  if (summaries.length === 0) {
    return yield* new CliFailure({
      message: "No hosting projects in this organization yet. Create one from the Hosting tab.",
    });
  }
  return yield* new CliFailure({
    message: `Which project? Pass --project <slug>${checkout?.repository ? ` (none deploys from ${safe(checkout.repository)})` : ""}:\n${projectList(summaries)}`,
  });
});

/** One project's detail: the raw body (`--json`) and what the text reads. */
export const projectDetail = Effect.fnUntraced(function* (projectId: string) {
  const raw = yield* hostingCall((c, api, orgId) => c.getHostingProject(api, orgId, projectId));
  const detail = yield* decodeAs(ProjectDetail, "project")(raw);
  return { raw, detail };
});

// ---------------------------------------------------------------------------
// Which environment
// ---------------------------------------------------------------------------

const environmentList = (environments: ReadonlyArray<Environment>) =>
  environments
    .map(
      (e) =>
        `  ${safe(e.name)}${e.branch && e.branch !== e.name ? ` (branch ${safe(e.branch)})` : ""}`,
    )
    .join("\n");

/** `--env <id|name|branch>`, else production. */
export const resolveEnvironment = Effect.fnUntraced(function* (
  detail: ProjectDetailType,
  wanted: string | undefined,
) {
  const core = yield* loadCore;
  if (wanted !== undefined) {
    const found = core.matchHostingEnvironment(detail.environments, wanted);
    if (found) return found;
    return yield* new CliFailure({
      message: `${safe(detail.project.slug)} has no environment "${safe(wanted)}". Its environments:\n${environmentList(detail.environments)}`,
    });
  }
  const production =
    detail.environments.find((e) => e.kind === "production") ??
    detail.environments.find((e) => e.branch === detail.project.productionBranch);
  if (production) return production;
  return yield* new CliFailure({
    message: `${safe(detail.project.slug)} has no production environment yet. Push ${safe(detail.project.productionBranch)} to create it, or pass --env.`,
  });
});
