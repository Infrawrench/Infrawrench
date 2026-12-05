/**
 * As much of GitHub's REST API as a link's run reads and writes: issues,
 * their comments, pull requests and commit statuses, over the token the
 * run holds (the forge's GitHub App installation, or a person's own token
 * when they write as themselves).
 *
 * Built on the issue import's client (`import/github.ts`): the same one
 * host, no redirect followed, a rate limit as an answer rather than an
 * error (`{ kind: "wait" }`), lenient decoding, and errors that carry a
 * status and a fixed sentence and nothing GitHub said.
 */
import { Option, Schema } from "effect";
import {
  GITHUB_API,
  GITHUB_API_VERSION,
  GITHUB_PAGE_SIZE,
  type GitHubAnswer,
  GitHubError,
  type GitHubFetch,
  errorKind,
  hasNextPage,
  rateLimitWait,
  rateOf,
} from "../import/github";

const USER_AGENT = "infrawrench-git-sync";
const REQUEST_TIMEOUT_MS = 15_000;

const lenient = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema));

const User = Schema.Struct({
  id: lenient(Schema.Finite),
  login: Schema.String,
  type: lenient(Schema.String),
});
export type GhUser = typeof User.Type;

const Label = Schema.Union([
  Schema.String,
  Schema.Struct({
    name: Schema.String,
    color: lenient(Schema.String),
    description: lenient(Schema.String),
  }),
]);

const Issue = Schema.Struct({
  id: Schema.Finite,
  number: Schema.Finite,
  title: Schema.String,
  body: lenient(Schema.String),
  state: Schema.String,
  state_reason: lenient(Schema.String),
  user: lenient(User),
  labels: lenient(Schema.Array(Label)),
  locked: lenient(Schema.Boolean),
  html_url: lenient(Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String,
  closed_at: lenient(Schema.String),
  pull_request: Schema.optional(Schema.Unknown),
});
export type GhIssue = typeof Issue.Type;

const Comment = Schema.Struct({
  id: Schema.Finite,
  body: lenient(Schema.String),
  user: lenient(User),
  html_url: lenient(Schema.String),
  issue_url: Schema.String,
  created_at: Schema.String,
  updated_at: Schema.String,
});
export type GhComment = typeof Comment.Type;

const PullSide = Schema.Struct({
  ref: Schema.String,
  sha: Schema.String,
  repo: lenient(Schema.Struct({ id: Schema.Finite })),
});

const Pull = Schema.Struct({
  number: Schema.Finite,
  state: Schema.String,
  draft: lenient(Schema.Boolean),
  merged: lenient(Schema.Boolean),
  head: PullSide,
  base: PullSide,
});
export type GhPull = typeof Pull.Type;

export type GhLabel = typeof Label.Type;

/** A label's name, whichever form GitHub gave it in. */
export const labelName = (label: GhLabel): string =>
  typeof label === "string" ? label : label.name;

/** A label's colour (six hex digits), when GitHub gave one. */
export const labelColor = (label: GhLabel): string | null =>
  typeof label === "string" ? null : (label.color ?? null);

export interface GithubRest {
  readonly requests: () => number;
  /** Issues and pull requests changed at or after `since`, oldest change first. */
  issuesChanged(since: string | null, page: number): Promise<GitHubAnswer<readonly GhIssue[]>>;
  /** Every comment changed at or after `since`, oldest change first. */
  commentsChanged(since: string | null, page: number): Promise<GitHubAnswer<readonly GhComment[]>>;
  issue(number: number): Promise<GitHubAnswer<GhIssue | null>>;
  createIssue(fields: {
    readonly title: string;
    readonly body: string;
    readonly labels: readonly string[];
  }): Promise<GitHubAnswer<GhIssue>>;
  updateIssue(
    number: number,
    fields: {
      readonly title: string;
      readonly body: string;
      readonly state: "open" | "closed";
      readonly stateReason: string | null;
      readonly labels: readonly string[];
    },
  ): Promise<GitHubAnswer<GhIssue>>;
  comment(id: number): Promise<GitHubAnswer<GhComment | null>>;
  createComment(number: number, body: string): Promise<GitHubAnswer<GhComment>>;
  updateComment(id: number, body: string): Promise<GitHubAnswer<GhComment>>;
  /** True when it was there to delete. */
  deleteComment(id: number): Promise<GitHubAnswer<boolean>>;
  pull(number: number): Promise<GitHubAnswer<GhPull | null>>;
  /** Null when GitHub refused it (422: no commits between the branches, or one is open already). */
  createPull(fields: {
    readonly title: string;
    readonly body: string;
    readonly head: string;
    readonly base: string;
    readonly draft: boolean;
  }): Promise<GitHubAnswer<GhPull | null>>;
  /** The open pull request whose head is this branch of the repository itself, if there is one. */
  openPullForBranch(owner: string, branch: string): Promise<GitHubAnswer<GhPull | null>>;
  /** False when GitHub does not have the commit (or refused the status). */
  createStatus(
    sha: string,
    status: {
      readonly state: "pending" | "success" | "failure" | "error";
      readonly context: string;
      readonly description: string | null;
      readonly targetUrl: string | null;
    },
  ): Promise<GitHubAnswer<boolean>>;
}

export interface GithubRestOptions {
  readonly owner: string;
  readonly name: string;
  readonly token: string;
  readonly fetch: GitHubFetch;
  readonly now?: () => number;
}

type Query = Readonly<Record<string, string | number | null | undefined>>;

export const makeGithubRest = (options: GithubRestOptions): GithubRest => {
  const now = options.now ?? Date.now;
  const repo = `/repos/${encodeURIComponent(options.owner)}/${encodeURIComponent(options.name)}`;
  let requests = 0;

  const call = async <S extends Schema.Top & { readonly DecodingServices: never }>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    query: Query,
    body: unknown,
    schema: S,
    /** Statuses answered with a value instead of an error. */
    soft: Readonly<Record<number, () => S["Type"]>> = {},
  ): Promise<GitHubAnswer<S["Type"]>> => {
    const url = new URL(GITHUB_API + path);
    for (const [key, value] of Object.entries(query)) {
      if (value !== null && value !== undefined) url.searchParams.set(key, String(value));
    }
    requests++;
    let response: Response;
    try {
      response = await options.fetch(url.toString(), {
        method,
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          authorization: `Bearer ${options.token}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": GITHUB_API_VERSION,
          "user-agent": USER_AGENT,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new GitHubError("unavailable", 0);
    }
    const { status, headers } = response;
    if (status < 200 || status >= 300) {
      let message = "";
      if (status === 403 || status === 429) {
        try {
          const decoded = Schema.decodeUnknownOption(Schema.Struct({ message: Schema.String }))(
            await response.json(),
          );
          message = Option.isSome(decoded) ? decoded.value.message : "";
        } catch {
          message = "";
        }
      } else {
        await response.body?.cancel().catch(() => {});
      }
      const wait = rateLimitWait(status, headers, message, now());
      if (wait) return { kind: "wait", ...wait };
      const fallback = soft[status];
      if (fallback) return { kind: "ok", value: fallback(), more: false, rate: rateOf(headers) };
      throw new GitHubError(errorKind(status), status);
    }
    if (status === 204) {
      return { kind: "ok", value: true as S["Type"], more: false, rate: rateOf(headers) };
    }
    let json: unknown;
    try {
      json = await response.json();
    } catch {
      throw new GitHubError("invalid", status);
    }
    const decoded = Schema.decodeUnknownOption(schema)(json);
    if (Option.isNone(decoded)) throw new GitHubError("invalid", status);
    const value: S["Type"] = decoded.value;
    const next = hasNextPage(headers.get("link"));
    return {
      kind: "ok",
      value,
      more: next ?? (Array.isArray(value) && value.length >= GITHUB_PAGE_SIZE),
      rate: rateOf(headers),
    };
  };

  return {
    requests: () => requests,
    issuesChanged: (since, page) =>
      call(
        "GET",
        `${repo}/issues`,
        {
          state: "all",
          sort: "updated",
          direction: "asc",
          per_page: GITHUB_PAGE_SIZE,
          page,
          since,
        },
        undefined,
        Schema.Array(Issue),
      ),
    commentsChanged: (since, page) =>
      call(
        "GET",
        `${repo}/issues/comments`,
        { sort: "updated", direction: "asc", per_page: GITHUB_PAGE_SIZE, page, since },
        undefined,
        Schema.Array(Comment),
      ),
    issue: (number) =>
      call("GET", `${repo}/issues/${number}`, {}, undefined, Schema.NullOr(Issue), {
        404: () => null,
        410: () => null,
      }),
    createIssue: (fields) =>
      call("POST", `${repo}/issues`, {}, { ...fields, labels: [...fields.labels] }, Issue),
    updateIssue: (number, fields) =>
      call(
        "PATCH",
        `${repo}/issues/${number}`,
        {},
        {
          title: fields.title,
          body: fields.body,
          state: fields.state,
          ...(fields.state === "closed" && fields.stateReason !== null
            ? { state_reason: fields.stateReason }
            : {}),
          labels: [...fields.labels],
        },
        Issue,
      ),
    comment: (id) =>
      call("GET", `${repo}/issues/comments/${id}`, {}, undefined, Schema.NullOr(Comment), {
        404: () => null,
      }),
    createComment: (number, body) =>
      call("POST", `${repo}/issues/${number}/comments`, {}, { body }, Comment),
    updateComment: (id, body) =>
      call("PATCH", `${repo}/issues/comments/${id}`, {}, { body }, Comment),
    deleteComment: (id) =>
      call("DELETE", `${repo}/issues/comments/${id}`, {}, undefined, Schema.Boolean, {
        404: () => false,
      }),
    pull: (number) =>
      call("GET", `${repo}/pulls/${number}`, {}, undefined, Schema.NullOr(Pull), {
        404: () => null,
      }),
    createPull: (fields) =>
      call("POST", `${repo}/pulls`, {}, fields, Schema.NullOr(Pull), { 422: () => null }),
    openPullForBranch: async (owner, branch) => {
      const answer = await call(
        "GET",
        `${repo}/pulls`,
        { state: "open", head: `${owner}:${branch}`, per_page: 1 },
        undefined,
        Schema.Array(Pull),
      );
      return answer.kind === "ok" ? { ...answer, value: answer.value[0] ?? null } : answer;
    },
    createStatus: async (sha, status) => {
      const answer = await call(
        "POST",
        `${repo}/statuses/${encodeURIComponent(sha)}`,
        {},
        {
          state: status.state,
          context: status.context,
          ...(status.description !== null ? { description: status.description.slice(0, 140) } : {}),
          ...(status.targetUrl !== null ? { target_url: status.targetUrl } : {}),
        },
        Schema.Unknown,
        { 404: () => null, 422: () => null },
      );
      return answer.kind === "ok" ? { ...answer, value: answer.value !== null } : answer;
    },
  };
};
