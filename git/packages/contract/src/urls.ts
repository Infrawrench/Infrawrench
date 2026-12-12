/**
 * The site's URL schemes outside the JSON API: sign-in, clone, raw files and
 * archives. They are plain paths the browser, `git` and `curl` use directly,
 * so they are functions here rather than `HttpApi` endpoints; the worker's
 * router and the UI's links both build them from this file.
 *
 * | Path                                         | What                                             |
 * | -------------------------------------------- | ------------------------------------------------ |
 * | `/auth/sign-in?returnTo=`                    | Redirects to WorkOS AuthKit.                     |
 * | `/auth/callback`                             | AuthKit's redirect; sets the session cookie.     |
 * | `/auth/sign-out`                             | `POST`; the API's `session.signOut` does the same. |
 * | `/auth/t3/callback`                          | A T3 Code environment's OAuth redirect (`t3.beginOAuth`). |
 * | `/:owner/:repo.git/...`                      | Smart HTTP (`info/refs`, `git-upload-pack`, ...). |
 * | `/:owner/:repo/raw/:ref/*path`               | A file's bytes.                                  |
 * | `/:owner/:repo/archive/:ref.tar.gz` / `.zip` | The tree at a ref as an archive.                 |
 * | `/:owner/:repo/terraform/:workspace/state`   | Terraform's HTTP state backend (`/lock`, `/unlock`). |
 * | `/-/image?url=`                              | An image from another site, fetched by the Worker. |
 * | `/-/avatar/:namespaceId/:name`                | An organisation's uploaded picture.              |
 * | `POST /:owner/:repo/uploads`                  | Upload an image or a video to attach to text.    |
 * | `/-/uploads/:repositoryId/:name`             | An uploaded image or video, for its repository's readers. |
 * | `/-/previews/:repositoryId/:name`            | An HTML preview, into a sandboxed frame on a branch page. |
 * | `/-/og/:version[/page path]`                 | A page's link preview image (Open Graph), 1200x630 PNG. |
 * | `/mcp`                                       | The MCP server (Streamable HTTP): what an agent's client is given. |
 * | `/oauth/authorize`, `/token`, `/register`, `/revoke` | The authorization server an MCP client signs in through. |
 * | `/.well-known/oauth-protected-resource[/mcp]`, `/.well-known/oauth-authorization-server` | Where a client finds the two above. |
 *
 * **Refs in a path.** A ref name contains slashes, so `raw/feature/x/src/a.ts`
 * is ambiguous on its face. The server resolves it the way every forge does:
 * a 40-hex first segment is a commit id; otherwise the longest prefix of the
 * segments that names a branch, then a tag. Links the UI generates for
 * content it has already resolved use the commit id, which is never
 * ambiguous and can be cached forever.
 */

export const SITE_ORIGIN = "https://ombud.io";
export const SSH_HOST = "ssh.ombud.io";
export const SSH_USER = "git";

export const AUTH_PATHS = {
  signIn: "/auth/sign-in",
  callback: "/auth/callback",
  signOut: "/auth/sign-out",
  /** Where a T3 Code environment sends the browser back with `code` and `state`. */
  t3Callback: "/auth/t3/callback",
  /** Where GitHub sends the browser back after the person authorizes the forge's GitHub App. */
  githubCallback: "/auth/github/callback",
} as const;

/**
 * The MCP endpoint. One path, `POST` only: an agent's client is given
 * `https://ombud.io/mcp` and finds everything else from there. A
 * namespace cannot be called `mcp` or `oauth` (client-core `git-names.ts`).
 */
export const MCP_PATH = "/mcp";

export const mcpUrl = (origin: string = SITE_ORIGIN): string => `${origin}${MCP_PATH}`;

/** Agent onboarding guide: how to create a temporary org or temporary user and migrate repos. */
export const AUTH_MD_PATH = "/auth.md";

/** Human claim page for temporary organisations and temporary user accounts. */
export const CLAIM_PATH = "/claim";

export const claimUrl = (code?: string, origin: string = SITE_ORIGIN, source?: string): string => {
  const params = new URLSearchParams();
  if (code !== undefined && code !== "") params.set("code", code);
  if (source !== undefined && source !== "") params.set("source", source);
  const query = params.toString();
  return query === "" ? `${origin}${CLAIM_PATH}` : `${origin}${CLAIM_PATH}?${query}`;
};

/**
 * Direct URL to enable two-way GitHub sync in bulk for all repositories in an
 * Ombud namespace (`namespace`), optionally pre-matched against a GitHub owner
 * (`source`).
 */
export const githubSyncUrl = (
  namespace: string,
  source?: string,
  origin: string = SITE_ORIGIN,
): string => {
  const params = new URLSearchParams({ namespace });
  if (source !== undefined && source !== "") params.set("source", source);
  return `${origin}/settings/github?${params.toString()}`;
};

/** The OAuth 2.1 authorization server MCP clients sign in through. */
export const OAUTH_PATHS = {
  /** A page: the person signs in if they have not, and says yes or no. */
  authorize: "/oauth/authorize",
  token: "/oauth/token",
  /** Dynamic client registration (RFC 7591). */
  register: "/oauth/register",
  /** Token revocation (RFC 7009). */
  revoke: "/oauth/revoke",
} as const;

/** The discovery documents. The first is also served with {@link MCP_PATH} after it (RFC 9728 section 3.1). */
export const WELL_KNOWN_PATHS = {
  protectedResource: "/.well-known/oauth-protected-resource",
  authorizationServer: "/.well-known/oauth-authorization-server",
} as const;

export interface RepoRef {
  readonly owner: string;
  readonly repo: string;
}

const segment = (value: string): string => encodeURIComponent(value);

/** Encode a ref or tree path for a URL path, keeping its slashes. */
export const encodePathSegments = (path: string): string => path.split("/").map(segment).join("/");

/** `/auth/sign-in?returnTo=...`. `returnTo` is a path on this site; anything else is ignored. */
export const signInPath = (returnTo?: string): string =>
  returnTo === undefined
    ? AUTH_PATHS.signIn
    : `${AUTH_PATHS.signIn}?returnTo=${encodeURIComponent(returnTo)}`;

export const repositoryPath = ({ owner, repo }: RepoRef): string =>
  `/${segment(owner)}/${segment(repo)}`;

/** A chat's page in the UI: `/owner/repo/chat`, or one chat's with its id. */
export const chatPagePath = (ref: RepoRef, chatId?: string): string =>
  `${repositoryPath(ref)}/chat${chatId === undefined ? "" : `/${segment(chatId)}`}`;

/**
 * `POST` here runs one turn of a chat and streams it back as NDJSON
 * (`ChatTurnEvent`). It sits under `/api` so it travels with the API (the
 * dev server's proxy, the rate budgets), but the worker routes it before the
 * JSON API (`http/router.ts`, `chat/route.ts`), since an answer that streams
 * for minutes is not an `HttpApi` endpoint.
 */
export const chatTurnPath = (ref: RepoRef, chatId: string): string =>
  `/api/repos/${segment(ref.owner)}/${segment(ref.repo)}/chats/${segment(chatId)}/turn`;

/** `https://ombud.io/owner/repo.git` */
export const httpCloneUrl = (ref: RepoRef, origin: string = SITE_ORIGIN): string =>
  `${origin}${repositoryPath(ref)}.git`;

/**
 * `git@ssh.ombud.io:owner/repo.git`. `host` is the worker's `SSH_HOST`
 * variable, the one place the SSH endpoint is named. With a port
 * (`127.0.0.1:8788`, local development) the scp-like form has nowhere to put
 * it, so the URL is `ssh://git@127.0.0.1:8788/owner/repo.git`.
 */
export const sshCloneUrl = ({ owner, repo }: RepoRef, host: string = SSH_HOST): string =>
  /:\d+$/.test(host)
    ? `ssh://${SSH_USER}@${host}/${owner}/${repo}.git`
    : `${SSH_USER}@${host}:${owner}/${repo}.git`;

/**
 * A file's bytes: `/owner/repo/raw/<ref>/<path>`. Served with the file's
 * guessed content type for images, audio, video and PDF, and as
 * `text/plain; charset=utf-8` (or `application/octet-stream`) for everything
 * else, with `Content-Security-Policy: sandbox` and `X-Content-Type-Options:
 * nosniff`, so a repository can never serve a page on this origin. Add
 * `?download=1` for `Content-Disposition: attachment`.
 */
export const rawPath = (
  ref: RepoRef,
  at: string,
  path: string,
  options: { readonly download?: boolean } = {},
): string =>
  `${repositoryPath(ref)}/raw/${encodePathSegments(at)}/${encodePathSegments(path)}${
    options.download === true ? "?download=1" : ""
  }`;

export const ARCHIVE_FORMATS = ["tar.gz", "zip"] as const;
export type ArchiveFormat = (typeof ARCHIVE_FORMATS)[number];

/**
 * The tree at a ref as an archive: `/owner/repo/archive/<ref>.tar.gz` or
 * `.zip`. Every entry sits under one top-level directory, `<repo>-<ref>` with
 * the ref's slashes as dashes. `path` narrows it to a subtree.
 */
export const archivePath = (
  ref: RepoRef,
  at: string,
  format: ArchiveFormat,
  options: { readonly path?: string } = {},
): string =>
  `${repositoryPath(ref)}/archive/${encodePathSegments(at)}.${format}${
    options.path === undefined || options.path === ""
      ? ""
      : `?path=${encodeURIComponent(options.path)}`
  }`;

/** Terraform's `backend "http"` address for a workspace; `lock_address` and `unlock_address` add `/lock` and `/unlock`. */
export const terraformStatePath = (ref: RepoRef, workspace: string): string =>
  `${repositoryPath(ref)}/terraform/${segment(workspace)}/state`;

/**
 * Where the page loads an image from another site: `/-/image?url=<address>`.
 * The Worker fetches it, so the site that serves it sees Cloudflare rather
 * than the reader. A namespace cannot be called `-`, so the path is never a
 * repository's.
 */
/**
 * Where Infrawrench CI reads a run's secret files (`POST`, with a job token
 * bound to the commit's secret files) and lists a directory's (`/list`).
 * Internal: only the app calls it, at a run's dispatch, and no page links
 * to it (`worker/src/ci/secret-files.ts`).
 */
export const CI_SECRET_FILES_PATH = "/-/ci/secret-files";

/**
 * Where the forge's GitHub App sends its webhooks (`worker/src/github/webhook.ts`).
 * Set as the app's webhook URL on GitHub; no page links to it.
 */
export const GITHUB_WEBHOOK_PATH = "/-/github/webhook";

export const IMAGE_PROXY_PATH = "/-/image";

export const imageProxyPath = (url: string): string =>
  `${IMAGE_PROXY_PATH}?url=${encodeURIComponent(url)}`;

/**
 * An organisation's uploaded picture: `/-/avatar/<namespace id>/<name>`,
 * where `name` is 32 hex digits of the file's SHA-256 and the extension of
 * what it is (`profile.ts` `AVATAR_EXTENSIONS`). The name changes with the
 * picture, so the address is cached for good, and it is on this origin, so
 * the page's `img-src 'self'` shows it with no proxy. Public, like the
 * namespace's page: a namespace is never private. A namespace cannot be
 * called `-`, so the path is never a repository's.
 */
export const AVATAR_PATH = "/-/avatar";

const AVATAR_ROUTE = /^\/-\/avatar\/([A-Za-z0-9_-]{1,64})\/([0-9a-f]{32}\.(?:png|jpg|webp))$/;

export const avatarPath = (namespaceId: string, name: string): string =>
  `${AVATAR_PATH}/${segment(namespaceId)}/${segment(name)}`;

/** The namespace and the file a picture's path names, or null for any other path. */
export const parseAvatarPath = (
  pathname: string,
): { readonly namespaceId: string; readonly name: string } | null => {
  const match = AVATAR_ROUTE.exec(pathname);
  return match ? { namespaceId: match[1]!, name: match[2]! } : null;
};

/**
 * Where an image or a video is uploaded to be attached to text in a
 * repository: `POST /<owner>/<repo>/uploads?name=<file name>` with the file
 * as the body (`uploads.ts`). Outside the JSON API so the body is the file's
 * bytes, streamed to storage, rather than base64 in JSON.
 */
export const UPLOADS_SEGMENT = "uploads";

export const uploadPath = (owner: string, repo: string): string =>
  `/${segment(owner)}/${segment(repo)}/${UPLOADS_SEGMENT}`;

/**
 * An uploaded file: `/-/uploads/<repository id>/<name>`, where `name` is 32
 * random hex digits and the extension of what it is (`uploads.ts`
 * `UPLOAD_TYPES`). By the repository's id, so renaming or moving the
 * repository leaves every link that was written to it working. Served only
 * to someone who can read the repository: to anyone else it is not there.
 * A namespace cannot be called `-`, so the path is never a repository's.
 */
export const UPLOAD_FILE_PATH = "/-/uploads";

const UPLOAD_FILE_ROUTE =
  /^\/-\/uploads\/([A-Za-z0-9_-]{1,64})\/([0-9a-f]{32}\.(png|jpg|gif|webp|avif|mp4|webm|mov))$/;

export const uploadFilePath = (repositoryId: string, name: string): string =>
  `${UPLOAD_FILE_PATH}/${segment(repositoryId)}/${segment(name)}`;

/** The repository and the file an upload's path names, or null for any other path. */
export const parseUploadFilePath = (
  pathname: string,
): {
  readonly repositoryId: string;
  readonly name: string;
  readonly extension: string;
} | null => {
  const match = UPLOAD_FILE_ROUTE.exec(pathname);
  return match ? { repositoryId: match[1]!, name: match[2]!, extension: match[3]! } : null;
};

/**
 * An HTML document a `preview` trace entry shows (`previews.ts`):
 * `/-/previews/<repository id>/<name>`, where `name` is 32 random hex digits
 * and `.html`. By the repository's id, like an upload, and for the
 * repository's readers only. It is a document somebody else wrote, so it is
 * never served as a page of this site: only into a frame of one, sandboxed,
 * with no network (the worker's `previews/store.ts` has the policy), and as
 * plain text to anything else that asks. `?run=1` is the same document with
 * its scripts allowed to run.
 */
export const HTML_PREVIEW_PATH = "/-/previews";

const HTML_PREVIEW_ROUTE = /^\/-\/previews\/([A-Za-z0-9_-]{1,64})\/([0-9a-f]{32}\.html)$/;

export const htmlPreviewPath = (repositoryId: string, name: string): string =>
  `${HTML_PREVIEW_PATH}/${segment(repositoryId)}/${segment(name)}`;

/** The repository and the document a preview's path names, or null for any other path. */
export const parseHtmlPreviewPath = (
  pathname: string,
): { readonly repositoryId: string; readonly name: string } | null => {
  const match = HTML_PREVIEW_ROUTE.exec(pathname);
  return match ? { repositoryId: match[1]!, name: match[2]! } : null;
};

/**
 * Where a page's link preview image is (`og:image`): `/-/og/<version>` and
 * then the path of the page it draws, `/` left out (`/-/og/<version>` is the
 * site's own card, `/-/og/<version>/acme/infra/issues/4` an issue's). Only a
 * namespace, a repository, a commit, an issue and a branch page have a card
 * of their own; every other page shows its repository's, or the site's.
 *
 * `version` is 16 hex digits naming what the card draws, so a crawler or a
 * cache that keeps an image keeps the right one, and a link shared after the
 * repository changed gets a new image. The Worker draws what the page is now
 * whatever version is asked for, as a signed-out visitor sees it: a private
 * or missing page is the site's card. A namespace cannot be called `-`, so
 * the path is never a repository's.
 */
export const OG_IMAGE_PATH = "/-/og";

/** The size every link preview image is drawn at, as `og:image:width` and `og:image:height` say. */
export const OG_IMAGE_SIZE = { width: 1200, height: 630 } as const;

export const ogImagePath = (version: string, pagePath: string): string =>
  `${OG_IMAGE_PATH}/${segment(version)}${pagePath === "/" ? "" : pagePath}`;

/** The personal access token prefix (`iwg_`), for forms that recognise a pasted one. */
export const ACCESS_TOKEN_PREFIX = "iwg_";
