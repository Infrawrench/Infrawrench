/**
 * Which part of the Worker a request is for. One function over the path, so
 * the split between the JSON API, sign-in, the Git transports and the UI is
 * stated once and tested without any of them.
 *
 * | Path                                         | Route             |
 * | -------------------------------------------- | ----------------- |
 * | `POST /api/repos/:owner/:repo/chats/:id/turn` | `chat-turn`     |
 * | `/api`, `/api/...`                           | `api`             |
 * | `/auth/sign-in`, `/callback`, `/sign-out`    | `auth`            |
 * | `/auth/t3/callback`, `/auth/github/callback` | `auth`            |
 * | `/:owner/:repo.git/...`                      | `smart-http`      |
 * | `/:owner/:repo/raw/...`                      | `raw`             |
 * | `/:owner/:repo/archive/...`                  | `archive`         |
 * | `/:owner/:repo/terraform/:workspace/state..` | `terraform-state` |
 * | `/:owner/:repo/terraform/:workspace/runs/:id/plan` | `terraform-plan` |
 * | `/:owner/:repo/uploads`                      | `upload`          |
 * | `/-/image`                                   | `image-proxy`     |
 * | `/-/avatar/:namespaceId/:name`               | `avatar`          |
 * | `/-/uploads/:repositoryId/:name`             | `upload-file`     |
 * | `/-/previews/:repositoryId/:name`            | `preview-file`    |
 * | `/-/og/:version[/...]`                       | `og-image`        |
 * | `/-/ci/secret-files[/list]`                  | `ci-secret-files` |
 * | `/-/github/webhook`                          | `github-webhook`  |
 * | `/mcp`                                       | `mcp`             |
 * | `/oauth/authorize`, `/token`, `/register`, `/revoke` | `oauth`   |
 * | `/.well-known/...`                           | `well-known`      |
 * | everything else                              | `assets` (the UI) |
 *
 * A page of the UI is its shell, `index.html`, with the page's link preview
 * tags put in by `Routes.page` (`og/mount.ts`) when it is wired.
 *
 * The Git and Terraform routes are the storage's to serve. Until they exist
 * {@link serve} answers them 503 rather than the UI's shell, so `git clone`
 * and `terraform init` fail saying why.
 */
import {
  AUTH_MD_PATH,
  AUTH_PATHS,
  AVATAR_PATH,
  CI_SECRET_FILES_PATH,
  GITHUB_WEBHOOK_PATH,
  IMAGE_PROXY_PATH,
  MCP_PATH,
  OAUTH_PATHS,
  OG_IMAGE_PATH,
  UPLOADS_SEGMENT,
  UPLOAD_FILE_PATH,
  HTML_PREVIEW_PATH,
} from "@infrawrench/git-contract/urls";
import { LEGACY_SITE_HOSTS, siteOrigin, type Env } from "../env";
import { requestIdOf, withSecurityHeaders } from "./security-headers";
import { admissionFor } from "./admission";
import { describeError, redact } from "./log";

/** `owner` and `repo` as the path spelled them (`repo` without its `.git`). */
export interface RepoPath {
  readonly owner: string;
  readonly repo: string;
  /** The segments after the route's own, not decoded. */
  readonly rest: readonly string[];
}

export type Route =
  | { readonly kind: "api" }
  | {
      readonly kind: "chat-turn";
      readonly owner: string;
      readonly repo: string;
      readonly chatId: string;
    }
  | {
      readonly kind: "auth";
      readonly action:
        "sign-in" | "callback" | "sign-out" | "t3-callback" | "github-callback" | "preview";
    }
  | ({ readonly kind: "smart-http" } & RepoPath)
  | ({ readonly kind: "raw" } & RepoPath)
  | ({ readonly kind: "archive" } & RepoPath)
  | ({ readonly kind: "terraform-state"; readonly workspace: string } & RepoPath)
  | ({
      readonly kind: "terraform-plan";
      readonly workspace: string;
      readonly runId: string;
    } & RepoPath)
  | { readonly kind: "image-proxy" }
  | { readonly kind: "avatar" }
  | ({ readonly kind: "upload" } & RepoPath)
  | { readonly kind: "upload-file" }
  | { readonly kind: "preview-file" }
  | { readonly kind: "og-image" }
  | { readonly kind: "ci-secret-files"; readonly action: "read" | "list" }
  | { readonly kind: "github-webhook" }
  | { readonly kind: "auth-md" }
  | { readonly kind: "mcp" }
  | { readonly kind: "oauth"; readonly action: "authorize" | "token" | "register" | "revoke" }
  | { readonly kind: "well-known" }
  | { readonly kind: "assets" }
  | { readonly kind: "not-found" };

const decode = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

export const routeOf = (pathname: string): Route => {
  const segments = pathname.split("/").filter((segment) => segment !== "");
  const [first, second, third] = segments;
  if (first === "api") {
    // A chat's turn streams for minutes, so it is not one of the JSON API's
    // endpoints (`chat/route.ts`, contract `chatTurnPath`).
    if (
      segments.length === 7 &&
      second === "repos" &&
      segments[4] === "chats" &&
      segments[6] === "turn"
    ) {
      return {
        kind: "chat-turn",
        owner: decode(third ?? ""),
        repo: decode(segments[3] ?? ""),
        chatId: decode(segments[5] ?? ""),
      };
    }
    return { kind: "api" };
  }
  // A namespace cannot be called `-` (client-core `git-names.ts`).
  if (first === "-") {
    if (pathname === IMAGE_PROXY_PATH) return { kind: "image-proxy" };
    if (pathname.startsWith(`${AVATAR_PATH}/`)) return { kind: "avatar" };
    if (pathname.startsWith(`${UPLOAD_FILE_PATH}/`)) return { kind: "upload-file" };
    if (pathname.startsWith(`${HTML_PREVIEW_PATH}/`)) return { kind: "preview-file" };
    if (pathname.startsWith(`${OG_IMAGE_PATH}/`)) return { kind: "og-image" };
    if (pathname === CI_SECRET_FILES_PATH) return { kind: "ci-secret-files", action: "read" };
    if (pathname === `${CI_SECRET_FILES_PATH}/list`) {
      return { kind: "ci-secret-files", action: "list" };
    }
    if (pathname === GITHUB_WEBHOOK_PATH) return { kind: "github-webhook" };
    return { kind: "not-found" };
  }
  if (first === "auth") {
    if (pathname === AUTH_PATHS.signIn) return { kind: "auth", action: "sign-in" };
    if (pathname === AUTH_PATHS.callback) return { kind: "auth", action: "callback" };
    if (pathname === AUTH_PATHS.signOut) return { kind: "auth", action: "sign-out" };
    if (pathname === AUTH_PATHS.t3Callback) return { kind: "auth", action: "t3-callback" };
    if (pathname === AUTH_PATHS.githubCallback) return { kind: "auth", action: "github-callback" };
    if (pathname === "/auth/preview") return { kind: "auth", action: "preview" };
    return { kind: "not-found" };
  }
  // Agent authentication and temporary org/user migration guide (`auth/auth-md.ts`).
  if (pathname === AUTH_MD_PATH) return { kind: "auth-md" };
  // A namespace cannot be called `.well-known`, `mcp` or `oauth` (client-core
  // `git-names.ts`), so none of these is ever a person's page.
  if (first === ".well-known") return { kind: "well-known" };
  if (first === "mcp") {
    return pathname === MCP_PATH || pathname === `${MCP_PATH}/`
      ? { kind: "mcp" }
      : { kind: "not-found" };
  }
  if (first === "oauth") {
    if (pathname === OAUTH_PATHS.authorize) return { kind: "oauth", action: "authorize" };
    if (pathname === OAUTH_PATHS.token) return { kind: "oauth", action: "token" };
    if (pathname === OAUTH_PATHS.register) return { kind: "oauth", action: "register" };
    if (pathname === OAUTH_PATHS.revoke) return { kind: "oauth", action: "revoke" };
    return { kind: "not-found" };
  }
  if (first === undefined || second === undefined) return { kind: "assets" };
  const owner = decode(first);
  if (second.toLowerCase().endsWith(".git")) {
    return {
      kind: "smart-http",
      owner,
      repo: decode(second).slice(0, -4),
      rest: segments.slice(2),
    };
  }
  const repo = decode(second);
  if (third === "raw") return { kind: "raw", owner, repo, rest: segments.slice(3) };
  if (third === "archive") return { kind: "archive", owner, repo, rest: segments.slice(3) };
  // Uploading an image or a video to attach to text (`uploads/route.ts`).
  if (third === UPLOADS_SEGMENT && segments.length === 3) {
    return { kind: "upload", owner, repo, rest: [] };
  }
  if (third === "terraform" && segments[4] === "state") {
    return {
      kind: "terraform-state",
      owner,
      repo,
      workspace: decode(segments[3] ?? ""),
      rest: segments.slice(5),
    };
  }
  // A run's job posts its plan here, and the app reads what it prices (`terraform/route.ts`).
  if (
    third === "terraform" &&
    segments[4] === "runs" &&
    segments[6] === "plan" &&
    segments.length === 7
  ) {
    return {
      kind: "terraform-plan",
      owner,
      repo,
      workspace: decode(segments[3] ?? ""),
      runId: decode(segments[5] ?? ""),
      rest: [],
    };
  }
  return { kind: "assets" };
};

export interface Ctx {
  waitUntil(promise: Promise<unknown>): void;
}

type Handler<R> = (request: Request, env: Env, ctx: Ctx, route: R) => Promise<Response>;

/** What `src/index.ts` wires in. Each is one module of the Worker. */
export interface Routes {
  readonly api: Handler<Extract<Route, { kind: "api" }>>;
  readonly auth: Handler<Extract<Route, { kind: "auth" }>>;
  /** `POST /api/repos/:owner/:repo/chats/:id/turn`: one turn of a chat, streamed (`chat/route.ts`). */
  readonly chatTurn?: Handler<Extract<Route, { kind: "chat-turn" }>>;
  /**
   * INSERTION POINT (storage): `/<owner>/<repo>.git/info/refs`,
   * `git-upload-pack`, `git-receive-pack`. Resolve the repository and the
   * principal (`auth/authenticate.ts`, `auth/repo-access.ts`; job tokens per
   * NOTES-ci.md section 2), then hand the body to the repository's Durable
   * Object.
   */
  readonly smartHttp?: Handler<Extract<Route, { kind: "smart-http" }>>;
  /** INSERTION POINT (storage): `/<owner>/<repo>/raw/<ref>/<path>` (`urls.ts`, NOTES-ci.md section 3). */
  readonly raw?: Handler<Extract<Route, { kind: "raw" }>>;
  /** INSERTION POINT (storage): `/<owner>/<repo>/archive/<ref>.tar.gz|.zip` (`?token=` on this route alone). */
  readonly archive?: Handler<Extract<Route, { kind: "archive" }>>;
  /**
   * INSERTION POINT (Terraform): `/<owner>/<repo>/terraform/<workspace>/state`
   * with `/lock` and `/unlock`, over `@infrawrench/git-terraform`'s
   * `handleStateRequest`.
   */
  readonly terraformState?: Handler<Extract<Route, { kind: "terraform-state" }>>;
  /** `/<owner>/<repo>/terraform/<workspace>/runs/<run id>/plan`: a run's plan, posted by its job. */
  readonly terraformPlan?: Handler<Extract<Route, { kind: "terraform-plan" }>>;
  /** `/-/image?url=`: an image from another site (`images/proxy.ts`). */
  readonly imageProxy?: Handler<Extract<Route, { kind: "image-proxy" }>>;
  /** `/-/avatar/<namespace id>/<name>`: an organisation's uploaded picture (`images/avatar.ts`). */
  readonly avatar?: Handler<Extract<Route, { kind: "avatar" }>>;
  /** `POST /<owner>/<repo>/uploads`: an image or a video to attach to text (`uploads/route.ts`). */
  readonly upload?: Handler<Extract<Route, { kind: "upload" }>>;
  /** `/-/uploads/<repository id>/<name>`: an uploaded file, for its repository's readers (`uploads/route.ts`). */
  readonly uploadFile?: Handler<Extract<Route, { kind: "upload-file" }>>;
  /** `/-/previews/<repository id>/<name>`: an HTML preview, into a sandboxed frame on a branch page (`previews/route.ts`). */
  readonly previewFile?: Handler<Extract<Route, { kind: "preview-file" }>>;
  /** `/-/og/<version>/...`: a page's link preview image (`og/mount.ts`). */
  readonly ogImage?: Handler<Extract<Route, { kind: "og-image" }>>;
  /** `/-/ci/secret-files[/list]`: a CI run's secret files, for the app (`ci/mount.ts`). */
  readonly ciSecretFiles?: Handler<Extract<Route, { kind: "ci-secret-files" }>>;
  /** `/-/github/webhook`: the forge's GitHub App's webhooks (`github/webhook.ts`). */
  readonly githubWebhook?: Handler<Extract<Route, { kind: "github-webhook" }>>;
  /**
   * A page of the UI: its shell as the asset layer answered it, given back
   * with the page's link preview tags (`og/mount.ts`). Only a `GET` the shell
   * answered `200` with HTML comes here. Without it the shell goes out as built.
   */
  readonly page?: (request: Request, env: Env, ctx: Ctx, shell: Response) => Promise<Response>;
  /** `/auth.md`: agent guide for temporary orgs/users and migrations (`auth/auth-md.ts`). */
  readonly authMd?: Handler<Extract<Route, { kind: "auth-md" }>>;
  /** `/mcp`: the MCP server agents connect to (`mcp/http.ts`). */
  readonly mcp?: Handler<Extract<Route, { kind: "mcp" }>>;
  /** `/oauth/...`: the authorization server MCP clients sign in through (`mcp/oauth/`). */
  readonly oauth?: Handler<Extract<Route, { kind: "oauth" }>>;
  /** `/.well-known/...`: where a client finds the two above (`mcp/oauth/endpoints.ts`). */
  readonly wellKnown?: Handler<Extract<Route, { kind: "well-known" }>>;
}

const text = (body: string, status: number, headers: Record<string, string> = {}): Response =>
  new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", ...headers },
  });

const notReady = (what: string): Response =>
  text(`${what} is not available yet\n`, 503, { "retry-after": "60", "cache-control": "no-store" });

const isShell = (response: Response): boolean =>
  response.status === 200 &&
  (response.headers.get("content-type") ?? "").toLowerCase().startsWith("text/html");

/** The built UI, with `index.html` for a path that is one of its routes. */
const assets = async (request: Request, env: Env, ctx: Ctx, routes: Routes): Promise<Response> => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return text("Method Not Allowed\n", 405, { allow: "GET, HEAD" });
  }
  if (!env.ASSETS) return text("Not Found\n", 404);
  const page = request.method === "GET" ? routes.page : undefined;
  // A page's shell differs by path once its tags are in, so it is asked for
  // whole: a `304` for `index.html` would keep another page's tags.
  const asked = page ? withoutConditionals(request) : request;
  // The `assets` binding's `not_found_handling: "single-page-application"`
  // answers `index.html` for a navigation to a path it has no file for.
  const response = (await env.ASSETS.fetch(asked as never)) as unknown as Response;
  return page && isShell(response) ? page(request, env, ctx, response) : response;
};

const withoutConditionals = (request: Request): Request => {
  const headers = new Headers(request.headers);
  headers.delete("if-none-match");
  headers.delete("if-modified-since");
  return new Request(request.url, { method: request.method, headers });
};

const dispatch = (request: Request, env: Env, ctx: Ctx, routes: Routes): Promise<Response> => {
  const route = routeOf(new URL(request.url).pathname);
  switch (route.kind) {
    case "api":
      return routes.api(request, env, ctx, route);
    case "chat-turn":
      return routes.chatTurn
        ? routes.chatTurn(request, env, ctx, route)
        : Promise.resolve(notReady("Chat"));
    case "auth":
      return routes.auth(request, env, ctx, route);
    case "smart-http":
      return routes.smartHttp
        ? routes.smartHttp(request, env, ctx, route)
        : Promise.resolve(notReady("Git over HTTPS"));
    case "raw":
      return routes.raw
        ? routes.raw(request, env, ctx, route)
        : Promise.resolve(notReady("Raw file access"));
    case "archive":
      return routes.archive
        ? routes.archive(request, env, ctx, route)
        : Promise.resolve(notReady("Archive download"));
    case "terraform-state":
      return routes.terraformState
        ? routes.terraformState(request, env, ctx, route)
        : Promise.resolve(notReady("The Terraform state backend"));
    case "terraform-plan":
      return routes.terraformPlan
        ? routes.terraformPlan(request, env, ctx, route)
        : Promise.resolve(notReady("Terraform runs"));
    case "image-proxy":
      return routes.imageProxy
        ? routes.imageProxy(request, env, ctx, route)
        : Promise.resolve(text("Not Found\n", 404));
    case "avatar":
      return routes.avatar
        ? routes.avatar(request, env, ctx, route)
        : Promise.resolve(text("Not Found\n", 404));
    case "upload":
      return routes.upload
        ? routes.upload(request, env, ctx, route)
        : Promise.resolve(notReady("Attaching files"));
    case "upload-file":
      return routes.uploadFile
        ? routes.uploadFile(request, env, ctx, route)
        : Promise.resolve(text("Not Found\n", 404));
    case "preview-file":
      return routes.previewFile
        ? routes.previewFile(request, env, ctx, route)
        : Promise.resolve(text("Not Found\n", 404));
    case "og-image":
      return routes.ogImage
        ? routes.ogImage(request, env, ctx, route)
        : Promise.resolve(text("Not Found\n", 404));
    case "ci-secret-files":
      return routes.ciSecretFiles
        ? routes.ciSecretFiles(request, env, ctx, route)
        : Promise.resolve(notReady("Secret files for CI"));
    case "github-webhook":
      return routes.githubWebhook
        ? routes.githubWebhook(request, env, ctx, route)
        : Promise.resolve(text("Not Found\n", 404));
    case "auth-md":
      return routes.authMd
        ? routes.authMd(request, env, ctx, route)
        : Promise.resolve(text("Not Found\n", 404));
    case "mcp":
      return routes.mcp
        ? routes.mcp(request, env, ctx, route)
        : Promise.resolve(notReady("The MCP server"));
    case "oauth":
      return routes.oauth
        ? routes.oauth(request, env, ctx, route)
        : Promise.resolve(notReady("Signing in from an MCP client"));
    case "well-known":
      // Never the UI's shell: a client reads what it gets here as JSON.
      return routes.wellKnown
        ? routes.wellKnown(request, env, ctx, route)
        : Promise.resolve(text("Not Found\n", 404));
    case "assets":
      return assets(request, env, ctx, routes);
    case "not-found":
      return Promise.resolve(text("Not Found\n", 404));
  }
};

/**
 * Non-browser routes served directly on legacy hosts (`git.infrawrench.com`)
 * instead of redirecting to `siteOrigin`. Every route here authenticates by
 * header or signature, never reads a session cookie and never serves HTML:
 *
 * - `smart-http`: Git's credential helpers key credentials by hostname, so a
 *   cross-host redirect makes `git` drop credentials saved for the old host
 *   and ask for `ombud.io` (failing non-interactive pushes and agents).
 * - `terraform-state` / `terraform-plan`: Go's `net/http` strips
 *   `Authorization` on cross-host redirects and breaks `LOCK`/`UNLOCK`.
 * - `github-webhook`: GitHub does not follow redirects on webhook deliveries.
 * - `ci-secret-files` / `mcp`: HTTP clients strip `Authorization` on
 *   cross-host redirects.
 */
const LEGACY_SERVED_ROUTES: ReadonlySet<Route["kind"]> = new Set<Route["kind"]>([
  "smart-http",
  "terraform-state",
  "terraform-plan",
  "github-webhook",
  "ci-secret-files",
  "mcp",
  "auth-md",
]);

/**
 * Redirect `www.<siteHost>` and previous hosts (`git.infrawrench.com`) to the
 * canonical root domain (`siteOrigin`), preserving path and query string.
 * `301` for GET/HEAD, `308` otherwise so request methods are preserved.
 * Runs before routing or auth so alternate hosts never serve the web app,
 * except for {@link LEGACY_SERVED_ROUTES} on `LEGACY_SITE_HOSTS` so existing
 * Git HTTPS remotes, Terraform backends, webhooks and MCP clients keep working
 * with their saved host credentials.
 */
export const hostRedirect = (
  request: Request,
  env: Pick<Env, "SITE_ORIGIN">,
  route?: Route,
): Response | null => {
  const url = new URL(request.url);
  const canonical = new URL(siteOrigin(env));
  const host = url.hostname.toLowerCase();
  const canonicalHost = canonical.hostname.toLowerCase();
  if (host === canonicalHost) return null;
  const isWww = host === `www.${canonicalHost}`;
  const isLegacy = LEGACY_SITE_HOSTS.includes(host);
  if (!isWww && !isLegacy) return null;
  if (isLegacy && LEGACY_SERVED_ROUTES.has((route ?? routeOf(url.pathname)).kind)) return null;
  const location = `${canonical.origin}${url.pathname}${url.search}`;
  const status = request.method === "GET" || request.method === "HEAD" ? 301 : 308;
  const sensitive = url.searchParams.has("token") || request.headers.has("authorization");
  return new Response(null, {
    status,
    headers: {
      location,
      "cache-control": sensitive ? "no-store" : "public, max-age=3600",
    },
  });
};

/** Serve a request: route it, and put the security headers and the request id on the answer. */
export const serve = async (
  request: Request,
  env: Env,
  ctx: Ctx,
  routes: Routes,
): Promise<Response> => {
  const requestId = requestIdOf(request);
  const route = routeOf(new URL(request.url).pathname);
  const redirect = hostRedirect(request, env, route);
  if (redirect) return withSecurityHeaders(redirect, request, env, requestId);
  // The UI's own files are not counted; everything that reaches code is.
  const counted = route.kind !== "assets";
  const admission = counted ? admissionFor(env) : null;
  let response: Response;
  try {
    response = (await admission?.refuse(request)) ?? (await dispatch(request, env, ctx, routes));
    if (admission) ctx.waitUntil(admission.record(request, response));
  } catch (error) {
    // The path only: a query string can carry a token (the archive route's).
    console.error(
      `[git] ${request.method} ${redact(new URL(request.url).pathname, 300)} failed requestId=${requestId}: ${describeError(error)}`,
    );
    response = text("Internal Server Error\n", 500);
  }
  return withSecurityHeaders(response, request, env, requestId);
};
