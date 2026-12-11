/**
 * The MCP server's tools: what an agent can do on the forge.
 *
 * Each is a thin wrapper over the forge's own JSON API (`api.ts`): it names
 * the request, makes it with the caller's credential and passes the answer
 * through, so what a tool may do is decided where everything else is
 * (`repoAccess`, the API's gates) and a tool works the day its endpoint does.
 * An endpoint this server does not serve yet answers 503 `not_implemented`,
 * which `expectOk` turns into a tool error that says so.
 *
 * The descriptions are written for the agent that reads them: when to call
 * the tool, what to put in it, and what happens next. They are the
 * instructions an agent gets for taking part in review, so a change of
 * behaviour changes them too.
 *
 * Names are `snake_case`. A tool that changes nothing says so
 * (`readOnlyHint`), one that can change what cannot simply be put back says
 * that (`destructiveHint`: merging, rewriting or deleting a branch), and none
 * reaches outside the forge (`openWorldHint: false`).
 *
 * The forge's own chat agent offers the same list, so a tool stands on its
 * own: it names its repository and branch, reads what it needs through the
 * API, and its description is all a model is told about it.
 */
import { GIT_SECRET_AGENT_RULES, GIT_SECRET_AGENT_SETUP } from "@infrawrench/client-core";
import {
  HTML_PREVIEW_THEME_GUIDE,
  PREVIEW_LIMITS,
  UPLOAD_LIMITS,
  branchPagePath,
  decodeBase64,
  isVisualPath,
  uploadPath,
} from "@infrawrench/git-contract";
import type { Principal } from "../auth/principal";
import { type ApiAnswer, type ApiCall, ToolFailure, type UploadCall, expectOk } from "./api";

export type JsonSchema = Readonly<Record<string, unknown>>;

export interface ToolContext {
  readonly api: ApiCall;
  /** The upload route, in this process; null where the server has none. */
  readonly upload: UploadCall | null;
  readonly principal: Principal;
  /** The site's origin, for links. */
  readonly origin: string;
  /** What the MCP client calls itself, when it said. */
  readonly clientName: string | null;
  /**
   * Told the page (its id, from the API's own answer) that the caller just
   * opened or handed to an agent. A chat gives one, to hear what happens to
   * the page from then on (`chat/events.ts`); an MCP client gives none.
   */
  readonly watch?: (pullRequestId: string) => Promise<void>;
}

export interface ToolDefinition {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly outputSchema: JsonSchema;
  /** Changes nothing on the forge. */
  readonly readOnly: boolean;
  /** Calling it again with the same input changes nothing more. */
  readonly idempotent: boolean;
  /**
   * It can change something that cannot simply be put back: a merge into
   * the base, a branch rewritten or deleted. A client may ask before calling it.
   */
  readonly destructive?: boolean;
  run(input: Readonly<Record<string, unknown>>, cx: ToolContext): Promise<Record<string, unknown>>;
}

// ---------------------------------------------------------------------------
// Inputs every branch tool shares
// ---------------------------------------------------------------------------

const REPOSITORY = {
  type: "string",
  minLength: 3,
  maxLength: 512,
  description:
    "The repository as `owner/name` (for example `acme/infra`). Its clone URL is accepted too.",
} as const;

const BRANCH = {
  type: "string",
  minLength: 1,
  maxLength: 600,
  description:
    "The branch: its short name (`feature/rate-limits`), or the `key` list_my_branches gave (`owner/name:feature/x` for a fork's branch proposed to this repository, `feature/x~2` for an earlier page of a reused name).",
} as const;

const object = (
  properties: Record<string, unknown>,
  required: readonly string[] = [],
): JsonSchema => ({
  type: "object",
  properties,
  required: [...required],
  additionalProperties: false,
});

/** An output: the named properties are promised, and the API's other fields ride along. */
const output = (properties: Record<string, unknown>, required: readonly string[]): JsonSchema => ({
  type: "object",
  properties,
  required: [...required],
});

const string = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

// T3 Code's inputs, which start_work takes too.

const ENVIRONMENT_ID = {
  type: "string",
  minLength: 1,
  description: "The environment's `id`, from list_t3_environments.",
} as const;

const T3_MODEL = object(
  {
    provider_id: { type: "string", minLength: 1, description: "A provider's `id`." },
    model: { type: "string", minLength: 1, description: "One of that provider's models' `id`." },
    reasoning: object(
      {
        option_id: {
          type: "string",
          minLength: 1,
          description: "The model's `reasoning.optionId`.",
        },
        level: { type: "string", minLength: 1, description: "One of its `reasoning.levels`." },
      },
      ["option_id", "level"],
    ),
  },
  ["provider_id", "model"],
);

/** A model chosen with list_t3_models, as `AgentLinkSet.t3Model` takes it. */
const t3ModelOf = (value: unknown): Record<string, unknown> | undefined => {
  if (value === undefined || value === null) return undefined;
  const chosen = record(value);
  const reasoning = chosen["reasoning"] === undefined ? undefined : record(chosen["reasoning"]);
  return {
    providerId: chosen["provider_id"],
    model: chosen["model"],
    ...(reasoning === undefined
      ? {}
      : { reasoning: { optionId: reasoning["option_id"], level: reasoning["level"] } }),
  };
};

const ANY_OBJECT = { type: "object" } as const;
const LIST = { type: "array", items: ANY_OBJECT } as const;

const encode = (segment: string): string => encodeURIComponent(segment);

/** `/api/repos/<owner>/<name>` for `owner/name`, a clone URL or a page's address. */
export const repositoryPath = (value: unknown, origin: string): string => {
  if (typeof value !== "string") throw new ToolFailure("`repository` must be `owner/name`.");
  let text = value.trim();
  for (const prefix of [
    `${origin}/`,
    "https://ombud.io/",
    "https://www.ombud.io/",
    "git@ombud.io:",
    "git@ssh.ombud.io:",
    "ssh://git@ombud.io/",
    "ssh://git@ssh.ombud.io/",
    "https://git.infrawrench.com/",
    "git@git.infrawrench.com:",
    "git@ssh.git.infrawrench.com:",
    "ssh://git@git.infrawrench.com/",
    "ssh://git@ssh.git.infrawrench.com/",
  ]) {
    if (text.startsWith(prefix)) text = text.slice(prefix.length);
  }
  const [owner, name, ...rest] = text.replace(/^\/+/, "").split("/");
  const repo = (name ?? "").replace(/\.git$/, "");
  if (!owner || !repo || (rest.length > 0 && text.endsWith(".git"))) {
    throw new ToolFailure("`repository` must be `owner/name`, for example `acme/infra`.");
  }
  return `/api/repos/${encode(owner)}/${encode(repo)}`;
};

const shortBranch = (value: string): string =>
  value.startsWith("refs/heads/") ? value.slice("refs/heads/".length) : value;

/** A branch's page as a tool reads it: its API path, its key and the page itself. */
interface FoundPage {
  readonly path: string;
  readonly key: string;
  readonly page: Record<string, unknown>;
}

/**
 * The branch page a tool is about, read through `branches.get` (which opens
 * the page of a branch pushed before every branch had one). The bare name
 * is the branch's open page, or its newest, so a merged branch's page can
 * still be read.
 */
const pageOf = async (
  input: Readonly<Record<string, unknown>>,
  repo: string,
  cx: ToolContext,
): Promise<FoundPage> => {
  if (typeof input["branch"] !== "string" || input["branch"] === "") {
    throw new ToolFailure("Give `branch`.");
  }
  const branch = shortBranch(input["branch"]);
  const answer = await cx.api("GET", `${repo}/branches/${encode(branch)}`);
  if (answer.status === 404) {
    throw new ToolFailure(
      `The branch \`${branch}\` has no page: it does not exist, or has no commits of its own yet. Its page opens at its first push; push the branch, or call start_work to make the branch and its page from an ask.`,
    );
  }
  const page = record(expectOk(answer, "Reading the branch"));
  const key = typeof page["key"] === "string" ? page["key"] : branch;
  return { path: `${repo}/branches/${encode(key)}`, key, page };
};

const pick = (source: unknown, keys: readonly string[]): Record<string, unknown> => {
  const from = (typeof source === "object" && source !== null ? source : {}) as Record<
    string,
    unknown
  >;
  return Object.fromEntries(keys.filter((key) => key in from).map((key) => [key, from[key]]));
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** The branch page's address, for a person to open. */
const pageUrl = (origin: string, repo: string, key: string): string => {
  const [owner = "", name = ""] = repo
    .replace(/^\/api\/repos\//, "")
    .split("/")
    .map((segment) => decodeURIComponent(segment));
  return `${origin}${branchPagePath(owner, name, key)}`;
};

// ---------------------------------------------------------------------------
// The tools
// ---------------------------------------------------------------------------

const whoami: ToolDefinition = {
  name: "whoami",
  title: "Who this connection acts as",
  description:
    "Says whose credential this connection uses and what it may do: a person (username, and the token's scopes when it is a token), an organisation's API key, a CI job (one repository, one run), or an agent's token (one repository, one branch: `branch` names it, and the trace, instructions, findings and deployment steps tools work for that branch only). Call it once when you are unsure whether you can write: `can_write` false means recording traces, answering instructions and reporting findings will be refused.",
  inputSchema: object({}),
  outputSchema: output(
    {
      kind: { type: "string", enum: ["user", "api_key", "ci_job", "agent"] },
      username: { type: ["string", "null"] },
      user_id: { type: ["string", "null"] },
      scopes: {
        type: ["array", "null"],
        items: { type: "string" },
        description: "A token's scopes. Null for a credential that has none.",
      },
      can_write: { type: "boolean" },
      repository_id: {
        type: ["string", "null"],
        description: "The one repository a CI job's token is for.",
      },
      ci_run_id: { type: ["string", "null"] },
      branch: {
        type: ["string", "null"],
        description: "The one branch an agent's token is for.",
      },
    },
    ["kind", "can_write"],
  ),
  readOnly: true,
  idempotent: true,
  async run(_input, cx) {
    const principal = cx.principal;
    if (principal.kind === "job" && principal.agentRef != null) {
      return {
        kind: "agent",
        username: null,
        user_id: null,
        scopes: null,
        can_write: true,
        repository_id: principal.repositoryId,
        ci_run_id: null,
        branch: principal.agentRef.replace(/^refs\/heads\//, ""),
      };
    }
    if (principal.kind === "job") {
      return {
        kind: "ci_job",
        username: null,
        user_id: null,
        scopes: null,
        // A job records traces on its run's branch; it writes nothing else through the API.
        can_write: true,
        repository_id: principal.repositoryId,
        ci_run_id: principal.runId,
      };
    }
    if (principal.kind === "api-key") {
      return {
        kind: "api_key",
        username: null,
        user_id: null,
        scopes: [...principal.permissions],
        can_write: principal.permissions.some((permission) =>
          /git:(write|admin)|\*/.test(permission),
        ),
        repository_id: null,
        ci_run_id: null,
      };
    }
    if (principal.kind !== "user") throw new ToolFailure("This connection has no identity.");
    const session = expectOk(await cx.api("GET", "/api/session"), "Reading your account") as {
      user?: { username?: string | null; displayName?: string | null } | null;
    };
    const scopes = principal.scopes === null ? null : [...principal.scopes];
    const username = session.user?.username ?? null;
    return {
      kind: "user",
      username,
      display_name: session.user?.displayName ?? null,
      user_id: principal.userId,
      scopes,
      // A person writes nothing until they have chosen a username.
      can_write: username !== null && (scopes === null || scopes.includes("repo:write")),
      repository_id: null,
      ci_run_id: null,
      ...(username === null
        ? { note: `This account has no username yet. Choose one at ${cx.origin} before writing.` }
        : {}),
    };
  },
};

const listMyBranches: ToolDefinition = {
  name: "list_my_branches",
  title: "Branches waiting on you",
  description:
    "Lists open branches that involve the person this connection acts as and have something they have not looked at: ones they wrote, are assigned, have reviewed, or connected an agent to, longest wait first. Each item names its repository and its `key`, which the other tools take as `branch`. Use it to find the branch you were working on, or to see what needs review.",
  inputSchema: object({
    limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 30." },
    cursor: { type: "string", description: "`nextCursor` of the previous page." },
  }),
  outputSchema: output({ items: LIST, nextCursor: { type: ["string", "null"] } }, ["items"]),
  readOnly: true,
  idempotent: true,
  async run(input, cx) {
    const page = expectOk(
      await cx.api("GET", "/api/review/inbox", {
        query: { limit: input["limit"] as number | undefined, cursor: input["cursor"] as string },
      }),
      "Reading the inbox",
    );
    return record(page);
  },
};

const getBranch: ToolDefinition = {
  name: "get_branch",
  title: "A branch's state",
  description:
    "Reads where a branch stands: its page (title, the branch it merges into, draft or not), its state (`agent_working`, `checks_failing`, `must_fix_open`, `needs_your_review`, `ready_to_merge`, `waiting`, `merged`, `closed`), its versions (one per push, oldest first), how many instructions are waiting for the agent (`openInstructions`), the findings tally, trace entries recorded since the last push, how many deployment steps there are and how many are done (`deploySteps`), how many screenshots, recordings and HTML previews show what the change looks like (`previews`: 0 means nobody has shown it, and add_preview does), and the agent linked to it. Call it before you start on a branch someone else opened, and after a push to see what the reviewers and review agents made of it. When the branch has secret files, `secretFiles` lists them (path, mode, whether you can read them) and `secretRules` says what you must never do with their values.",
  inputSchema: object({ repository: REPOSITORY, branch: BRANCH }, ["repository", "branch"]),
  outputSchema: output(
    {
      url: { type: "string", description: "The branch page, for a person to open." },
      key: { type: "string", description: "What the other tools take as `branch`." },
      page: ANY_OBJECT,
      state: ANY_OBJECT,
      versions: LIST,
      latestVersion: { type: ["integer", "null"] },
      secretFiles: {
        ...LIST,
        description: "The branch's secret files: `{ path, mode, readable }`.",
      },
      secretRules: { ...LIST, description: "What to do, and never do, with secret files' values." },
      secretFilesPending: {
        type: "boolean",
        description:
          "True when the forge was still listing the secret files: call get_branch again in a few seconds to see them.",
      },
    },
    ["url", "key", "page", "state", "versions"],
  ),
  readOnly: true,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const [state, versions] = await Promise.all([
      cx.api("GET", `${found.path}/branch-state`),
      cx.api("GET", `${found.path}/versions`),
    ]);
    const listed = record(expectOk(versions, "Reading the branch's versions"));
    return {
      url: pageUrl(cx.origin, repo, found.key),
      key: found.key,
      page: pick(found.page, [
        "key",
        "title",
        "body",
        "state",
        "draft",
        "readyWhenChecksPass",
        "baseRef",
        "headRef",
        "headOid",
        "author",
        "status",
        "reviewDecision",
        "createdAt",
        "updatedAt",
      ]),
      state: record(expectOk(state, "Reading the branch's state")),
      versions: Array.isArray(listed["versions"]) ? listed["versions"] : [],
      latestVersion: listed["latest"] ?? null,
      ...secretsOf(record(expectOk(state, "Reading the branch's state"))),
    };
  },
};

const getVersionDiff: ToolDefinition = {
  name: "get_version_diff",
  title: "A diff of a version",
  description:
    "Reads a diff of one version of a branch, paged by file. `mode` chooses what is compared: `whole` (the default) is the whole change at that version, base to tip; `step` is what that version changed since the one before it; `since` is everything since `since_version`. `step` and `since` compare each version against its own base, so a rebase alone shows nothing. Give `path` to read one file with all its hunks. Use `step` after a push to check what you actually changed, and `since` to see what happened after a version a reviewer commented on.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      version: {
        type: "integer",
        minimum: 1,
        description: "The version to read. The newest when omitted.",
      },
      mode: { type: "string", enum: ["whole", "step", "since"], description: "Default `whole`." },
      since_version: {
        type: "integer",
        minimum: 1,
        description: "For `mode: since`: the version to compare from.",
      },
      path: { type: "string", description: "Only this file." },
      context: {
        type: "integer",
        minimum: 0,
        maximum: 1000,
        description: "Lines of context. Default 3.",
      },
      limit: { type: "integer", minimum: 1, maximum: 100, description: "Files per page." },
      cursor: { type: "string", description: "`nextCursor` of the previous page." },
    },
    ["repository", "branch"],
  ),
  outputSchema: ANY_OBJECT,
  readOnly: true,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const mode = (input["mode"] as string | undefined) ?? "whole";
    if (mode === "since" && typeof input["since_version"] !== "number") {
      throw new ToolFailure("`mode: since` needs `since_version`.");
    }
    const from = mode === "step" ? "previous" : mode === "since" ? input["since_version"] : "base";
    const version = typeof input["version"] === "number" ? String(input["version"]) : "latest";
    const diff = expectOk(
      await cx.api("GET", `${found.path}/versions/${version}/diff`, {
        query: {
          from: from as string | number,
          path: input["path"] as string | undefined,
          context: input["context"] as number | undefined,
          limit: input["limit"] as number | undefined,
          cursor: input["cursor"] as string | undefined,
        },
      }),
      "Reading the diff",
    );
    return record(diff);
  },
};

const ALT = {
  type: "string",
  minLength: 1,
  maxLength: PREVIEW_LIMITS.altLength,
  description:
    "What it shows, for someone who cannot see it: the screen, its state and what changed (`The settings page with the new Billing tab selected, in dark mode`). Not the file's name.",
} as const;

const CAPTION = {
  type: "string",
  maxLength: PREVIEW_LIMITS.captionLength,
  description: "A line shown under it: `Before`, `After`, the viewport, what to look at.",
} as const;

const PREVIEW_HTML = {
  type: "string",
  minLength: 1,
  maxLength: PREVIEW_LIMITS.htmlBytes,
  description: `A whole HTML document, ${Math.round(PREVIEW_LIMITS.htmlBytes / (1024 * 1024))} MB at most, that stands on its own: its styles, scripts and images inline (\`data:\` addresses for images and fonts). It is drawn in a sandboxed frame with no network and no access to the forge, so a link to a stylesheet, a script, a font or an image anywhere else does not load. Its scripts run only after a reader presses "Run scripts", so make it look right without them. ${HTML_PREVIEW_THEME_GUIDE}`,
} as const;

/** One piece of a `preview` entry as record_trace takes it: a file already uploaded, or a document. */
const PREVIEW_MEDIA = object(
  {
    url: {
      type: "string",
      maxLength: 2048,
      description:
        "An image or a video already uploaded to this repository: the `url` upload_media answered. Exactly one of `url` and `html`.",
    },
    html: PREVIEW_HTML,
    alt: ALT,
    caption: CAPTION,
  },
  ["alt"],
);

/** A `media` array as the API takes it, from what a tool was given. */
const mediaOf = (raw: unknown): Array<Record<string, unknown>> =>
  (Array.isArray(raw) ? raw : []).map((item) => {
    const { url, html, alt, caption } = record(item);
    return {
      ...(typeof url === "string" && url !== "" ? { url } : {}),
      ...(typeof html === "string" && html !== "" ? { html } : {}),
      alt,
      ...(typeof caption === "string" && caption !== "" ? { caption } : {}),
    };
  });

const TRACE_ENTRY = object(
  {
    kind: {
      type: "string",
      enum: ["ask", "step", "decision", "evidence", "doubt", "note", "preview"],
      description:
        "`ask`: what you were asked to do, in the person's words. `step`: something you did. `decision`: a choice between alternatives, and why. `evidence`: something you ran or checked, with what it showed. `doubt`: something you are not sure of, or did not do. `note`: anything else a reviewer should know. `preview`: what the change looks like, with `media` (add_preview uploads and records one in a single call).",
    },
    body: {
      type: "string",
      minLength: 1,
      maxLength: 30000,
      description:
        "Markdown, a few sentences. Say what and why, not how you felt about it. Never put a secret here.",
    },
    anchors: {
      type: "array",
      maxItems: 64,
      description: "The files and lines the entry is about, so it shows beside them in the diff.",
      items: object(
        {
          path: { type: "string", minLength: 1, description: "A path in the repository." },
          start_line: { type: "integer", minimum: 1 },
          end_line: { type: "integer", minimum: 1 },
        },
        ["path"],
      ),
    },
    needs_code: {
      type: "boolean",
      description:
        "Set true only when a reader has to see the code at the anchor to understand this entry (its summary card then shows those lines beside the text; it hangs in the file's diff either way). Leave false for reasoning that stands on its own: most decisions and doubts. Defaults to true when a line is given, false otherwise.",
    },
    evidence: object({
      command: { type: "string", maxLength: 8192, description: "What you ran, as you ran it." },
      exit_code: { type: "integer" },
      output: {
        type: "string",
        maxLength: 65536,
        description:
          "The part of the output that shows the result. An excerpt, not the log: long output is cut to its start and end.",
      },
      ci_run_id: { type: "string", description: "An Infrawrench CI run that is the evidence." },
      url: { type: "string", maxLength: 2048, description: "A link that is the evidence." },
    }),
    media: {
      type: "array",
      minItems: 1,
      maxItems: PREVIEW_LIMITS.mediaPerEntry,
      description:
        "For a `preview` entry only, and required there: what to show in the carousel at the top of the branch page, in order.",
      items: PREVIEW_MEDIA,
    },
  },
  ["kind", "body"],
);

const recordTrace: ToolDefinition = {
  name: "record_trace",
  title: "Record what you did",
  description: [
    "Records your work on a branch so the people who review it can see how it was made. This is the main thing to do with this server: call it as you work, not only at the end.",
    "",
    "Reviewers on ombud.io only see the branch page, never your chat thread: record everything of importance you tell the user (root-cause findings, trade-offs, caveats, verification results, and why you changed or left something alone) as trace entries, not only in your chat reply.",
    "",
    "When to call it:",
    "- At the start, one `ask` entry with what you were asked to do.",
    "- After each meaningful piece of work, a `step` entry (what you changed and why), with `anchors` to the files.",
    "- When you choose between alternatives, a `decision` entry naming what you chose, what you rejected and why.",
    "- Whenever you run tests, a build, a linter or any check, an `evidence` entry with the command, its exit code and the lines of output that show the result. Record failures too.",
    "- When you are unsure, skipped something, or could not verify something, a `doubt` entry. Reviewers read these first: an honest doubt is worth more than a confident summary.",
    "- For any other important conclusion, root-cause breakdown, or caveat you would tell the user in chat, a `note` (or `decision`/`evidence`) entry.",
    "- When the change can be seen (a page, a component, a chart, a terminal's output), a `preview` entry with screenshots, a recording or an HTML document in `media`: it is the first thing a reviewer looks at. add_preview does the upload and the entry in one call.",
    "- Always just before `git push` (or before `mark_revision_done` when finishing without a push), so nothing is left unrecorded.",
    "",
    "How it works: entries wait on the branch and are attached to the version the branch's next push makes, so record first and push after. If you are finishing a revision without pushing any commits (for example after investigating a flaky check or answering an instruction with no code changes), call mark_revision_done so the waiting entries attach to a new version and the branch leaves `agent_working`. Entries recorded after a push belong to the next one. The branch does not have to exist yet. Send several entries in one call, in the order they happened.",
    "",
    "Secrets (tokens, keys, passwords) are masked before anything is stored, but do not rely on it: leave them out. Needs write access to the repository.",
    "",
    "If it fails with `secret_files_pending`, the forge was still listing the branch's secret files, which entries are masked with: nothing was kept, so call it again with the same entries in a minute.",
  ].join("\n"),
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: {
        ...BRANCH,
        description:
          "The branch you are working on, short (`feature/rate-limits`). Not the default branch.",
      },
      entries: { type: "array", minItems: 1, maxItems: 100, items: TRACE_ENTRY },
      agent_name: {
        type: "string",
        maxLength: 200,
        description:
          "What you are called (`Claude Code`, `Codex`). Your client's name when omitted.",
      },
      session: {
        type: "string",
        maxLength: 500,
        description:
          "Your own name or id for this session or thread, so entries from one session group together.",
      },
    },
    ["repository", "branch", "entries"],
  ),
  outputSchema: output(
    {
      recorded: { type: "integer" },
      branch: { type: "string" },
      entries: LIST,
      next: { type: "string" },
    },
    ["recorded", "entries"],
  ),
  readOnly: false,
  idempotent: false,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const entries = (Array.isArray(input["entries"]) ? input["entries"] : []).map((raw) => {
      const entry = record(raw);
      const evidence = entry["evidence"] === undefined ? undefined : record(entry["evidence"]);
      return {
        kind: entry["kind"],
        body: entry["body"],
        ...(typeof entry["needs_code"] === "boolean" ? { needsCode: entry["needs_code"] } : {}),
        ...(Array.isArray(entry["anchors"])
          ? {
              anchors: entry["anchors"].map((anchor) => {
                const { path, start_line, end_line } = record(anchor);
                return {
                  path,
                  ...(start_line === undefined ? {} : { startLine: start_line }),
                  ...(end_line === undefined ? {} : { endLine: end_line }),
                };
              }),
            }
          : {}),
        ...(evidence === undefined
          ? {}
          : {
              evidence: {
                ...(evidence["command"] === undefined ? {} : { command: evidence["command"] }),
                ...(evidence["exit_code"] === undefined ? {} : { exitCode: evidence["exit_code"] }),
                ...(evidence["output"] === undefined ? {} : { output: evidence["output"] }),
                ...(evidence["ci_run_id"] === undefined ? {} : { ciRunId: evidence["ci_run_id"] }),
                ...(evidence["url"] === undefined ? {} : { url: evidence["url"] }),
              },
            }),
        ...(entry["media"] === undefined ? {} : { media: mediaOf(entry["media"]) }),
      };
    });
    const name =
      typeof input["agent_name"] === "string" && input["agent_name"] !== ""
        ? input["agent_name"]
        : (cx.clientName ?? "MCP client");
    const stored = record(
      expectOk(
        await cx.api("POST", `${repo}/traces`, {
          body: {
            branch: shortBranch(String(input["branch"] ?? "")),
            agent: {
              kind: "mcp",
              name: name.slice(0, 200),
              ...(typeof input["session"] === "string" ? { sessionRef: input["session"] } : {}),
            },
            entries,
          },
        }),
        "Recording the trace",
      ),
    );
    const kept = Array.isArray(stored["entries"]) ? stored["entries"] : [];
    return {
      recorded: kept.length,
      branch: shortBranch(String(input["branch"] ?? "")),
      entries: kept,
      next: "These entries wait on the branch. They are attached to the version your next push to it makes, or call mark_revision_done if you are finishing without pushing.",
    };
  },
};

const INSTRUCTION_ID = {
  type: "string",
  minLength: 1,
  description: "The instruction's `id`, from list_instructions.",
} as const;

const listInstructions: ToolDefinition = {
  name: "list_instructions",
  title: "What reviewers sent back to you",
  description:
    "Lists the instructions on a branch: review comments, findings and notes that a reviewer sent to the agent that writes the branch, and the branch's merge conflicts with its base (`source` `conflict`, sent by the forge when a push leaves the branch conflicting: rebase onto the base or merge it in, resolve them, and push with `--force-with-lease` after a rebase), and the checks that failed on the branch's head (`source` `ci_failure`, sent by the forge once they have settled: fix the branch and push, or, when the failure is not the branch's, such as a flaky test or an outage, change nothing, record a `decision` with the root cause and `evidence`, mark it answered, and call mark_revision_done so the revision finishes without a push). Call it when you pick a branch up, and after each push, to see what you have been asked to change. By default it lists what is still to do (`queued` and `delivered`). For each one you take on, call mark_instruction_delivered so the reviewer sees you have it, do the work, record it with record_trace, and call mark_instruction_answered before you push (or before mark_revision_done when not pushing).",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      status: {
        type: "string",
        enum: ["open", "queued", "delivered", "answered", "dismissed", "all"],
        description: "Default `open`: queued and delivered.",
      },
    },
    ["repository", "branch"],
  ),
  outputSchema: output({ branch: { type: "string" }, instructions: LIST }, ["instructions"]),
  readOnly: true,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const status = (input["status"] as string | undefined) ?? "open";
    const listed = record(
      expectOk(
        await cx.api("GET", `${found.path}/instructions`, {
          query: { status: status === "open" || status === "all" ? undefined : status },
        }),
        "Reading the instructions",
      ),
    );
    const all = Array.isArray(listed["instructions"]) ? listed["instructions"] : [];
    return {
      branch: found.key,
      instructions:
        status === "open"
          ? all.filter((item) => ["queued", "delivered"].includes(String(record(item)["status"])))
          : all,
    };
  },
};

const markInstructionDelivered: ToolDefinition = {
  name: "mark_instruction_delivered",
  title: "Say you have an instruction",
  description:
    "Marks an instruction as delivered: it has reached you and you are going to act on it. Call it once for each instruction from list_instructions that you take on, before you start the work. The reviewer then sees the branch as `agent_working` instead of waiting.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      instruction_id: INSTRUCTION_ID,
    },
    ["repository", "branch", "instruction_id"],
  ),
  outputSchema: output({ instruction: ANY_OBJECT }, ["instruction"]),
  readOnly: false,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const id = encode(String(input["instruction_id"]));
    return {
      instruction: record(
        expectOk(
          await cx.api("PUT", `${found.path}/instructions/${id}/delivered`, {
            body: { via: "mcp" },
          }),
          "Marking the instruction delivered",
        ),
      ),
    };
  },
};

const markInstructionAnswered: ToolDefinition = {
  name: "mark_instruction_answered",
  title: "Say which version answers an instruction",
  description:
    "Marks an instruction as answered by a version of the branch. Call it when the work an instruction asked for is done and committed, just before you push: leave `version` out and it is tied to the version your next push makes. Give `version` only when a version already pushed is the answer. If you decided not to push any commits (for example a flaky check or a question answered without code changes), record your full reasoning and evidence with record_trace, call mark_instruction_answered without `version`, and then call mark_revision_done so the waiting traces and answered instruction settle on a new version and the branch leaves `agent_working`.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      instruction_id: INSTRUCTION_ID,
      version: {
        type: "integer",
        minimum: 1,
        description: "The version that answers it. Omitted: the next version pushed or finished.",
      },
    },
    ["repository", "branch", "instruction_id"],
  ),
  outputSchema: output({ instruction: ANY_OBJECT, next: { type: "string" } }, ["instruction"]),
  readOnly: false,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const id = encode(String(input["instruction_id"]));
    const instruction = record(
      expectOk(
        await cx.api("PUT", `${found.path}/instructions/${id}/answered`, {
          body: typeof input["version"] === "number" ? { version: input["version"] } : {},
        }),
        "Marking the instruction answered",
      ),
    );
    return {
      instruction,
      ...(instruction["answeredInVersion"] === null
        ? {
            next: "This instruction waits for the next version. Push your commits to attach it to the new version, or call mark_revision_done if you are finishing without pushing.",
          }
        : {}),
    };
  },
};

const markRevisionDone: ToolDefinition = {
  name: "mark_revision_done",
  title: "Finish a revision without pushing",
  description: [
    "Marks the current revision as done without pushing any Git commits.",
    "",
    "Call this when you recorded trace entries (and/or marked instructions answered) and have no code changes to push: for example, after investigating a failing CI check that was not caused by this branch, explaining why you left a review comment unchanged, or recording follow-up verification notes.",
    "",
    "It records a new version at the branch's current commit, attaches all waiting trace entries and answered instructions to that version, carries open findings forward, and takes the branch out of `agent_working` so reviewers see your notes instead of an endless in-progress spinner. Refused when nothing is waiting for a version (record a trace or mark an instruction answered first).",
  ].join("\n"),
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      agent_name: {
        type: "string",
        maxLength: 200,
        description:
          "What you are called (`Claude Code`, `Codex`). Your client's name when omitted.",
      },
      session: {
        type: "string",
        maxLength: 500,
        description: "Your own name or id for this session or thread, as in record_trace.",
      },
    },
    ["repository", "branch"],
  ),
  outputSchema: output(
    {
      version: ANY_OBJECT,
      settledTraces: { type: "integer" },
      settledInstructions: { type: "integer" },
      remainingOpenInstructions: { type: "integer" },
      next: { type: "string" },
    },
    ["version", "settledTraces", "settledInstructions", "remainingOpenInstructions"],
  ),
  readOnly: false,
  idempotent: false,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const name = string(input["agent_name"]) ?? cx.clientName;
    const completed = record(
      expectOk(
        await cx.api("POST", `${found.path}/versions/complete`, {
          body:
            name !== null
              ? {
                  agent: {
                    kind: "mcp",
                    name: name.slice(0, 200),
                    ...(typeof input["session"] === "string"
                      ? { sessionRef: input["session"] }
                      : {}),
                  },
                }
              : {},
        }),
        "Finishing the revision",
      ),
    );
    const version = record(completed["version"]);
    const remaining = Number(completed["remainingOpenInstructions"] ?? 0);
    return {
      ...completed,
      next:
        remaining > 0
          ? `Recorded v${String(version["number"] ?? "")} without a push. ${remaining} instruction${remaining === 1 ? " is" : "s are"} still open on this branch.`
          : `Recorded v${String(version["number"] ?? "")} without a push. Waiting trace entries and answered instructions are now attached.`,
    };
  },
};

const STEP_ID = {
  type: "string",
  minLength: 1,
  description: "The step's `id`, from list_deploy_steps or add_deploy_steps.",
} as const;

const STEP_BODY = {
  type: "string",
  minLength: 1,
  maxLength: 8192,
  description:
    "Markdown: one thing to do, in the imperative, with the exact command or the place to do it, for example: Run `pnpm db:migrate` against production. Name a secret by where it lives and its key, never by its value.",
} as const;

const listDeploySteps: ToolDefinition = {
  name: "list_deploy_steps",
  title: "What has to be done by hand before merging",
  description:
    "Lists a branch's deployment steps: the things a person has to do by hand before the branch is merged (run a migration, set a variable, apply a plan), shown at the top of its page, in order, with `done` true for the ones the person has ticked off. Call it before add_deploy_steps so you do not add a step twice, and when you pick a branch up.",
  inputSchema: object({ repository: REPOSITORY, branch: BRANCH }, ["repository", "branch"]),
  outputSchema: output({ branch: { type: "string" }, steps: LIST }, ["steps"]),
  readOnly: true,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const listed = record(
      expectOk(await cx.api("GET", `${found.path}/deploy-steps`), "Reading the deployment steps"),
    );
    return { branch: found.key, steps: Array.isArray(listed["steps"]) ? listed["steps"] : [] };
  },
};

const addDeploySteps: ToolDefinition = {
  name: "add_deploy_steps",
  title: "Say what has to be done by hand before merging",
  description: [
    "Adds deployment steps to a branch: things a person has to do by hand before (or as) the branch is merged, which nothing in the branch does by itself. They are shown at the top of the branch page as a checklist the person ticks off, so they are not lost in the trace.",
    "",
    "Add one when your change needs, for example: a database migration run, an environment variable or secret set, `terraform apply` in a root CI does not apply, a feature flag turned on, a DNS record, a webhook registered, a service restarted, or something deployed before something else. Not for what CI or the merge already does, and not for review notes: those are trace entries.",
    "",
    "One step per action, in the order they are to be done. Steps are added after the ones already there and belong to the branch, not to a version: call list_deploy_steps first so you do not repeat one, use update_deploy_step to reword one that changed, and remove_deploy_step when your work no longer needs it. You cannot tick a step off: the person does that. Never put a secret's value in a step. Needs write access to the repository.",
  ].join("\n"),
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      steps: { type: "array", minItems: 1, maxItems: 20, items: STEP_BODY },
      agent_name: {
        type: "string",
        maxLength: 200,
        description:
          "What you are called (`Claude Code`, `Codex`). Your client's name when omitted.",
      },
      session: {
        type: "string",
        maxLength: 500,
        description: "Your own name or id for this session or thread.",
      },
    },
    ["repository", "branch", "steps"],
  ),
  outputSchema: output({ url: { type: "string" }, steps: LIST }, ["url", "steps"]),
  readOnly: false,
  idempotent: false,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const name = string(input["agent_name"]) ?? cx.clientName ?? "MCP client";
    const listed = record(
      expectOk(
        await cx.api("POST", `${found.path}/deploy-steps`, {
          body: {
            steps: (Array.isArray(input["steps"]) ? input["steps"] : []).map((body) => ({ body })),
            agent: {
              kind: "mcp",
              name: name.slice(0, 200),
              ...(typeof input["session"] === "string" ? { sessionRef: input["session"] } : {}),
            },
          },
        }),
        "Adding the deployment steps",
      ),
    );
    return {
      url: pageUrl(cx.origin, repo, found.key),
      steps: Array.isArray(listed["steps"]) ? listed["steps"] : [],
    };
  },
};

const updateDeployStep: ToolDefinition = {
  name: "update_deploy_step",
  title: "Reword a deployment step",
  description:
    "Rewords one of a branch's deployment steps when what has to be done changed (a renamed variable, a different command). Agents reword only the steps an agent added. A step the person had ticked off is no longer ticked once it says something else. A person can also tick a step off with `done`; an agent cannot.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      step_id: STEP_ID,
      body: STEP_BODY,
      done: { type: "boolean", description: "Ticked off, or not. A person's to say." },
    },
    ["repository", "branch", "step_id"],
  ),
  outputSchema: output({ step: ANY_OBJECT }, ["step"]),
  readOnly: false,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const id = encode(String(input["step_id"]));
    return {
      step: record(
        expectOk(
          await cx.api("PATCH", `${found.path}/deploy-steps/${id}`, {
            body: {
              ...(typeof input["body"] === "string" ? { body: input["body"] } : {}),
              ...(typeof input["done"] === "boolean" ? { done: input["done"] } : {}),
            },
          }),
          "Updating the deployment step",
        ),
      ),
    };
  },
};

const removeDeployStep: ToolDefinition = {
  name: "remove_deploy_step",
  title: "Remove a deployment step",
  description:
    "Removes one of a branch's deployment steps that is no longer needed, because the work changed or the branch now does it by itself. Agents remove only the steps an agent added.",
  inputSchema: object({ repository: REPOSITORY, branch: BRANCH, step_id: STEP_ID }, [
    "repository",
    "branch",
    "step_id",
  ]),
  outputSchema: output({ removed: { type: "boolean" } }, ["removed"]),
  readOnly: false,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const id = encode(String(input["step_id"]));
    expectOk(
      await cx.api("DELETE", `${found.path}/deploy-steps/${id}`),
      "Removing the deployment step",
    );
    return { removed: true };
  },
};

const markReadyWhenChecksPass: ToolDefinition = {
  name: "mark_ready_when_checks_pass",
  title: "Leave draft once the checks pass",
  description:
    "Asks that the branch's page, a draft, be marked ready for review by itself as soon as its tests are green: every check reported on its head has succeeded, and every check the base branch requires has reported success. Call it when your work is done, after your last push, instead of coming back to mark it ready. If the checks have already passed, it is marked ready now; a check that fails keeps it a draft and the request waits for your next push. A person who marks the page a draft or ready by hand cancels it, and `enabled: false` withdraws it. It never merges anything. `page.readyWhenChecksPass` in the answer says whether it is still waiting; `page.draft` false means it is already ready for review.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      enabled: {
        type: "boolean",
        description: "False withdraws the request. True when omitted.",
      },
    },
    ["repository", "branch"],
  ),
  outputSchema: output(
    {
      url: { type: "string" },
      page: ANY_OBJECT,
      preview: {
        type: "string",
        description:
          "Present when the branch changes files people see the result of and shows no preview: what to do about it before a reviewer opens the page.",
      },
    },
    ["url", "page"],
  ),
  readOnly: false,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const nudge = input["enabled"] === false ? null : await previewNudge(cx, repo, found);
    const page = record(
      expectOk(
        await cx.api("PUT", `${found.path}/ready-when-checks-pass`, {
          body: { enabled: input["enabled"] !== false },
        }),
        "Asking for the page to be marked ready once its checks pass",
      ),
    );
    return {
      url: pageUrl(cx.origin, repo, found.key),
      page: pick(page, [
        "key",
        "title",
        "state",
        "draft",
        "readyWhenChecksPass",
        "headOid",
        "status",
      ]),
      ...(nudge === null ? {} : { preview: nudge }),
    };
  },
};

const listFindings: ToolDefinition = {
  name: "list_findings",
  title: "What review agents found",
  description:
    "Lists what review agents and CI jobs found on a branch, in file then line order, with a tally. Each finding has a severity (`must_fix` holds the merge until it is fixed, dismissed or overridden; `should_fix`; `note`), a title and body, the file and lines, and its evidence. Call it after a push to see what to fix: fix `must_fix` findings, or say why not in a `doubt` or `decision` trace entry. A finding is marked fixed by the reviewer's next run, not by you: one whose reviewer is `ci:<pipeline>/<job>` came from that Infrawrench CI job's note commands, and is fixed when the job next passes without printing it.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      status: {
        type: "string",
        enum: ["open", "fixed", "dismissed"],
        description: "All when omitted.",
      },
      version: { type: "integer", minimum: 1, description: "Only findings seen on this version." },
    },
    ["repository", "branch"],
  ),
  outputSchema: output({ branch: { type: "string" }, findings: LIST, tally: ANY_OBJECT }, [
    "findings",
  ]),
  readOnly: true,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const listed = record(
      expectOk(
        await cx.api("GET", `${found.path}/findings`, {
          query: {
            status: input["status"] as string | undefined,
            version: input["version"] as number | undefined,
          },
        }),
        "Reading the findings",
      ),
    );
    return {
      branch: found.key,
      findings: Array.isArray(listed["findings"]) ? listed["findings"] : [],
      tally: record(listed["tally"]),
    };
  },
};

const reportFinding: ToolDefinition = {
  name: "report_finding",
  title: "Report review findings",
  description:
    "Reports what you found reviewing a version of a branch. For an agent that reviews work, not the one that wrote it. A check that already runs as an Infrawrench CI job does not need this tool: the job prints note commands (`::must-fix file=...,line=...::message`) and its findings appear under the job's name. Read the change first (get_branch, get_version_diff), then report one finding per problem: a `severity` (`must_fix` only for what must not merge: a bug, a security problem, something the ask said to do and the change does not; `should_fix` for what ought to change; `note` for the rest), a short `title`, a `body` saying what is wrong and what would fix it, the `path` and lines, and `evidence` (the code, a command you ran and its output, a failing test). Set `complete: true` when this is everything you find on the version: your earlier findings that are not in the list are then marked fixed. A finding with the same `fingerprint` as one already known updates it, and one a person dismissed stays dismissed. Needs write access.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      reviewer: {
        type: "string",
        minLength: 1,
        maxLength: 64,
        description:
          "A name of your own for the reviewer you are (`claude-review`, `semgrep`). Findings are grouped by it, and `complete` answers for this name alone. Not `general`, `security`, `tests`, `terraform` or `intent`, which are the forge's own reviewers, and not a name starting `ci:`, which is Infrawrench CI's: both are refused.",
      },
      version: {
        type: "integer",
        minimum: 1,
        description: "The version you reviewed. The newest when omitted.",
      },
      complete: {
        type: "boolean",
        description: "This list is everything this reviewer finds on the version.",
      },
      findings: {
        type: "array",
        maxItems: 200,
        items: object(
          {
            severity: { type: "string", enum: ["must_fix", "should_fix", "note"] },
            title: { type: "string", minLength: 1, maxLength: 256 },
            body: {
              type: "string",
              description: "Markdown: what is wrong, and what would fix it.",
            },
            path: {
              type: "string",
              description: "Omit for a finding about the change as a whole.",
            },
            side: {
              type: "string",
              enum: ["LEFT", "RIGHT"],
              description:
                "`RIGHT` (default): lines of the new file. `LEFT`: lines the change removed.",
            },
            start_line: { type: "integer", minimum: 1 },
            end_line: { type: "integer", minimum: 1 },
            needs_code: {
              type: "boolean",
              description:
                "Set true only when a reader has to see the code at `path` and its lines to understand this finding (its summary card then shows those lines beside the text; it hangs in the file's diff either way). Leave false for a finding that stands on its own. Defaults to true when a line is given, false otherwise.",
            },
            evidence: {
              type: "array",
              maxItems: 32,
              items: object(
                {
                  kind: {
                    type: "string",
                    description: "`code`, `command`, `test`, `ci` or `reference`.",
                  },
                  text: { type: "string", maxLength: 65536 },
                  url: { type: "string", maxLength: 2048 },
                },
                ["kind", "text"],
              ),
            },
            fingerprint: {
              type: "string",
              maxLength: 200,
              description:
                "Stable for the same finding across versions. Derived from the reviewer, path and title when omitted.",
            },
          },
          ["severity", "title"],
        ),
      },
    },
    ["repository", "branch", "reviewer", "findings"],
  ),
  outputSchema: output({ branch: { type: "string" }, findings: LIST }, ["findings"]),
  readOnly: false,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const findings = (Array.isArray(input["findings"]) ? input["findings"] : []).map((raw) => {
      const { start_line, end_line, needs_code, ...rest } = record(raw);
      return {
        ...rest,
        ...(typeof needs_code === "boolean" ? { needsCode: needs_code } : {}),
        ...(start_line === undefined ? {} : { startLine: start_line }),
        ...(end_line === undefined ? {} : { endLine: end_line }),
      };
    });
    const stored = record(
      expectOk(
        await cx.api("POST", `${found.path}/findings`, {
          body: {
            reviewerKind: input["reviewer"],
            ...(typeof input["version"] === "number" ? { version: input["version"] } : {}),
            ...(typeof input["complete"] === "boolean" ? { complete: input["complete"] } : {}),
            findings,
          },
        }),
        "Reporting the findings",
      ),
    );
    return {
      branch: found.key,
      findings: Array.isArray(stored["findings"]) ? stored["findings"] : [],
    };
  },
};

const startWork: ToolDefinition = {
  name: "start_work",
  title: "Start work from an ask",
  description:
    "Creates a new branch and its page (a draft whose description is the ask) before any code exists, so the person who asked can watch the work from the first push. Call it when you are given a task in a repository and no branch exists for it yet. When the task is one of the repository's open issues, pass its number as `issue`: the page takes the issue's title and description and ends with `Closes #<issue>.`, so merging it closes the issue. Then fetch, check the branch out (`git fetch origin && git switch <branch>`), record the ask with record_trace, work, and push. If the branch already exists, skip this: the page is opened at its first push. Needs a person's credential with write access; a CI job cannot start work. To have the work done by a T3 Code thread on one of the person's machines instead of by you, give `t3_environment_id` (list_t3_environments) and, optionally, `t3_model` (list_t3_models): the forge starts the thread with the ask as its task, and you do not check the branch out. When the repository has secret files, the answer lists them in `secretFiles` with `secretRules`: set up the checkout's filter as `next` says, and never put a value from them into anything you write to the forge.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      ask: {
        type: "string",
        minLength: 1,
        description:
          "What is being asked for, in the person's words. Markdown. It becomes the page's description. Required unless `issue` is given; with one, it replaces the issue's description.",
      },
      issue: {
        type: "integer",
        minimum: 1,
        description:
          "The number of an open issue in this repository that the work is for. The page's title and description come from it unless `title` and `ask` are given.",
      },
      title: {
        type: "string",
        minLength: 1,
        maxLength: 256,
        description: "The issue's title, or the ask's first line, when omitted.",
      },
      branch: {
        type: "string",
        minLength: 1,
        maxLength: 255,
        description: "The new branch's name. Made from the title when omitted.",
      },
      base: {
        type: "string",
        description: "The branch to start from. The default branch when omitted.",
      },
      agent_name: {
        type: "string",
        maxLength: 200,
        description: "What you are called. Your client's name when omitted.",
      },
      session: {
        type: "string",
        maxLength: 500,
        description: "Your own id for this session or thread.",
      },
      t3_environment_id: {
        ...ENVIRONMENT_ID,
        description:
          "A T3 Code environment of the person's (list_t3_environments): a new thread there does the work, not you.",
      },
      t3_model: {
        ...T3_MODEL,
        description:
          "With `t3_environment_id`: the model the thread runs (list_t3_models). The project's default when omitted.",
      },
    },
    ["repository"],
  ),
  outputSchema: output(
    {
      branch: { type: "string" },
      key: {
        type: "string",
        description: "The page's key: what the other tools take as `branch`.",
      },
      url: { type: "string", description: "The branch page, for a person to open." },
      page: ANY_OBJECT,
      next: { type: "string" },
      secretFiles: LIST,
      secretRules: LIST,
      secretFilesPending: {
        type: "boolean",
        description:
          "True when the forge was still listing the secret files: call get_branch again in a few seconds to see them.",
      },
    },
    ["branch", "key", "url"],
  ),
  readOnly: false,
  idempotent: false,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const name =
      typeof input["agent_name"] === "string" && input["agent_name"] !== ""
        ? input["agent_name"]
        : (cx.clientName ?? "MCP client");
    const environmentId = string(input["t3_environment_id"]);
    if (environmentId === undefined && input["t3_model"] !== undefined) {
      throw new ToolFailure("`t3_model` needs `t3_environment_id`.");
    }
    const model = t3ModelOf(input["t3_model"]);
    const agent =
      environmentId === undefined
        ? {
            kind: "mcp",
            displayName: name.slice(0, 200),
            ...(typeof input["session"] === "string"
              ? { externalRefs: { session: input["session"] } }
              : {}),
          }
        : {
            kind: "t3",
            displayName: (string(input["agent_name"]) ?? "T3 Code").slice(0, 200),
            t3EnvironmentId: environmentId,
            ...(model === undefined ? {} : { t3Model: model }),
          };
    const started = record(
      expectOk(
        await cx.api("POST", `${repo}/work`, {
          body: {
            ...(typeof input["ask"] === "string" ? { ask: input["ask"] } : {}),
            ...(typeof input["issue"] === "number" ? { issue: input["issue"] } : {}),
            ...(typeof input["title"] === "string" ? { title: input["title"] } : {}),
            ...(typeof input["branch"] === "string" ? { branch: input["branch"] } : {}),
            ...(typeof input["base"] === "string" ? { base: input["base"] } : {}),
            agent,
          },
        }),
        "Starting work",
      ),
    );
    const page = record(started["page"]);
    if (typeof page["id"] === "string") await cx.watch?.(page["id"]);
    const branch = String(started["branch"] ?? "");
    const key = typeof page["key"] === "string" ? page["key"] : branch;
    return {
      branch,
      key,
      url: pageUrl(cx.origin, repo, key),
      page: pick(page, ["key", "title", "state", "draft", "baseRef", "headRef", "createdAt"]),
      agent: started["agent"] ?? null,
      next:
        environmentId !== undefined
          ? "A T3 Code thread is starting on that machine with the ask as its task, and does the work. Call get_branch in a minute to see its threadId, or the launchError if it could not start."
          : `Run \`git fetch origin && git switch ${branch}\`, record the ask with record_trace, then work and push.` +
            (Array.isArray(started["secretFiles"]) && started["secretFiles"].length > 0
              ? ` ${GIT_SECRET_AGENT_SETUP}`
              : started["secretFilesPending"] === true
                ? " The forge was still listing the repository's secret files: call get_branch before you start to see whether it has any."
                : ""),
      ...secretsOf(started),
    };
  },
};

/** The most a file sent to `upload_media` may be: its base64 has to fit in one MCP message. */
export const MCP_UPLOAD_MAX_BYTES = 3 * 1024 * 1024;

const uploadMedia: ToolDefinition = {
  name: "upload_media",
  title: "Upload an image or a video",
  description: `Uploads a screenshot, an image or a short video to a repository and answers the Markdown that shows it (\`markdown\`). Put that Markdown in what you write next: a trace entry's body (record_trace), a finding (report_finding), the ask (start_work). It shows inline on the branch page; a video plays there. To put pictures in the carousel at the top of the page instead, which is where a change's own screenshots belong, call add_preview (it uploads too). Use this one when a picture says what text cannot: the page before and after a UI change, a failing test's screenshot, a recording of a bug. PNG, JPEG, GIF, WebP and AVIF images and MP4, WebM and QuickTime videos are taken, judged by their bytes. Send the file as base64, ${Math.floor(MCP_UPLOAD_MAX_BYTES / (1024 * 1024))} MB at most here; for a larger file (a video up to ${Math.round(UPLOAD_LIMITS.videoBytes / (1024 * 1024))} MB, an image up to ${Math.round(UPLOAD_LIMITS.imageBytes / (1024 * 1024))} MB) post the bytes yourself with the same credential: \`curl -fsS --data-binary @file.mp4 -H "Authorization: Bearer <token>" "https://ombud.io/<owner>/<name>/uploads?name=file.mp4"\`, which answers the same JSON. The file is as private as the repository: only those who can read it can see it.`,
  inputSchema: object(
    {
      repository: REPOSITORY,
      content_base64: {
        type: "string",
        minLength: 4,
        description: "The file's bytes, base64 (standard alphabet, padded).",
      },
      name: {
        type: "string",
        maxLength: 255,
        description:
          "The file's name (\`login-page.png\`). Its name without the extension becomes the alt text.",
      },
    },
    ["repository", "content_base64"],
  ),
  outputSchema: output(
    {
      markdown: {
        type: "string",
        description: "What to put in your text to show the file: \`![alt](url)\`.",
      },
      url: { type: "string", description: "The file's path on the forge." },
      absoluteUrl: { type: "string" },
      kind: { type: "string", enum: ["image", "video"] },
      type: { type: "string" },
      size: { type: "number" },
    },
    ["markdown", "url"],
  ),
  readOnly: false,
  idempotent: false,
  async run(input, cx) {
    if (cx.upload === null) {
      throw new ToolFailure(
        "Uploading: this part of the forge is not available on this server yet. Nothing was changed. Carry on without it.",
      );
    }
    const repo = repositoryPath(input["repository"], cx.origin);
    const text = typeof input["content_base64"] === "string" ? input["content_base64"] : "";
    const bytes = decodeBase64(text.replace(/\s+/g, ""));
    if (bytes === null || bytes.byteLength === 0) {
      throw new ToolFailure("`content_base64` is not valid base64.");
    }
    if (bytes.byteLength > MCP_UPLOAD_MAX_BYTES) {
      throw new ToolFailure(
        `The file is over ${Math.floor(MCP_UPLOAD_MAX_BYTES / (1024 * 1024))} MB, the most this tool takes. Post it to the upload route with curl instead, as this tool's description shows.`,
      );
    }
    const [owner = "", name = ""] = repo
      .replace(/^\/api\/repos\//, "")
      .split("/")
      .map((segment) => decodeURIComponent(segment));
    const answer = await cx.upload(
      uploadPath(owner, name),
      bytes,
      typeof input["name"] === "string" && input["name"] !== "" ? input["name"] : null,
    );
    if (answer.status === 413 || answer.status === 415) {
      const error = record(answer.body)["error"];
      throw new ToolFailure(`Uploading: ${typeof error === "string" ? error : "refused"}.`);
    }
    return pick(expectOk(answer, "Uploading"), [
      "markdown",
      "url",
      "absoluteUrl",
      "kind",
      "type",
      "size",
    ]);
  },
};

/** What add_preview takes at once: each file is base64 inside one MCP message. */
const ADD_PREVIEW_MAX_ITEMS = PREVIEW_LIMITS.mediaPerEntry;

const addPreview: ToolDefinition = {
  name: "add_preview",
  title: "Show what the change looks like",
  description: [
    "Puts screenshots, short recordings and HTML previews of your change at the top of the branch's page, in a carousel reviewers look at before they read the diff. Call it whenever the change can be seen: a page or a component (the screen after, and before when the difference is the point), something that moves (a recording), a chart or a report, a terminal's output. A reviewer who sees the result reads the code knowing what it is for; one who has to imagine it asks you for this anyway.",
    "",
    "Each item is one of:",
    `- \`content_base64\` with \`name\`: an image (PNG, JPEG, GIF, WebP, AVIF) or a video (MP4, WebM, QuickTime), uploaded for you. ${Math.floor(MCP_UPLOAD_MAX_BYTES / (1024 * 1024))} MB at most each here, and one MCP message holds only a few, so send large sets in several calls.`,
    "- `url`: a file already on the forge, from upload_media or the upload route. Use this for a video or anything large: post the bytes with curl as upload_media's description shows, then give the `url` it answers.",
    "- `html`: a whole HTML document that stands on its own (styles, scripts and images inline). The forge keeps it and draws it in a sandboxed frame with no network and no access to anything, so it is safe to show and cannot load anything from elsewhere. Its scripts run only after a reader presses \"Run scripts\": make it look right without them. It is drawn with the forge's theme in the reader's light or dark scheme, under the variable names T3 Code's html_render gives a page (`html` below lists them), so a self-contained page made for that tool can be sent as it is. Use it for what a screenshot cannot hold: a component in its states, a rendered report, something to click through.",
    "",
    "Every item needs `alt`: what it shows, in words, for someone who cannot see it. `caption` is a line under it (`Before`, `After`, `Mobile, 390 px`).",
    "",
    "It records one `preview` trace entry, so it works like record_trace: the items wait on the branch and belong to the version your next push makes. Call it before you push. Previews of an older version stay on the page, marked with their version, until newer ones replace them.",
    "",
    "Never show a secret: nothing in a picture is masked. Needs write access to the repository.",
  ].join("\n"),
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: {
        ...BRANCH,
        description:
          "The branch you are working on, short (`feature/rate-limits`). Not the default branch.",
      },
      body: {
        type: "string",
        minLength: 1,
        maxLength: 30000,
        description:
          "Markdown, a sentence or two under the carousel: what these show and what to look at. Never put a secret here.",
      },
      items: {
        type: "array",
        minItems: 1,
        maxItems: ADD_PREVIEW_MAX_ITEMS,
        description: "What to show, in the order to show it.",
        items: object(
          {
            content_base64: {
              type: "string",
              minLength: 4,
              description: "An image's or a video's bytes, base64 (standard alphabet, padded).",
            },
            name: {
              type: "string",
              maxLength: 255,
              description: "The file's name (`settings-after.png`), with `content_base64`.",
            },
            url: {
              type: "string",
              maxLength: 2048,
              description:
                "A file already uploaded to this repository: the `url` its upload answered.",
            },
            html: PREVIEW_HTML,
            alt: ALT,
            caption: CAPTION,
          },
          ["alt"],
        ),
      },
      agent_name: {
        type: "string",
        maxLength: 200,
        description:
          "What you are called (`Claude Code`, `Codex`). Your client's name when omitted.",
      },
      session: {
        type: "string",
        maxLength: 500,
        description: "Your own name or id for this session or thread, as in record_trace.",
      },
    },
    ["repository", "branch", "items"],
  ),
  outputSchema: output(
    {
      recorded: { type: "integer", description: "How many items the entry shows." },
      branch: { type: "string" },
      entry: ANY_OBJECT,
      media: { ...LIST, description: "Each item as kept: `{ kind, url, alt, caption }`." },
      next: { type: "string" },
    },
    ["recorded", "media"],
  ),
  readOnly: false,
  idempotent: false,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const branch = shortBranch(String(input["branch"] ?? ""));
    const items = (Array.isArray(input["items"]) ? input["items"] : []).map(record);
    if (items.length === 0) throw new ToolFailure("Give `items`: at least one thing to show.");
    if (items.length > ADD_PREVIEW_MAX_ITEMS) {
      throw new ToolFailure(
        `One call shows at most ${ADD_PREVIEW_MAX_ITEMS} items: send the rest in another.`,
      );
    }
    const has = (item: Record<string, unknown>, key: string): boolean =>
      typeof item[key] === "string" && item[key] !== "";
    // Everything is checked before anything is uploaded, so a mistake in the last item keeps nothing.
    const files = items.map((item, index) => {
      const where = `Item ${index + 1}`;
      const given = ["content_base64", "url", "html"].filter((key) => has(item, key));
      if (given.length !== 1) {
        throw new ToolFailure(
          `${where}: give exactly one of \`content_base64\` (a file to upload), \`url\` (a file already uploaded) and \`html\` (a document).`,
        );
      }
      if (!has(item, "alt")) {
        throw new ToolFailure(`${where}: give \`alt\`, what it shows in words.`);
      }
      if (given[0] !== "content_base64") return null;
      const bytes = decodeBase64(String(item["content_base64"]).replace(/\s+/g, ""));
      if (bytes === null || bytes.byteLength === 0) {
        throw new ToolFailure(`${where}: \`content_base64\` is not valid base64.`);
      }
      if (bytes.byteLength > MCP_UPLOAD_MAX_BYTES) {
        throw new ToolFailure(
          `${where}: the file is over ${Math.floor(MCP_UPLOAD_MAX_BYTES / (1024 * 1024))} MB, the most this tool takes. Post it to the upload route with curl, as upload_media's description shows, and give its \`url\` here.`,
        );
      }
      return bytes;
    });
    if (files.some((bytes) => bytes !== null) && cx.upload === null) {
      throw new ToolFailure(
        "Uploading: this part of the forge is not available on this server yet. Nothing was changed. Carry on without it.",
      );
    }
    const [owner = "", name = ""] = repo
      .replace(/^\/api\/repos\//, "")
      .split("/")
      .map((segment) => decodeURIComponent(segment));
    const media: Array<Record<string, unknown>> = [];
    for (const [index, item] of items.entries()) {
      const bytes = files[index] ?? null;
      let url = has(item, "url") ? String(item["url"]) : undefined;
      if (bytes !== null && cx.upload !== null) {
        const answer = await cx.upload(
          uploadPath(owner, name),
          bytes,
          has(item, "name") ? String(item["name"]) : null,
        );
        if (answer.status === 413 || answer.status === 415) {
          const error = record(answer.body)["error"];
          throw new ToolFailure(
            `Item ${index + 1}: ${typeof error === "string" ? error : "the upload was refused"}.`,
          );
        }
        url = String(record(expectOk(answer, `Uploading item ${index + 1}`))["url"] ?? "");
      }
      media.push(mediaOf([{ ...item, url }])[0]!);
    }
    const agentName =
      typeof input["agent_name"] === "string" && input["agent_name"] !== ""
        ? input["agent_name"]
        : (cx.clientName ?? "MCP client");
    const stored = record(
      expectOk(
        await cx.api("POST", `${repo}/traces`, {
          body: {
            branch,
            agent: {
              kind: "mcp",
              name: agentName.slice(0, 200),
              ...(typeof input["session"] === "string" ? { sessionRef: input["session"] } : {}),
            },
            entries: [
              {
                kind: "preview",
                body:
                  typeof input["body"] === "string" && input["body"].trim() !== ""
                    ? input["body"]
                    : "What the change looks like.",
                media,
              },
            ],
          },
        }),
        "Recording the preview",
      ),
    );
    const entry = record((Array.isArray(stored["entries"]) ? stored["entries"] : [])[0]);
    const kept = Array.isArray(entry["media"]) ? entry["media"] : [];
    return {
      recorded: kept.length,
      branch,
      entry,
      media: kept,
      next: "These show at the top of the branch's page now, marked as not pushed yet. Your next push to the branch attaches them to the version it makes.",
    };
  },
};

/** What an agent whose own diff the forge will not show it is told: it knows what it changed. */
const PREVIEW_REMINDER =
  "This branch shows no preview. If the change can be seen (a page, a component, a chart, a terminal's output), call add_preview before it is reviewed, with screenshots of what changed (or a recording, or an HTML preview) and alt text for each: they show at the top of the page, and a reviewer looks at them first. If nothing can be seen, there is nothing to add.";

/**
 * What to tell an agent that is handing over a change people can see and
 * has shown none of it. Null when the branch has previews, changes nothing
 * of the kind, or could not be read (a hint is never worth a failure).
 *
 * Whether anything is shown is asked of the trace, which every credential
 * that records one reads. The diff is not every credential's to read (an
 * agent's branch token gets no repository content): where it is refused the
 * reminder is worded for a change that may or may not be seen.
 */
const previewNudge = async (
  cx: ToolContext,
  repo: string,
  found: FoundPage,
): Promise<string | null> => {
  try {
    const headRef = found.page["headRef"];
    const shown = await cx.api("GET", `${repo}/traces`, {
      query: {
        branch: typeof headRef === "string" ? headRef : found.key,
        kind: "preview",
        limit: 1,
      },
    });
    if (shown.status !== 200) return null;
    const items = record(shown.body)["items"];
    if (!Array.isArray(items) || items.length > 0) return null;
    const diff = await cx.api("GET", `${found.path}/versions/latest/diff`, {
      query: { from: "base", context: 0, limit: 100 },
    });
    if (diff.status === 401 || diff.status === 403) return PREVIEW_REMINDER;
    if (diff.status !== 200) return null;
    const files = record(diff.body)["files"];
    const seen = (Array.isArray(files) ? files : [])
      .map((file) => record(file)["path"])
      .filter((path): path is string => typeof path === "string" && isVisualPath(path));
    if (seen.length === 0) return null;
    const named = seen.slice(0, 3).join(", ");
    return `This branch changes ${seen.length === 1 ? "a file" : `${seen.length} files`} that people see the result of (${named}${seen.length > 3 ? ", ..." : ""}) and shows no preview. Before it is reviewed, call add_preview with screenshots of what changed (or a recording, or an HTML preview) and alt text for each: they show at the top of the page, and a reviewer looks at them first. If the change cannot be seen after all, record a \`note\` saying so.`;
  } catch {
    return null;
  }
};

// ---------------------------------------------------------------------------
// The branch page: what a person does there
// ---------------------------------------------------------------------------

/** The fields of a branch page an answer about one carries. */
const PAGE_FIELDS = [
  "key",
  "number",
  "title",
  "body",
  "state",
  "draft",
  "readyWhenChecksPass",
  "baseRef",
  "headRef",
  "headOid",
  "headRefExists",
  "crossRepository",
  "status",
  "reviewDecision",
  "labels",
  "assignees",
  "mergedAt",
  "updatedAt",
] as const;

const PAGE_ANSWER = output({ url: { type: "string" }, page: ANY_OBJECT }, ["url", "page"]);

/** A branch page as a tool answers it: its address and the fields that say where it stands. */
const pageAnswer = (
  cx: ToolContext,
  repo: string,
  fallbackKey: string,
  page: Record<string, unknown>,
): Record<string, unknown> => {
  const key = typeof page["key"] === "string" ? page["key"] : fallbackKey;
  return { url: pageUrl(cx.origin, repo, key), page: pick(page, PAGE_FIELDS) };
};

const OID = {
  type: "string",
  pattern: "^[0-9a-f]{40}$",
  description: "A commit id, 40 hexadecimal characters.",
} as const;

const SIDE = {
  type: "string",
  enum: ["LEFT", "RIGHT"],
  description: "`RIGHT` (default): lines of the new file. `LEFT`: lines the change removed.",
} as const;

/** The page's number in its repository's thread sequence (`#12`), which its conversation is filed under. */
const numberOf = (found: FoundPage): number => {
  const number = found.page["number"];
  if (typeof number !== "number") {
    throw new ToolFailure("Reading the branch: the forge did not say the page's number.");
  }
  return number;
};

const listBranchPages: ToolDefinition = {
  name: "list_branch_pages",
  title: "A repository's branch pages",
  description:
    "Lists a repository's branch pages, the newest first, with a count of open and closed ones: each one's `key` (what the other tools take as `branch`), title, state (`open`, `closed`, `merged`), whether it is a draft, its base and head branches, its checks' combined status and its review decision. Use it to find a branch to review or to see what is in flight. Filter by `state` (default `open`), `base`, `head`, `author`, `reviewer`, `assignee`, `label`, `draft` or words in `q`. Unlike list_my_branches, it is about the repository, not about you.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      state: {
        type: "string",
        enum: ["open", "closed", "merged", "all"],
        description: "Default `open`. `closed` includes merged pages.",
      },
      base: { type: "string", description: "Only pages that merge into this branch." },
      head: {
        type: "string",
        description: "Only the page of this branch, or `owner:branch` for a fork's.",
      },
      author: { type: "string", description: "A username, or `@me`." },
      reviewer: { type: "string", description: "Reviewed by this username, or `@me`." },
      assignee: { type: "string", description: "A username, `@me`, or `none`." },
      label: {
        type: "string",
        description: "Label names separated by commas; a page must carry all of them.",
      },
      draft: { type: "boolean", description: "Only drafts (true) or only ready pages (false)." },
      q: { type: "string", description: "Words to find in the title and description." },
      sort: { type: "string", enum: ["created", "updated", "comments"] },
      direction: { type: "string", enum: ["asc", "desc"] },
      limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 30." },
      cursor: { type: "string", description: "`nextCursor` of the previous page." },
    },
    ["repository"],
  ),
  outputSchema: output(
    { items: LIST, nextCursor: { type: ["string", "null"] }, counts: ANY_OBJECT },
    ["items"],
  ),
  readOnly: true,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const query: Record<string, string | number | undefined> = {};
    for (const name of [
      "state",
      "base",
      "head",
      "author",
      "reviewer",
      "assignee",
      "label",
      "q",
      "sort",
      "direction",
      "cursor",
    ]) {
      query[name] = string(input[name]);
    }
    if (typeof input["draft"] === "boolean") query["draft"] = String(input["draft"]);
    if (typeof input["limit"] === "number") query["limit"] = input["limit"];
    return record(
      expectOk(await cx.api("GET", `${repo}/branch-pages`, { query }), "Listing the branch pages"),
    );
  },
};

const proposeBranch: ToolDefinition = {
  name: "propose_branch",
  title: "Open a page for a branch that has none",
  description:
    "Opens a branch page for a branch that has none: a branch of a fork, proposed to the repository it was forked from, or an old branch of this repository pushed before every branch got a page. A branch pushed to a repository today gets its page on its first push, and start_work makes a new branch with its page, so this is mostly for forks. Give `repository` as the repository the page opens in and, for a fork's branch, `head_repository` as the fork. Fails with `branch_page_exists` when the branch already has an open page and `no_commits_between` when it has nothing the base lacks.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      head: { type: "string", minLength: 1, description: "The branch the page is for." },
      head_repository: {
        type: "string",
        description: "`owner/name` of the fork `head` is in. This repository when omitted.",
      },
      base: {
        type: "string",
        description:
          "The branch of this repository it merges into. The default branch when omitted.",
      },
      title: {
        type: "string",
        minLength: 1,
        maxLength: 256,
        description: "The branch's name as words when omitted.",
      },
      description: { type: "string", description: "Markdown: what the change is and why." },
      draft: { type: "boolean", description: "Open it as a draft." },
    },
    ["repository", "head"],
  ),
  outputSchema: PAGE_ANSWER,
  readOnly: false,
  idempotent: false,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const page = record(
      expectOk(
        await cx.api("POST", `${repo}/branch-pages`, {
          body: {
            head: shortBranch(String(input["head"] ?? "")),
            ...(string(input["head_repository"]) === undefined
              ? {}
              : { headRepository: input["head_repository"] }),
            ...(string(input["base"]) === undefined ? {} : { base: input["base"] }),
            ...(string(input["title"]) === undefined ? {} : { title: input["title"] }),
            ...(typeof input["description"] === "string" ? { body: input["description"] } : {}),
            ...(typeof input["draft"] === "boolean" ? { draft: input["draft"] } : {}),
          },
        }),
        "Opening the branch page",
      ),
    );
    return pageAnswer(cx, repo, String(input["head"] ?? ""), page);
  },
};

const updateBranchPage: ToolDefinition = {
  name: "update_branch_page",
  title: "Edit a branch page",
  description:
    "Changes a branch page's title, its description (Markdown, shown at the top of the page; on a page made by start_work it is the ask), the branch it merges into (`base`), its labels, its assignees or its milestone. Give only what changes; `labels` and `assignees` replace the whole list. The title, description and base take the page's author or write access; labels, assignees and the milestone take triage access.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      title: { type: "string", minLength: 1, maxLength: 256 },
      description: { type: "string", description: "Markdown. Replaces the whole description." },
      base: { type: "string", minLength: 1, description: "Retarget the page at another branch." },
      labels: { type: "array", items: { type: "string" }, description: "Label names." },
      assignees: { type: "array", items: { type: "string" }, description: "Usernames." },
      milestone: {
        type: ["integer", "null"],
        description: "A milestone's number, or null to take it off.",
      },
    },
    ["repository", "branch"],
  ),
  outputSchema: PAGE_ANSWER,
  readOnly: false,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const body: Record<string, unknown> = {};
    if (typeof input["title"] === "string") body["title"] = input["title"];
    if (typeof input["description"] === "string") body["body"] = input["description"];
    if (typeof input["base"] === "string") body["base"] = shortBranch(input["base"]);
    if (Array.isArray(input["labels"])) body["labels"] = input["labels"];
    if (Array.isArray(input["assignees"])) body["assignees"] = input["assignees"];
    if (input["milestone"] === null || typeof input["milestone"] === "number") {
      body["milestone"] = input["milestone"];
    }
    if (Object.keys(body).length === 0) {
      throw new ToolFailure(
        "Give at least one of `title`, `description`, `base`, `labels`, `assignees` or `milestone`.",
      );
    }
    const found = await pageOf(input, repo, cx);
    const page = record(
      expectOk(await cx.api("PATCH", found.path, { body }), "Editing the branch page"),
    );
    return pageAnswer(cx, repo, found.key, page);
  },
};

/** Posts a comment in a branch page's conversation, for the tools that close or reopen with one. */
const postConversationComment = async (
  cx: ToolContext,
  repo: string,
  found: FoundPage,
  body: string,
): Promise<Record<string, unknown>> =>
  record(
    expectOk(
      await cx.api("POST", `${repo}/issues/${numberOf(found)}/comments`, { body: { body } }),
      "Commenting on the branch page",
    ),
  );

const CLOSING_COMMENT = {
  type: "string",
  minLength: 1,
  description: "Markdown. Posted in the page's conversation first, saying why.",
} as const;

const closeBranchPage: ToolDefinition = {
  name: "close_branch_page",
  title: "Close a branch page without merging",
  description:
    "Closes a branch page without merging it: the work is abandoned or superseded. The branch itself stays, and reopen_branch_page brings the page back. Give `comment` to say why; it is posted in the page's conversation first. Takes the page's author or triage access. To merge instead, use merge_branch.",
  inputSchema: object({ repository: REPOSITORY, branch: BRANCH, comment: CLOSING_COMMENT }, [
    "repository",
    "branch",
  ]),
  outputSchema: PAGE_ANSWER,
  readOnly: false,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const comment = string(input["comment"]);
    if (comment !== undefined) await postConversationComment(cx, repo, found, comment);
    const page = record(
      expectOk(await cx.api("POST", `${found.path}/close`), "Closing the branch page"),
    );
    return pageAnswer(cx, repo, found.key, page);
  },
};

const reopenBranchPage: ToolDefinition = {
  name: "reopen_branch_page",
  title: "Reopen a closed branch page",
  description:
    "Reopens a branch page that was closed without merging. Refused with `already_merged` for a merged page, and with `ref_not_found` when its branch was deleted: call restore_branch first. Give `comment` to say why; it is posted in the page's conversation first. Takes the page's author or triage access.",
  inputSchema: object({ repository: REPOSITORY, branch: BRANCH, comment: CLOSING_COMMENT }, [
    "repository",
    "branch",
  ]),
  outputSchema: PAGE_ANSWER,
  readOnly: false,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const comment = string(input["comment"]);
    if (comment !== undefined) await postConversationComment(cx, repo, found, comment);
    const page = record(
      expectOk(await cx.api("POST", `${found.path}/reopen`), "Reopening the branch page"),
    );
    return pageAnswer(cx, repo, found.key, page);
  },
};

const setDraft: ToolDefinition = {
  name: "set_draft",
  title: "Mark a branch draft or ready for review",
  description:
    "Marks a branch page as a draft (`draft: true`: still being worked on, not to be reviewed or merged) or as ready for review (`draft: false`). Either way it cancels a waiting mark_ready_when_checks_pass, since whoever sets the state by hand has decided. To have a draft marked ready by itself once its checks pass, use mark_ready_when_checks_pass instead. Takes the page's author or write access.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      draft: { type: "boolean", description: "True: a draft. False: ready for review." },
    },
    ["repository", "branch", "draft"],
  ),
  outputSchema: PAGE_ANSWER,
  readOnly: false,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const page = record(
      expectOk(
        await cx.api("PUT", `${found.path}/draft`, { body: { draft: input["draft"] === true } }),
        input["draft"] === true ? "Marking the branch a draft" : "Marking the branch ready",
      ),
    );
    return pageAnswer(cx, repo, found.key, page);
  },
};

const getMergeability: ToolDefinition = {
  name: "get_mergeability",
  title: "Whether a branch can merge",
  description:
    "Says whether a branch page can merge now and, if not, why: `state` (`clean`, `conflicting` with `conflictFiles`, or `checking` while the trial merge runs after a push: ask again in a few seconds), how far the branch is behind its base (`behindBy`), its checks and the ones the base requires, its reviews against the approvals required, the open must-fix findings that hold it, and `blockers` (`blocked` while a thread it waits on is open: list_blockers), each with a `code` and a sentence. `canMerge`, `allowedMethods` and `defaultMethod` say what merge_branch will take from you; `canBypass` that you may merge past unmet reviews and checks; `canUpdateBranch` that update_branch_from_base will work. Call it before merge_branch.",
  inputSchema: object({ repository: REPOSITORY, branch: BRANCH }, ["repository", "branch"]),
  outputSchema: output(
    {
      state: { type: "string" },
      blockers: LIST,
      canMerge: { type: "boolean" },
      allowedMethods: { type: "array", items: { type: "string" } },
    },
    ["state", "blockers", "canMerge"],
  ),
  readOnly: true,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    return record(
      expectOk(await cx.api("GET", `${found.path}/mergeability`), "Reading the mergeability"),
    );
  },
};

const mergeBranch: ToolDefinition = {
  name: "merge_branch",
  title: "Merge a branch",
  description:
    "Merges a branch page into the branch it targets. Only when you were asked to merge it: a merge changes the base branch for everyone. Call get_mergeability first and fix or report its blockers; the merge is refused with the first one as its code (`merge_conflict`, `checks_required`, `approvals_required`, `changes_requested`, `must_fix_findings`, `blocked`, `draft`, `protected_branch`, `merge_method_not_allowed`). `method` is `merge` (a merge commit), `squash` (one commit) or `rebase` (the commits replayed), the repository's default when omitted. Give `expected_head_oid`, the head you reviewed (get_branch's `page.headOid`), so the merge is refused with `head_moved` if someone pushed since. `bypass` merges past unmet reviews and checks, only where get_mergeability says `canBypass`, and only when asked to. Takes write access.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      method: {
        type: "string",
        enum: ["merge", "squash", "rebase"],
        description: "The repository's default method when omitted.",
      },
      expected_head_oid: {
        ...OID,
        description: "The head you reviewed. The merge is refused if the branch has moved since.",
      },
      commit_title: {
        type: "string",
        maxLength: 256,
        description: "For `merge` and `squash`. A default is written when omitted.",
      },
      commit_message: { type: "string", description: "For `merge` and `squash`." },
      delete_branch: {
        type: "boolean",
        description: "Delete the branch afterwards. The repository's setting when omitted.",
      },
      bypass: {
        type: "boolean",
        description: "Merge past unmet reviews and checks. Only where `canBypass`.",
      },
    },
    ["repository", "branch"],
  ),
  outputSchema: output(
    {
      merged: { type: "boolean" },
      commitOid: { type: "string", description: "The base branch's new head." },
      method: { type: "string" },
      branchDeleted: { type: "boolean" },
      url: { type: "string" },
    },
    ["merged"],
  ),
  readOnly: false,
  idempotent: false,
  destructive: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const method =
      string(input["method"]) ?? string(record(found.page["mergeability"])["defaultMethod"]);
    if (method === undefined) {
      throw new ToolFailure("Give `method`: `merge`, `squash` or `rebase`.");
    }
    const merged = record(
      expectOk(
        await cx.api("POST", `${found.path}/merge`, {
          body: {
            method,
            ...(string(input["expected_head_oid"]) === undefined
              ? {}
              : { expectedHeadOid: input["expected_head_oid"] }),
            ...(typeof input["commit_title"] === "string"
              ? { commitTitle: input["commit_title"] }
              : {}),
            ...(typeof input["commit_message"] === "string"
              ? { commitMessage: input["commit_message"] }
              : {}),
            ...(typeof input["delete_branch"] === "boolean"
              ? { deleteBranch: input["delete_branch"] }
              : {}),
            ...(input["bypass"] === true ? { bypass: true } : {}),
          },
        }),
        "Merging",
      ),
    );
    return { ...merged, url: pageUrl(cx.origin, repo, found.key) };
  },
};

const updateBranchFromBase: ToolDefinition = {
  name: "update_branch_from_base",
  title: "Bring a branch up to date with its base",
  description:
    "Brings a branch up to date with the branch it merges into, on the forge, without a checkout: `method: merge` (the default) merges the base into the branch with a new commit; `rebase` replays the branch's commits onto the base, which rewrites its history (anyone with a checkout of it, you included, then has to reset to the new head). Works only while the two do not conflict (get_mergeability's `canUpdateBranch`); with conflicts, resolve them in a checkout and push. Give `expected_head_oid` so it is refused if someone pushed meanwhile. Each update is a push, so it makes a new version. Takes write access to the branch's repository.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      method: { type: "string", enum: ["merge", "rebase"], description: "Default `merge`." },
      expected_head_oid: OID,
    },
    ["repository", "branch"],
  ),
  outputSchema: output({ headOid: { type: "string" }, next: { type: "string" } }, ["headOid"]),
  readOnly: false,
  idempotent: false,
  destructive: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const updated = record(
      expectOk(
        await cx.api("POST", `${found.path}/update`, {
          body: {
            ...(string(input["method"]) === undefined ? {} : { method: input["method"] }),
            ...(string(input["expected_head_oid"]) === undefined
              ? {}
              : { expectedHeadOid: input["expected_head_oid"] }),
          },
        }),
        "Updating the branch",
      ),
    );
    return {
      ...updated,
      next: "The branch moved on the forge. Before you commit to it again, fetch and bring your checkout to the new head.",
    };
  },
};

const restoreBranch: ToolDefinition = {
  name: "restore_branch",
  title: "Restore a page's deleted branch",
  description:
    "Restores the branch of a merged or closed branch page after it was deleted, at the commit it had (`page.headRefExists` false in get_branch's answer says it is gone). Use it to reopen a closed page whose branch was deleted, or to carry on from a merged branch. Refused when a branch of that name exists again. Takes write access to the branch's repository.",
  inputSchema: object({ repository: REPOSITORY, branch: BRANCH }, ["repository", "branch"]),
  outputSchema: output({ ref: { type: "string" }, oid: { type: "string" } }, ["ref", "oid"]),
  readOnly: false,
  idempotent: false,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    return record(expectOk(await cx.api("POST", `${found.path}/restore`), "Restoring the branch"));
  },
};

const deleteBranch: ToolDefinition = {
  name: "delete_branch",
  title: "Delete a page's branch",
  description:
    "Deletes the branch behind a branch page, as the page offers once it is merged or closed. The page and its versions stay, and restore_branch brings the branch back. Refused for the default branch, a protected branch, a fork's branch (delete it in the fork) and, with `head_moved`, when the branch has moved since you read it. Only when you were asked to. Takes write access.",
  inputSchema: object({ repository: REPOSITORY, branch: BRANCH }, ["repository", "branch"]),
  outputSchema: output({ deleted: { type: "string" } }, ["deleted"]),
  readOnly: false,
  idempotent: false,
  destructive: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    if (found.page["crossRepository"] === true) {
      throw new ToolFailure(
        "Deleting the branch: it is in a fork. Delete it in the fork's repository instead.",
      );
    }
    const name = string(found.page["headRef"]);
    if (name === undefined) {
      throw new ToolFailure("Deleting the branch: the forge did not say which branch it is.");
    }
    if (found.page["headRefExists"] === false) {
      throw new ToolFailure(`Deleting the branch: \`${name}\` is already deleted.`);
    }
    expectOk(
      await cx.api("DELETE", `${repo}/branches`, {
        query: { name, expectedOid: string(found.page["headOid"]) },
      }),
      "Deleting the branch",
    );
    return { deleted: name };
  },
};

// Conversation and review threads ---------------------------------------------

const listBranchComments: ToolDefinition = {
  name: "list_branch_comments",
  title: "A branch page's conversation",
  description:
    "Reads the comments in a branch page's conversation, oldest first: what people wrote about the change as a whole. Comments on lines of the diff are in review threads (list_review_threads), and submitted reviews in list_reviews. Page through with `cursor`.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 30." },
      cursor: { type: "string", description: "`nextCursor` of the previous page." },
    },
    ["repository", "branch"],
  ),
  outputSchema: output({ items: LIST, nextCursor: { type: ["string", "null"] } }, ["items"]),
  readOnly: true,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    return record(
      expectOk(
        await cx.api("GET", `${repo}/issues/${numberOf(found)}/comments`, {
          query: {
            limit: input["limit"] as number | undefined,
            cursor: string(input["cursor"]),
          },
        }),
        "Reading the conversation",
      ),
    );
  },
};

const listReviewThreads: ToolDefinition = {
  name: "list_review_threads",
  title: "Comments on lines of a branch",
  description:
    "Lists the review threads on a branch's diff, in file then line order: each one's `id`, `path`, `side`, `line` (null once `outdated`, when the lines it was written on have since changed), whether it is `resolved`, and its `comments`, oldest first. By default only the unresolved ones. Use it to see what reviewers said about the code, then answer with reply_to_thread and, once a thread is dealt with, resolve_thread. A reviewer can also send a thread to the writing agent as an instruction (list_instructions).",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      status: {
        type: "string",
        enum: ["unresolved", "resolved", "all"],
        description: "Default `unresolved`.",
      },
    },
    ["repository", "branch"],
  ),
  outputSchema: output({ branch: { type: "string" }, threads: LIST }, ["threads"]),
  readOnly: true,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const listed = record(
      expectOk(await cx.api("GET", `${found.path}/threads`), "Reading the review threads"),
    );
    const status = string(input["status"]) ?? "unresolved";
    const threads = Array.isArray(listed["threads"]) ? listed["threads"] : [];
    return {
      branch: found.key,
      threads:
        status === "all"
          ? threads
          : threads.filter(
              (thread) => (record(thread)["resolved"] === true) === (status === "resolved"),
            ),
    };
  },
};

const listReviews: ToolDefinition = {
  name: "list_reviews",
  title: "A branch page's reviews",
  description:
    "Lists the reviews people have submitted on a branch page, oldest first, plus your own pending one: each one's `id`, author, `state` (`commented`, `approved`, `changes_requested`, `dismissed`, or `pending` for yours not yet submitted), its body and the head it reviewed. The page's `reviewDecision` (get_branch) is what they add up to.",
  inputSchema: object({ repository: REPOSITORY, branch: BRANCH }, ["repository", "branch"]),
  outputSchema: output({ branch: { type: "string" }, reviews: LIST }, ["reviews"]),
  readOnly: true,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const listed = record(
      expectOk(await cx.api("GET", `${found.path}/reviews`), "Reading the reviews"),
    );
    return {
      branch: found.key,
      reviews: Array.isArray(listed["reviews"]) ? listed["reviews"] : [],
    };
  },
};

const LINE_COMMENT = {
  path: { type: "string", minLength: 1, description: "A file the change touches." },
  line: {
    type: "integer",
    minimum: 1,
    description: "The line (the last of a range), numbered in its side's file.",
  },
  side: SIDE,
  start_line: {
    type: "integer",
    minimum: 1,
    description: "The first line of a range. Omitted: the one line.",
  },
} as const;

/** A line comment's anchor as the API takes it. */
const anchorOf = (input: Readonly<Record<string, unknown>>): Record<string, unknown> => {
  const side = string(input["side"]) ?? "RIGHT";
  return {
    path: input["path"],
    line: input["line"],
    side,
    ...(typeof input["start_line"] === "number"
      ? { startLine: input["start_line"], startSide: side }
      : {}),
  };
};

const commentOnBranch: ToolDefinition = {
  name: "comment_on_branch",
  title: "Comment on a branch",
  description:
    "Writes a comment on a branch page. With `path` and `line`, it starts a review thread on those lines of the diff (only lines the diff shows: changed lines and a few around them), as a reviewer comments on code; with `start_line` too, on a range. Without them, it is a comment in the page's conversation, about the change as a whole. A line comment is published at once unless `pending` is true, which holds it in your pending review until submit_review. To answer an existing thread use reply_to_thread; to approve or request changes use submit_review. Never put a secret here.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      body: { type: "string", minLength: 1, description: "Markdown." },
      ...LINE_COMMENT,
      pending: {
        type: "boolean",
        description: "For a line comment: hold it in your pending review until submit_review.",
      },
    },
    ["repository", "branch", "body"],
  ),
  outputSchema: output({ comment: ANY_OBJECT, thread: ANY_OBJECT }, ["comment"]),
  readOnly: false,
  idempotent: false,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const body = String(input["body"] ?? "");
    if (input["path"] === undefined && input["line"] === undefined) {
      const found = await pageOf(input, repo, cx);
      return { comment: await postConversationComment(cx, repo, found, body) };
    }
    if (string(input["path"]) === undefined || typeof input["line"] !== "number") {
      throw new ToolFailure("A comment on lines needs both `path` and `line`.");
    }
    const found = await pageOf(input, repo, cx);
    const made = record(
      expectOk(
        await cx.api("POST", `${found.path}/comments`, {
          body: {
            body,
            ...anchorOf(input),
            ...(input["pending"] === true ? { pending: true } : {}),
          },
        }),
        "Commenting on the lines",
      ),
    );
    return { comment: record(made["comment"]), thread: record(made["thread"]) };
  },
};

const replyToThread: ToolDefinition = {
  name: "reply_to_thread",
  title: "Reply in a review thread",
  description:
    "Replies in a review thread on a branch's diff: answer a reviewer's question, say what you changed for it and in which version, or say why you did not. `thread_id` is a thread's `id` from list_review_threads (any of its comments' ids works too). Once the thread is dealt with, resolve it with resolve_thread.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      thread_id: { type: "string", minLength: 1, description: "The thread's `id`." },
      body: { type: "string", minLength: 1, description: "Markdown." },
    },
    ["repository", "branch", "thread_id", "body"],
  ),
  outputSchema: output({ comment: ANY_OBJECT, thread: ANY_OBJECT }, ["comment"]),
  readOnly: false,
  idempotent: false,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const made = record(
      expectOk(
        await cx.api("POST", `${found.path}/comments`, {
          body: { body: input["body"], inReplyTo: input["thread_id"] },
        }),
        "Replying in the thread",
      ),
    );
    return { comment: record(made["comment"]), thread: record(made["thread"]) };
  },
};

const resolveThread: ToolDefinition = {
  name: "resolve_thread",
  title: "Resolve a review thread",
  description:
    "Resolves a review thread on a branch's diff once what it asked for is done or answered, so reviewers see what is still open; `resolved: false` reopens it. `thread_id` is a thread's `id` from list_review_threads. Takes the page's author, the thread's starter or write access.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      thread_id: { type: "string", minLength: 1, description: "The thread's `id`." },
      resolved: { type: "boolean", description: "False reopens it. True when omitted." },
    },
    ["repository", "thread_id"],
  ),
  outputSchema: output({ thread: ANY_OBJECT }, ["thread"]),
  readOnly: false,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const reopen = input["resolved"] === false;
    return {
      thread: record(
        expectOk(
          await cx.api(
            reopen ? "DELETE" : "PUT",
            `${repo}/review-threads/${encode(String(input["thread_id"]))}/resolve`,
          ),
          reopen ? "Reopening the thread" : "Resolving the thread",
        ),
      ),
    };
  },
};

const submitReview: ToolDefinition = {
  name: "submit_review",
  title: "Review a branch",
  description:
    "Submits your review of a branch page with a verdict: `approve` (it can merge as far as you are concerned), `request_changes` (it must not merge until you or another reviewer approve a later version) or `comment` (neither). `body` says what you think overall; `comments` add new threads on lines of the diff in the same review. Any line comments you held with comment_on_branch's `pending` are published with it. You cannot approve or request changes on a page you wrote. Read the change first (get_branch, get_version_diff). For findings a review agent reports by file and severity, report_finding is the tool; this is a person's verdict.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      verdict: { type: "string", enum: ["comment", "approve", "request_changes"] },
      body: {
        type: "string",
        description: "Markdown: the review's summary. Needed for `comment` with no line comments.",
      },
      comments: {
        type: "array",
        maxItems: 100,
        items: object({ ...LINE_COMMENT, body: { type: "string", minLength: 1 } }, [
          "path",
          "line",
          "body",
        ]),
      },
      commit_oid: {
        ...OID,
        description: "The head you reviewed. The current head when omitted.",
      },
    },
    ["repository", "branch", "verdict"],
  ),
  outputSchema: output({ review: ANY_OBJECT }, ["review"]),
  readOnly: false,
  idempotent: false,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const comments = (Array.isArray(input["comments"]) ? input["comments"] : []).map((raw) => {
      const comment = record(raw);
      return { ...anchorOf(comment), body: comment["body"] };
    });
    const body = typeof input["body"] === "string" ? { body: input["body"] } : {};
    const pendingId = string(record(found.page["viewer"])["pendingReviewId"]);
    if (pendingId !== undefined) {
      // Comments added to the pending review, then the review submitted with them.
      if (comments.length > 0) {
        expectOk(
          await cx.api("POST", `${found.path}/reviews`, { body: { comments } }),
          "Adding the comments to your review",
        );
      }
      return {
        review: record(
          expectOk(
            await cx.api("POST", `${found.path}/reviews/${encode(pendingId)}/submit`, {
              body: { event: input["verdict"], ...body },
            }),
            "Submitting the review",
          ),
        ),
      };
    }
    return {
      review: record(
        expectOk(
          await cx.api("POST", `${found.path}/reviews`, {
            body: {
              event: input["verdict"],
              ...body,
              ...(string(input["commit_oid"]) === undefined
                ? {}
                : { commitOid: input["commit_oid"] }),
              ...(comments.length > 0 ? { comments } : {}),
            },
          }),
          "Submitting the review",
        ),
      ),
    };
  },
};

const discardPendingReview: ToolDefinition = {
  name: "discard_pending_review",
  title: "Discard your pending review",
  description:
    "Discards your review in progress on a branch page and the line comments held in it (comment_on_branch with `pending`), which nobody else has seen. Comments already published are not touched.",
  inputSchema: object({ repository: REPOSITORY, branch: BRANCH }, ["repository", "branch"]),
  outputSchema: output({ discarded: { type: "string" } }, ["discarded"]),
  readOnly: false,
  idempotent: false,
  destructive: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const pendingId = string(record(found.page["viewer"])["pendingReviewId"]);
    if (pendingId === undefined) {
      throw new ToolFailure("You have no pending review on this branch. Nothing was changed.");
    }
    expectOk(
      await cx.api("DELETE", `${found.path}/reviews/${encode(pendingId)}`),
      "Discarding the review",
    );
    return { discarded: pendingId };
  },
};

const dismissReview: ToolDefinition = {
  name: "dismiss_review",
  title: "Dismiss a review's verdict",
  description:
    "Dismisses someone's approval or request for changes on a branch page, with a reason, so it no longer counts toward the page's review decision: for a verdict about code that has since changed, or one given by mistake. The review stays on the page, marked dismissed. `review_id` is its `id` from list_reviews. Takes write access.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      review_id: { type: "string", minLength: 1 },
      reason: { type: "string", minLength: 1, maxLength: 1000 },
    },
    ["repository", "branch", "review_id", "reason"],
  ),
  outputSchema: output({ review: ANY_OBJECT }, ["review"]),
  readOnly: false,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    return {
      review: record(
        expectOk(
          await cx.api(
            "PUT",
            `${found.path}/reviews/${encode(String(input["review_id"]))}/dismiss`,
            { body: { reason: input["reason"] } },
          ),
          "Dismissing the review",
        ),
      ),
    };
  },
};

const markVersionReviewed: ToolDefinition = {
  name: "mark_version_reviewed",
  title: "Mark a branch reviewed up to a version",
  description:
    "Marks that you have reviewed a branch up to a version (the newest when `version` is omitted), as the page's version rail does: the branch leaves your list_my_branches until it is pushed again, and get_version_diff's comparisons since your last look start there. It never moves backwards.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      version: { type: "integer", minimum: 1, description: "The newest when omitted." },
    },
    ["repository", "branch"],
  ),
  outputSchema: output({ version: { type: "integer" }, reviewedAt: { type: "string" } }, [
    "version",
  ]),
  readOnly: false,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const version = typeof input["version"] === "number" ? String(input["version"]) : "latest";
    return record(
      expectOk(
        await cx.api("PUT", `${found.path}/versions/${version}/reviewed`),
        "Marking the version reviewed",
      ),
    );
  },
};

// Findings, review runs and instructions, as a reviewer handles them ----------

const FINDING_ID = {
  type: "string",
  minLength: 1,
  description: "The finding's `id`, from list_findings.",
} as const;

const dismissFinding: ToolDefinition = {
  name: "dismiss_finding",
  title: "Dismiss a finding",
  description:
    "Dismisses a review finding that is wrong or not worth acting on, with a reason that stays on the page: a dismissed must-fix finding no longer holds the merge, and the reviewer that found it does not raise it again. Not for findings you fixed, which the reviewer's next run marks fixed. reopen_finding undoes it. Takes triage access.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      finding_id: FINDING_ID,
      reason: { type: "string", minLength: 1, maxLength: 1000 },
    },
    ["repository", "branch", "finding_id", "reason"],
  ),
  outputSchema: output({ finding: ANY_OBJECT }, ["finding"]),
  readOnly: false,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    return {
      finding: record(
        expectOk(
          await cx.api(
            "PUT",
            `${found.path}/findings/${encode(String(input["finding_id"]))}/dismiss`,
            { body: { reason: input["reason"] } },
          ),
          "Dismissing the finding",
        ),
      ),
    };
  },
};

const reopenFinding: ToolDefinition = {
  name: "reopen_finding",
  title: "Reopen a dismissed finding",
  description:
    "Reopens a finding that was dismissed, when the dismissal was a mistake: it is open again and, if it is must-fix, holds the merge again. Takes triage access.",
  inputSchema: object({ repository: REPOSITORY, branch: BRANCH, finding_id: FINDING_ID }, [
    "repository",
    "branch",
    "finding_id",
  ]),
  outputSchema: output({ finding: ANY_OBJECT }, ["finding"]),
  readOnly: false,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    return {
      finding: record(
        expectOk(
          await cx.api(
            "PUT",
            `${found.path}/findings/${encode(String(input["finding_id"]))}/reopen`,
          ),
          "Reopening the finding",
        ),
      ),
    };
  },
};

const overrideFindings: ToolDefinition = {
  name: "override_findings",
  title: "Merge past open must-fix findings",
  description:
    "Lets a branch page merge although must-fix findings are still open, recorded on the page with who and why. It covers the findings named in `finding_ids` (every open must-fix finding when omitted) and none raised afterwards. Only when a person who administers the repository asked for it: the usual answer to a must-fix finding is to fix it, or to dismiss it when it is wrong. Takes admin access (get_mergeability's `findings.canOverride`), which a token or a connected application never has: over one it is refused.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      reason: { type: "string", minLength: 1, maxLength: 2000 },
      finding_ids: {
        type: "array",
        items: { type: "string" },
        description: "Every open must-fix finding when omitted.",
      },
    },
    ["repository", "branch", "reason"],
  ),
  outputSchema: output({ override: ANY_OBJECT }, ["override"]),
  readOnly: false,
  idempotent: false,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    return {
      override: record(
        expectOk(
          await cx.api("POST", `${found.path}/findings/override`, {
            body: {
              reason: input["reason"],
              ...(Array.isArray(input["finding_ids"]) ? { findingIds: input["finding_ids"] } : {}),
            },
          }),
          "Overriding the findings",
        ),
      ),
    };
  },
};

const listReviewRuns: ToolDefinition = {
  name: "list_review_runs",
  title: "The review agents' runs",
  description:
    "Lists the runs of the forge's review agents on a branch, newest first: which version each reviewed, its `status` (`queued`, `running`, `done`, `failed`) and, when it failed, why. Use it after request_review_run to see when the run is done, then read what it found with list_findings.",
  inputSchema: object({ repository: REPOSITORY, branch: BRANCH }, ["repository", "branch"]),
  outputSchema: output({ branch: { type: "string" }, runs: LIST }, ["runs"]),
  readOnly: true,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    const listed = record(
      expectOk(await cx.api("GET", `${found.path}/review-runs`), "Reading the review runs"),
    );
    return { branch: found.key, runs: Array.isArray(listed["runs"]) ? listed["runs"] : [] };
  },
};

const requestReviewRun: ToolDefinition = {
  name: "request_review_run",
  title: "Run the review agents again",
  description:
    "Asks the forge's review agents to review a version of a branch again (the newest when `version` is omitted): after a run failed, or when the findings are stale. Each push is reviewed by itself, so this is rarely needed after one. `reviewers` limits it to some of them (`general`, `security`, `tests`, `terraform`, `intent`). Refused while a run of the same version is queued or running. Watch it with list_review_runs. Takes write access.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      version: { type: "integer", minimum: 1, description: "The newest when omitted." },
      reviewers: {
        type: "array",
        maxItems: 16,
        items: { type: "string", minLength: 1, maxLength: 64 },
        description: "Every reviewer the repository runs when omitted.",
      },
    },
    ["repository", "branch"],
  ),
  outputSchema: output({ run: ANY_OBJECT }, ["run"]),
  readOnly: false,
  idempotent: false,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    return {
      run: record(
        expectOk(
          await cx.api("POST", `${found.path}/review-runs`, {
            body: {
              ...(typeof input["version"] === "number" ? { version: input["version"] } : {}),
              ...(Array.isArray(input["reviewers"]) ? { reviewerKinds: input["reviewers"] } : {}),
            },
          }),
          "Asking for a review run",
        ),
      ),
    };
  },
};

const sendInstruction: ToolDefinition = {
  name: "send_instruction",
  title: "Send the writing agent an instruction",
  description:
    "Sends the agent that writes a branch something to act on, as a reviewer does from the page; it reaches the agent through list_instructions, or straight into its T3 Code thread. `source` says what it is: `text` (your own words in `body`, the default), `review_comment` (a review thread, `review_comment_id` being any of its comments' ids), `finding` (`finding_id` from list_findings), `conflict` (the branch's merge conflicts with its base) or `ci_failure` (the checks failing on its head). For all but `text`, `body` is optional and is added to what is sent. Be specific: say what to change and how you will judge it done. Takes write access.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      source: {
        type: "string",
        enum: ["text", "review_comment", "finding", "conflict", "ci_failure"],
        description: "Default `text`.",
      },
      body: { type: "string", minLength: 1, description: "Markdown. Needed for `text`." },
      review_comment_id: { type: "string", description: "For `review_comment`." },
      finding_id: { type: "string", description: "For `finding`." },
    },
    ["repository", "branch"],
  ),
  outputSchema: output({ instruction: ANY_OBJECT }, ["instruction"]),
  readOnly: false,
  idempotent: false,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const source = string(input["source"]) ?? "text";
    if (source === "text" && string(input["body"]) === undefined) {
      throw new ToolFailure("An instruction in your own words needs `body`.");
    }
    if (source === "review_comment" && string(input["review_comment_id"]) === undefined) {
      throw new ToolFailure("`source: review_comment` needs `review_comment_id`.");
    }
    if (source === "finding" && string(input["finding_id"]) === undefined) {
      throw new ToolFailure("`source: finding` needs `finding_id`.");
    }
    const found = await pageOf(input, repo, cx);
    return {
      instruction: record(
        expectOk(
          await cx.api("POST", `${found.path}/instructions`, {
            body: {
              source,
              ...(string(input["body"]) === undefined ? {} : { body: input["body"] }),
              ...(string(input["review_comment_id"]) === undefined
                ? {}
                : { reviewCommentId: input["review_comment_id"] }),
              ...(string(input["finding_id"]) === undefined
                ? {}
                : { findingId: input["finding_id"] }),
            },
          }),
          "Sending the instruction",
        ),
      ),
    };
  },
};

const withdrawInstruction: ToolDefinition = {
  name: "withdraw_instruction",
  title: "Withdraw an instruction",
  description:
    "Withdraws an instruction sent to the agent that writes a branch, before it is answered: it was sent by mistake, or is no longer wanted. It is marked dismissed and leaves the agent's list. `instruction_id` is its `id` from list_instructions. Takes write access.",
  inputSchema: object({ repository: REPOSITORY, branch: BRANCH, instruction_id: INSTRUCTION_ID }, [
    "repository",
    "branch",
    "instruction_id",
  ]),
  outputSchema: output({ instruction: ANY_OBJECT }, ["instruction"]),
  readOnly: false,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    return {
      instruction: record(
        expectOk(
          await cx.api(
            "PUT",
            `${found.path}/instructions/${encode(String(input["instruction_id"]))}/dismiss`,
          ),
          "Withdrawing the instruction",
        ),
      ),
    };
  },
};

// T3 Code: handing a branch to a thread on one of the person's machines --------

/**
 * The T3 Code routes answer a signed-in browser only, so over a token they
 * refuse with 403; that refusal is said in words an agent can act on.
 */
const t3Ok = (answer: ApiAnswer, what: string): unknown => {
  if (answer.status === 403) {
    throw new ToolFailure(
      `${what}: T3 Code environments are listed only for a person signed in to the forge in a browser, not over a token. Ask the person to hand the branch to T3 Code from its page (Connect T3 Code) or from the repository's Start work page. Nothing was changed.`,
    );
  }
  return expectOk(answer, what);
};

const listT3Environments: ToolDefinition = {
  name: "list_t3_environments",
  title: "Your T3 Code environments",
  description:
    "Lists the T3 Code environments the person has connected to the forge: machines running T3 Code where the forge can start a coding thread on a branch (set_branch_agent, or start_work with `t3_environment_id`). Each has an `id`, a `label` and a `status`; only a `connected` one can start a thread (`pending` and `error` need the person to sign in to it again from the forge's settings). Answered only for a person signed in to the forge in a browser: over a token it is refused, and the person picks the environment on the branch page instead.",
  inputSchema: object({}),
  outputSchema: output({ environments: LIST }, ["environments"]),
  readOnly: true,
  idempotent: true,
  async run(_input, cx) {
    const listed = record(
      t3Ok(await cx.api("GET", "/api/t3/environments"), "Listing your T3 Code environments"),
    );
    return {
      environments: (Array.isArray(listed["environments"]) ? listed["environments"] : []).map(
        (environment) =>
          pick(environment, ["id", "label", "status", "lastError", "lastUsedAt", "baseUrl"]),
      ),
    };
  },
};

const listT3Models: ToolDefinition = {
  name: "list_t3_models",
  title: "What a T3 Code environment can run",
  description:
    "Lists the providers and models a T3 Code environment can start a thread with, each model with its reasoning levels when it has them, and, given `repository`, the model its project for that repository runs by default (`default`). Use it to choose `t3_model` for set_branch_agent or start_work: pass `{ provider_id, model }` from here, with `reasoning: { option_id, level }` for a model that has levels. Leave the model out to use the project's default. Asks the environment itself, so it can take a few seconds or fail when the machine is offline.",
  inputSchema: object(
    {
      environment_id: ENVIRONMENT_ID,
      repository: {
        ...REPOSITORY,
        description: "The repository the thread is for, so its project's default is answered.",
      },
    },
    ["environment_id"],
  ),
  outputSchema: output({ providers: LIST, default: { type: ["object", "null"] } }, ["providers"]),
  readOnly: true,
  idempotent: true,
  async run(input, cx) {
    let query: Record<string, string> = {};
    if (input["repository"] !== undefined) {
      const [owner = "", name = ""] = repositoryPath(input["repository"], cx.origin)
        .replace(/^\/api\/repos\//, "")
        .split("/")
        .map((segment) => decodeURIComponent(segment));
      query = { owner, repo: name };
    }
    return record(
      t3Ok(
        await cx.api(
          "GET",
          `/api/t3/environments/${encode(String(input["environment_id"]))}/models`,
          { query },
        ),
        "Listing the environment's models",
      ),
    );
  },
};

const listT3Threads: ToolDefinition = {
  name: "list_t3_threads",
  title: "A T3 Code environment's threads",
  description:
    "Lists the threads in a T3 Code environment, the most recent first, with their project, for naming a thread that already runs as a branch's agent (set_branch_agent's `t3_thread_id`). `q` finds threads by words in their title. Not needed to start a new thread.",
  inputSchema: object(
    {
      environment_id: ENVIRONMENT_ID,
      q: { type: "string", description: "Words in the thread's title." },
    },
    ["environment_id"],
  ),
  outputSchema: output({ threads: LIST }, ["threads"]),
  readOnly: true,
  idempotent: true,
  async run(input, cx) {
    const listed = record(
      t3Ok(
        await cx.api(
          "GET",
          `/api/t3/environments/${encode(String(input["environment_id"]))}/threads`,
          { query: { q: string(input["q"]) } },
        ),
        "Listing the environment's threads",
      ),
    );
    return { threads: Array.isArray(listed["threads"]) ? listed["threads"] : [] };
  },
};

const setBranchAgent: ToolDefinition = {
  name: "set_branch_agent",
  title: "Hand a branch to an agent",
  description: [
    "Names the agent that writes a branch: the one its instructions go to, shown on its page. Replaces any agent it had.",
    "",
    "- With `t3_environment_id` (from list_t3_environments): a T3 Code thread on that machine. Without `t3_thread_id`, the forge starts a new thread there in the repository's project (cloning it on the machine the first time), with the branch's description as its task and `t3_model` (from list_t3_models) or the project's default model. The thread starts within a minute; get_branch's `state.agent` then has its `threadId`, or a `launchError`. With `t3_thread_id` (from list_t3_threads), a thread that already runs is named instead, and nothing is started.",
    "- Without it: you, this connection's agent, take the branch over, and its instructions are yours to answer.",
    "",
    "The environment has to be your own and signed in. Takes write access. disconnect_branch_agent removes the agent.",
  ].join("\n"),
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: BRANCH,
      t3_environment_id: ENVIRONMENT_ID,
      t3_model: {
        ...T3_MODEL,
        description: "For a new thread. The project's default when omitted.",
      },
      t3_thread_id: { type: "string", minLength: 1, description: "A thread that already runs." },
      agent_name: {
        type: "string",
        maxLength: 200,
        description: "What to call the agent on the page. A name is made when omitted.",
      },
      session: {
        type: "string",
        maxLength: 500,
        description: "Without `t3_environment_id`: your own id for this session or thread.",
      },
    },
    ["repository", "branch"],
  ),
  outputSchema: output({ url: { type: "string" }, agent: ANY_OBJECT, next: { type: "string" } }, [
    "agent",
  ]),
  readOnly: false,
  idempotent: false,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const environmentId = string(input["t3_environment_id"]);
    const threadId = string(input["t3_thread_id"]);
    if (
      environmentId === undefined &&
      (threadId !== undefined || input["t3_model"] !== undefined)
    ) {
      throw new ToolFailure("`t3_thread_id` and `t3_model` need `t3_environment_id`.");
    }
    const found = await pageOf(input, repo, cx);
    const named = string(input["agent_name"]);
    const model = threadId === undefined ? t3ModelOf(input["t3_model"]) : undefined;
    const agent =
      environmentId === undefined
        ? {
            kind: "mcp",
            displayName: (named ?? cx.clientName ?? "MCP client").slice(0, 200),
            ...(string(input["session"]) === undefined
              ? {}
              : { externalRefs: { session: input["session"] } }),
          }
        : {
            kind: "t3",
            displayName: (named ?? "T3 Code").slice(0, 200),
            t3EnvironmentId: environmentId,
            ...(threadId === undefined ? {} : { externalRefs: { threadId } }),
            ...(model === undefined ? {} : { t3Model: model }),
          };
    const set = record(
      expectOk(
        await cx.api("PUT", `${found.path}/agent`, { body: agent }),
        "Naming the branch's agent",
      ),
    );
    if (typeof found.page["id"] === "string") await cx.watch?.(found.page["id"]);
    return {
      url: pageUrl(cx.origin, repo, found.key),
      agent: record(set["agent"]),
      next:
        environmentId === undefined
          ? "You are the branch's agent: read list_instructions, record your work with record_trace and push."
          : threadId === undefined
            ? "A T3 Code thread is starting on that machine with the branch's description as its task. Call get_branch in a minute to see its threadId, or the launchError if it could not start."
            : "That T3 Code thread is now the branch's agent; its instructions are sent to it.",
    };
  },
};

const disconnectBranchAgent: ToolDefinition = {
  name: "disconnect_branch_agent",
  title: "Disconnect a branch's agent",
  description:
    "Disconnects the agent that writes a branch: instructions are no longer sent to it, and the page shows no agent. A T3 Code thread keeps running on its machine; only the link is removed. Takes write access.",
  inputSchema: object({ repository: REPOSITORY, branch: BRANCH }, ["repository", "branch"]),
  outputSchema: output({ disconnected: { type: "boolean" } }, ["disconnected"]),
  readOnly: false,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const found = await pageOf(input, repo, cx);
    expectOk(await cx.api("DELETE", `${found.path}/agent`), "Disconnecting the agent");
    return { disconnected: true };
  },
};

/**
 * `secretFiles` and the rules that go with them, when a branch has any, from
 * an answer that lists them. While the forge is still listing them the rules
 * come anyway, with `secretFilesPending`: there may be some.
 */
const secretsOf = (
  answer: Record<string, unknown>,
): { secretFiles?: unknown[]; secretRules?: readonly string[]; secretFilesPending?: true } => {
  const files = answer["secretFiles"];
  if (Array.isArray(files) && files.length > 0) {
    return { secretFiles: files, secretRules: GIT_SECRET_AGENT_RULES };
  }
  return answer["secretFilesPending"] === true
    ? { secretFilesPending: true, secretRules: GIT_SECRET_AGENT_RULES }
    : {};
};

const listCryptoAssets: ToolDefinition = {
  name: "list_crypto_assets",
  title: "A repository's cryptography inventory",
  description:
    "Lists the uses of public-key cryptography the forge's static scanner found on a repository's default branch: for each, the file and line, the algorithm (RSA, ECDSA, X25519, ML-KEM, ...), what it is used for, and its quantum status (`vulnerable`, `hybrid`, `pq`, `not-affected` or `unknown`). `priority` 1 is the most urgent to migrate (key exchange and long-lived encryption). Each asset is a static result with no model behind it, and it holds no key material: a committed private key is listed by its type and place only. Where a model has assessed an asset it also carries `assessment` (`source: \"ai\"`): whether the code is real, a test, documentation or vendored, what the key protects and for how long, and a migration step. An assessment is a second opinion beside the asset and never changes it, its status or the counts. Also answers the counts by status and priority and the scan they are of. Empty before a repository's first scan.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      status: {
        type: "string",
        enum: ["vulnerable", "hybrid", "pq", "not-affected", "unknown"],
        description: "Only assets of this quantum status. All when omitted.",
      },
      path: { type: "string", description: "Only files whose path contains this." },
      view: {
        type: "string",
        enum: ["open", "dismissed", "all"],
        description: "`open` (the default) leaves out what a person dismissed.",
      },
      cursor: { type: "string", description: "`nextCursor` of the previous answer." },
      limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 50." },
    },
    ["repository"],
  ),
  outputSchema: output(
    {
      assets: LIST,
      nextCursor: { type: ["string", "null"] },
      counts: ANY_OBJECT,
      scan: { type: ["object", "null"] },
    },
    ["assets"],
  ),
  readOnly: true,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const [inventory, listed] = await Promise.all([
      cx.api("GET", `${repo}/crypto`),
      cx.api("GET", `${repo}/crypto/assets`, {
        query: {
          status: input["status"] as string | undefined,
          path: input["path"] as string | undefined,
          view: input["view"] as string | undefined,
          cursor: input["cursor"] as string | undefined,
          limit: (input["limit"] as number | undefined) ?? 50,
        },
      }),
    ]);
    const summary = record(expectOk(inventory, "Reading the cryptography inventory"));
    const page = record(expectOk(listed, "Reading the cryptography inventory"));
    return {
      assets: Array.isArray(page["items"]) ? page["items"] : [],
      nextCursor: typeof page["nextCursor"] === "string" ? page["nextCursor"] : null,
      counts: record(summary["counts"]),
      scan: summary["scan"] === null ? null : record(summary["scan"]),
    };
  },
};

// What a thread waits on: an issue or a branch page, in this repository or another.

const THREAD_ISSUE = {
  type: "integer",
  minimum: 1,
  description: "An issue's number (`#12`). Give this or `branch`.",
} as const;

const THREAD_BRANCH = {
  ...BRANCH,
  description: `A branch page, by its branch. Give this or \`issue\`. ${BRANCH.description}`,
} as const;

/** The number of the thread a tool names by `issue` or by `branch`. */
const threadNumberOf = async (
  input: Readonly<Record<string, unknown>>,
  repo: string,
  cx: ToolContext,
): Promise<number> => {
  const issue = input["issue"];
  if (typeof issue === "number" && Number.isInteger(issue) && issue > 0) {
    if (input["branch"] !== undefined) throw new ToolFailure("Give `issue` or `branch`, not both.");
    return issue;
  }
  if (typeof input["branch"] !== "string" || input["branch"] === "") {
    throw new ToolFailure("Give `issue` (a number) or `branch`.");
  }
  const found = await pageOf(input, repo, cx);
  const number = found.page["number"];
  if (typeof number !== "number") throw new ToolFailure("The branch page has no number.");
  return number;
};

const BLOCKS_ANSWER = output(
  {
    blockedBy: LIST,
    blocking: LIST,
    openBlockers: { type: "integer" },
    hiddenOpenBlockers: { type: "integer" },
    canEdit: { type: "boolean" },
  },
  ["blockedBy", "blocking", "openBlockers"],
);

const listBlockers: ToolDefinition = {
  name: "list_blockers",
  title: "What a thread waits on",
  description:
    "Lists what an issue or a branch page waits on (`blockedBy`) and what waits on it (`blocking`), in its own repository and others. While any thread it waits on is open, a branch page cannot merge (get_mergeability's `blocked` blocker); it can once each is closed, or merged for a branch page. A blocker in a repository you cannot read is listed with `thread: null` while it is open. Each link's `id` is what remove_blocker takes.",
  inputSchema: object({ repository: REPOSITORY, issue: THREAD_ISSUE, branch: THREAD_BRANCH }, [
    "repository",
  ]),
  outputSchema: BLOCKS_ANSWER,
  readOnly: true,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const number = await threadNumberOf(input, repo, cx);
    return record(
      expectOk(await cx.api("GET", `${repo}/issues/${number}/blocks`), "Reading what it waits on"),
    );
  },
};

const addBlocker: ToolDefinition = {
  name: "add_blocker",
  title: "Mark a thread as waiting on another",
  description:
    "Marks an issue or a branch page (`issue` or `branch` in `repository`) as waiting on another thread (`blocker_issue` or `blocker_branch`, in `blocker_repository` when it is another repository). While the blocker is open, the waiting branch page cannot merge: use it when a change needs another change, here or in another repository, to land first. Refused with `blocks_cycle` when the blocker already waits on this thread, and with `issue_not_found` when the blocker does not exist or you cannot read it. Takes the waiting thread's author or triage access, and read access to the blocker's repository.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      issue: THREAD_ISSUE,
      branch: THREAD_BRANCH,
      blocker_repository: {
        ...REPOSITORY,
        description: `The blocker's repository, when it is not \`repository\`. ${REPOSITORY.description}`,
      },
      blocker_issue: {
        ...THREAD_ISSUE,
        description: "The blocker, when it is an issue: its number. Give this or `blocker_branch`.",
      },
      blocker_branch: {
        ...BRANCH,
        description: `The blocker, when it is a branch page: its branch. Give this or \`blocker_issue\`. ${BRANCH.description}`,
      },
    },
    ["repository"],
  ),
  outputSchema: BLOCKS_ANSWER,
  readOnly: false,
  idempotent: false,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const number = await threadNumberOf(input, repo, cx);
    const otherName = string(input["blocker_repository"]);
    const otherRepo = otherName === undefined ? repo : repositoryPath(otherName, cx.origin);
    const blockerIssue = input["blocker_issue"];
    const blockerBranch = string(input["blocker_branch"]);
    if ((blockerIssue === undefined) === (blockerBranch === undefined)) {
      throw new ToolFailure("Give `blocker_issue` (a number) or `blocker_branch`.");
    }
    // The API takes the other repository as `owner/name`, which its path already spells.
    const fullName = otherRepo
      .slice("/api/repos/".length)
      .split("/")
      .map((part) => decodeURIComponent(part))
      .join("/");
    return record(
      expectOk(
        await cx.api("POST", `${repo}/issues/${number}/blocks`, {
          body: {
            ...(otherName === undefined ? {} : { repository: fullName }),
            ...(blockerBranch === undefined
              ? { number: blockerIssue }
              : { branch: shortBranch(blockerBranch) }),
          },
        }),
        "Marking what it waits on",
      ),
    );
  },
};

const removeBlocker: ToolDefinition = {
  name: "remove_blocker",
  title: "Stop a thread waiting on another",
  description:
    "Removes one of the links list_blockers lists under `blockedBy`, by its `id`: the thread no longer waits on that one, and a branch page it held can merge. Takes the waiting thread's author or triage access.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      issue: THREAD_ISSUE,
      branch: THREAD_BRANCH,
      block_id: {
        type: "string",
        minLength: 1,
        description: "The link's `id`, from list_blockers.",
      },
    },
    ["repository", "block_id"],
  ),
  outputSchema: BLOCKS_ANSWER,
  readOnly: false,
  idempotent: false,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const number = await threadNumberOf(input, repo, cx);
    const id = string(input["block_id"]);
    if (id === undefined) throw new ToolFailure("Give `block_id`.");
    return record(
      expectOk(
        await cx.api("DELETE", `${repo}/issues/${number}/blocks/${encode(id)}`),
        "Removing what it waits on",
      ),
    );
  },
};

const getHosting: ToolDefinition = {
  name: "get_hosting",
  title: "Read Ombud Hosting status",
  description:
    "Reads a repository's Ombud Hosting configuration: whether hosting is enabled, its production URL, branch previews, recent deployments, databases, custom domains, and configured environment variable keys (secret values are never returned). Call it before setting hosting secrets or triggering a deploy.",
  inputSchema: object({ repository: REPOSITORY }, ["repository"]),
  outputSchema: output({ hosting: ANY_OBJECT }, ["hosting"]),
  readOnly: true,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    return {
      hosting: record(
        expectOk(await cx.api("GET", `${repo}/hosting`), "Reading Ombud Hosting status"),
      ),
    };
  },
};

const setHostingEnvVar: ToolDefinition = {
  name: "set_hosting_env_var",
  title: "Set an Ombud Hosting environment variable or secret",
  description:
    "Creates or updates an encrypted environment variable or secret on Ombud Hosting for a repository (`all`, `production`, or `preview`). For random secrets (such as `BETTER_AUTH_SECRET`, session keys, or signing keys), pass `generate` (`base64_32`, `hex_32`, or `hex_64`) instead of `value` so the forge generates and encrypts the secret server-side without it ever entering chat text. Needs admin access to the repository.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      key: {
        type: "string",
        minLength: 1,
        maxLength: 128,
        description:
          "Environment variable name (letters, digits, underscores), e.g. `BETTER_AUTH_SECRET`.",
      },
      environment: {
        type: "string",
        enum: ["all", "production", "preview"],
        description:
          "Which hosting environments receive this variable. Defaults to `all` (production and branch previews).",
      },
      value: {
        type: "string",
        maxLength: 32_000,
        description:
          "Plain value for non-secret config or computed values. Omit when using `generate`.",
      },
      generate: {
        type: "string",
        enum: ["base64_32", "hex_32", "hex_64"],
        description:
          "Generate a cryptographically random secret on the server (`base64_32` = `openssl rand -base64 32`, `hex_32` = 32 random bytes as hex, `hex_64` = 64 random bytes as hex). Preferred for random secrets so no value enters chat history.",
      },
      is_secret: {
        type: "boolean",
        description: "Mark as secret (default true; always true when `generate` is set).",
      },
    },
    ["repository", "key"],
  ),
  outputSchema: output({ envVar: ANY_OBJECT }, ["envVar"]),
  readOnly: false,
  idempotent: true,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const key = string(input["key"]);
    if (!key) throw new ToolFailure("Give `key`.");
    const generate = string(input["generate"]);
    const value = typeof input["value"] === "string" ? input["value"] : undefined;
    if (!generate && value === undefined) {
      throw new ToolFailure("Give either `generate` (for a random secret) or `value`.");
    }
    const environment = string(input["environment"]) ?? "all";
    const isSecret = typeof input["is_secret"] === "boolean" ? input["is_secret"] : true;
    return {
      envVar: record(
        expectOk(
          await cx.api("POST", `${repo}/hosting/env`, {
            body: {
              key,
              environment,
              isSecret: generate ? true : isSecret,
              ...(generate ? { generate } : { value }),
            },
          }),
          "Setting Ombud Hosting environment variable",
        ),
      ),
    };
  },
};

const triggerHostingDeploy: ToolDefinition = {
  name: "trigger_hosting_deploy",
  title: "Trigger an Ombud Hosting deployment",
  description:
    "Queues a fresh Ombud Hosting deployment for a branch (or the repository's default branch when omitted), for example after setting new hosting secrets or environment variables so the running preview or production worker picks them up. Needs write access to the repository.",
  inputSchema: object(
    {
      repository: REPOSITORY,
      branch: {
        type: "string",
        minLength: 1,
        maxLength: 255,
        description: "Branch name to deploy. Uses the repository's default branch when omitted.",
      },
    },
    ["repository"],
  ),
  outputSchema: output({ deployment: ANY_OBJECT }, ["deployment"]),
  readOnly: false,
  idempotent: false,
  async run(input, cx) {
    const repo = repositoryPath(input["repository"], cx.origin);
    const branch = string(input["branch"]);
    return {
      deployment: record(
        expectOk(
          await cx.api("POST", `${repo}/hosting/deploy`, {
            body: {
              ...(branch === undefined ? {} : { branch: shortBranch(branch) }),
            },
          }),
          "Triggering Ombud Hosting deployment",
        ),
      ),
    };
  },
};

/** Every tool, in the order `tools/list` gives them. */
export const TOOLS: readonly ToolDefinition[] = [
  whoami,
  listMyBranches,
  getBranch,
  getVersionDiff,
  recordTrace,
  listInstructions,
  markInstructionDelivered,
  markInstructionAnswered,
  markRevisionDone,
  listDeploySteps,
  addDeploySteps,
  updateDeployStep,
  removeDeployStep,
  markReadyWhenChecksPass,
  listFindings,
  reportFinding,
  startWork,
  uploadMedia,
  addPreview,
  // The branch page, as a person uses it.
  listBranchPages,
  proposeBranch,
  updateBranchPage,
  setDraft,
  closeBranchPage,
  reopenBranchPage,
  listBranchComments,
  commentOnBranch,
  listReviewThreads,
  replyToThread,
  resolveThread,
  listReviews,
  submitReview,
  discardPendingReview,
  dismissReview,
  markVersionReviewed,
  dismissFinding,
  reopenFinding,
  overrideFindings,
  listReviewRuns,
  requestReviewRun,
  sendInstruction,
  withdrawInstruction,
  listBlockers,
  addBlocker,
  removeBlocker,
  getMergeability,
  mergeBranch,
  updateBranchFromBase,
  restoreBranch,
  deleteBranch,
  // Handing a branch to an agent, T3 Code's on the person's own machines included.
  listT3Environments,
  listT3Models,
  listT3Threads,
  setBranchAgent,
  disconnectBranchAgent,
  // What a repository uses, read off its default branch with no model.
  listCryptoAssets,
  // Ombud Hosting: inspect status, set encrypted env vars/secrets, and redeploy.
  getHosting,
  setHostingEnvVar,
  triggerHostingDeploy,
];
