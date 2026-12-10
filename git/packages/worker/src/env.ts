/**
 * The Worker's bindings (`wrangler.jsonc`) and secrets. Every module takes
 * what it needs from this one type, so a binding added here is a binding the
 * whole worker can name.
 *
 * Types come from `@cloudflare/workers-types/index` by import, never the
 * global flavour, which clashes with `@types/node` across the server-core
 * graph (KNOWLEDGE.md "Edge/gateway split").
 */
import type {
  DurableObjectNamespace,
  Fetcher,
  Hyperdrive,
  Queue,
  R2Bucket,
  WorkerLoader,
} from "@cloudflare/workers-types/index";

/**
 * What a push leaves on the `infrawrench-git-events` queue (git/README.md
 * "After a push"). The Durable Object sends it once the refs have moved; the
 * consumer updates the repository row, synchronises pull requests, closes
 * issues a commit fixes, and starts CI and Terraform plans.
 */
export interface GitPushEvent {
  readonly type: "push";
  readonly repoId: string;
  /** Who pushed, as `principalActor` describes them; null for an internal update. */
  readonly actor: GitEventActor | null;
  readonly updates: ReadonlyArray<{
    /** Full ref name (`refs/heads/main`). */
    readonly name: string;
    /** 40 zeros when the ref was created. */
    readonly oldOid: string;
    /** 40 zeros when the ref was deleted. */
    readonly newOid: string;
    /** The update was not a fast-forward. */
    readonly forced: boolean;
  }>;
  /** Milliseconds since the epoch. */
  readonly at: number;
}

export interface GitEventActor {
  readonly kind: "user" | "api-key" | "deploy-key" | "job";
  /** The person, when there is one behind the credential. */
  readonly userId: string | null;
  /** The deploy key's or API key's id, or the job's run id. */
  readonly credentialId: string | null;
}

/**
 * Measure a repository's languages: sent when a repository that was pushed
 * to before languages were measured is opened (`repositories.get`), since
 * only a push measures otherwise.
 */
export interface GitLanguagesEvent {
  readonly type: "languages";
  readonly repoId: string;
}

export type GitEvent = GitPushEvent | GitLanguagesEvent;

/**
 * What waits on `infrawrench-git-reviews` (`review/queue.ts`): work that
 * asks a model. A review run's id (a row of `git_review_runs`), or an AI
 * assessment of a cryptography inventory (a row of
 * `git_crypto_assessment_runs`, `review/crypto-assessment.ts`). A message
 * names its row and nothing else.
 */
export type GitReviewMessage =
  | { readonly type: "review"; readonly runId: string }
  | { readonly type: "crypto-assessment"; readonly runId: string };

/**
 * What waits on `infrawrench-git-jobs`: work that talks to another host and
 * can take minutes, one message an invocation (`jobs/consumer.ts`). A push
 * mirror's run (`mirror/job.ts`), a linked GitHub repository's run
 * (`github/job.ts`), a step of an issue import (`import/job.ts`), a T3 Code thread's launch (`t3/launch-job.ts`, the
 * branch page's agent link by its pull request) and a chat's turn for what
 * happened to the pages it watches (`chat/wake.ts`). A message names a row and
 * nothing else: the row says what there is to do, so a message delivered
 * twice does the work once.
 */
export type GitJobMessage =
  | { readonly type: "mirror"; readonly mirrorId: string }
  | { readonly type: "github-sync"; readonly linkId: string }
  | { readonly type: "issue-import"; readonly importId: string }
  | { readonly type: "t3-launch"; readonly pullRequestId: string }
  | { readonly type: "t3-settle"; readonly pullRequestId: string }
  | { readonly type: "chat-wake"; readonly chatId: string }
  | { readonly type: "hosting-deploy"; readonly deploymentId: string }
  | { readonly type: "hosting-cleanup"; readonly projectId: string; readonly branchName: string };

/**
 * What waits on `infrawrench-git-static` (`static-checks/queue.ts`): a
 * version's static checks (a row of `git_static_runs`) or a scan of the
 * default branch for the cryptography inventory (a row of
 * `git_crypto_scans`). A message names its row and nothing else.
 */
export type GitStaticMessage =
  | { readonly type: "static-run"; readonly runId: string }
  | { readonly type: "crypto-scan"; readonly scanId: string };

/** A Rate Limiting binding, as much of it as is used. */
export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  /**
   * Hyperdrive in front of the app's Postgres, with query caching off (a
   * cached read can predate a write). A per-invocation client: `db/client.ts`.
   */
  readonly HYPERDRIVE: Hyperdrive;
  /** R2 bucket `infrawrench-git`: `repos/<repoId>/packs/...`, Terraform state versions. */
  readonly OBJECTS: R2Bucket;
  /**
   * Dynamic Workers (`worker_loaders`): the isolates push hooks run their
   * tools in (`hooks/loader.ts`). Absent under tests and where the account
   * does not have them: hooks that need one are then skipped and say why.
   */
  readonly LOADER?: WorkerLoader;
  /**
   * The CI runners' builtin store (R2 `infrawrench-ci-runners`, the bucket
   * ci-proxy binds), read for gofmt, TypeScript and the builtins a
   * repository's hooks name (`hooks/sources.ts`). Never written. Absent:
   * those hooks are skipped and say why.
   */
  readonly CI_TOOLS?: R2Bucket;
  /** One Durable Object per repository, `idFromName(repoId)`. Class `RepoDO`. */
  readonly REPO: DurableObjectNamespace;
  /**
   * Stateless read/index shards per repository, `idFromName("${repoId}:s${shard}")`.
   * Class `RepoShardDO`. Parallelizes commit-change indexing and cold walks across
   * independent isolates and R2 connection pools. Optional: falls back to in-DO work.
   */
  readonly REPO_SHARD?: DurableObjectNamespace;
  /** One Durable Object per Terraform workspace (state lock and serial). Class `TerraformStateDO`. */
  readonly TERRAFORM_STATE: DurableObjectNamespace;
  /**
   * One Durable Object per chat, `idFromName(chatId)`, each owning a
   * container a chat runs commands in (class `ChatSandboxDO`,
   * `chat/sandbox-do.ts`). Absent under tests and where containers are not
   * set up: a chat then has none, and says so.
   */
  readonly CHAT_SANDBOX?: DurableObjectNamespace;
  /** Producer for `infrawrench-git-events`. */
  readonly EVENTS: Queue<GitEvent>;
  /**
   * Producer for `infrawrench-git-reviews`, where review runs wait and run
   * (`review/queue.ts`). Absent under tests: a run then stays queued.
   */
  readonly REVIEWS?: Queue<GitReviewMessage>;
  /**
   * Producer for `infrawrench-git-jobs` (`jobs/consumer.ts`): push mirrors and
   * issue imports. Absent under tests and until the queue is made: the work
   * then waits for the sweep (`jobs/sweep.ts`), which runs what is due itself.
   */
  readonly JOBS?: Queue<GitJobMessage>;
  /**
   * Producer for `infrawrench-git-static` (`static-checks/queue.ts`): static
   * checks and cryptography inventory scans. Absent under tests and until
   * the queue is made: the rows then wait for the sweep, which runs a few
   * itself.
   */
  readonly STATIC?: Queue<GitStaticMessage>;
  /**
   * The built UI (`../web/dist`), served for everything the Worker does not
   * route itself. Absent under tests and before the UI is built.
   */
  readonly ASSETS?: Fetcher;
  /**
   * Cloudflare Rate Limiting bindings (`ratelimits` in wrangler.jsonc,
   * `http/admission.ts`): cheap reads, heavy reads and writes, for callers
   * without a credential (by address) and for callers who authenticated (by
   * principal). Optional: without them the counts are kept in the data
   * centre's cache, which local development and the tests use.
   */
  readonly RL_READ_ANON?: RateLimit;
  readonly RL_HEAVY_ANON?: RateLimit;
  readonly RL_WRITE_ANON?: RateLimit;
  readonly RL_READ_SIGNED_IN?: RateLimit;
  readonly RL_HEAVY_SIGNED_IN?: RateLimit;
  readonly RL_WRITE_SIGNED_IN?: RateLimit;

  // Secrets (`wrangler secret put`, or the deploy's edge-env upload).
  /** WorkOS API key: the client secret of the code and refresh-token exchanges. */
  readonly WORKOS_API_KEY: string;
  readonly WORKOS_CLIENT_ID: string;
  /** Seals the session cookie. At least 32 characters; this host's own, not the app's. */
  readonly WORKOS_COOKIE_PASSWORD: string;
  /** The SSH host key, an OpenSSH private key in PEM (ed25519). */
  readonly SSH_HOST_KEY: string;
  /** HMAC key for CI job tokens. At least 32 bytes of entropy, base64 or hex. */
  readonly GIT_JOB_TOKEN_KEY: string;
  /**
   * The app's master key, base64 of 32 bytes. Only `iwk_` API keys need it:
   * their stored hash is an HMAC under a key derived from it. Server-core
   * reads it from `process.env`, which `nodejs_compat` fills from this.
   */
  readonly ENCRYPTION_MASTER_KEY: string;

  /**
   * Cloudflare AI Gateway, for the review agents (`review/model.ts`): the
   * account, the gateway's id and its token. Optional, all three or none:
   * without them review agents do not run. Server-core reads them from
   * `process.env`.
   */
  readonly CLOUDFLARE_ACCOUNT_ID?: string;
  readonly AI_GATEWAY_ID?: string;
  readonly AI_GATEWAY_TOKEN?: string;

  /**
   * The forge's own GitHub App, which links between repositories here and
   * on GitHub act through (`github/`): its numeric id, its URL name, its
   * OAuth client, its private key (PEM, as GitHub hands it out) and the
   * secret its webhooks are signed with. Optional, all six or none: without
   * them Settings > GitHub says sync is not set up, and nothing else changes.
   */
  readonly GITHUB_SYNC_APP_ID?: string;
  readonly GITHUB_SYNC_APP_SLUG?: string;
  readonly GITHUB_SYNC_CLIENT_ID?: string;
  readonly GITHUB_SYNC_CLIENT_SECRET?: string;
  readonly GITHUB_SYNC_PRIVATE_KEY?: string;
  readonly GITHUB_SYNC_WEBHOOK_SECRET?: string;

  // Variables (`vars` in wrangler.jsonc).
  /**
   * WorkOS's API host, no scheme. Production uses the custom Authentication
   * API domain (`auth-api.infrawrench.com`); unset falls back to
   * `api.workos.com`.
   */
  readonly WORKOS_API_HOSTNAME?: string;
  /** This site's origin, `https://ombud.io`. The redirect URI is built from it. */
  readonly SITE_ORIGIN?: string;
  /**
   * Where Git over SSH answers, as a repository's SSH clone URL names it:
   * a host, or `host:port` when the port is not 22 (local development).
   * Unset, the site's own host.
   */
  readonly SSH_HOST?: string;
  /**
   * `"false"` turns Git over SSH off: no SSH clone URLs, no SSH or deploy key
   * pages, and an inbound connection is closed at once. Anything else is on.
   */
  readonly SSH_ENABLED?: string;
  /**
   * The app's platform admins (`INFRAWRENCH_PLATFORM_ADMIN_EMAILS`, comma
   * separated), who may give an organisation a reserved name, as in the app.
   */
  readonly INFRAWRENCH_PLATFORM_ADMIN_EMAILS?: string;
  /** The Infrawrench app's origin, for links back. */
  readonly APP_ORIGIN?: string;

  // Ombud managed hosting & OCI container registry bindings/secrets (optional).
  readonly HOSTING_CF_API_TOKEN?: string;
  readonly HOSTING_CF_ACCOUNT_ID?: string;
  readonly HOSTING_CF_SAAS_ZONE_ID?: string;
  readonly HOSTING_CF_DISPATCH_NAMESPACE?: string;
  readonly HOSTING_NEON_API_KEY?: string;
  readonly HOSTING_AWS_ACCESS_KEY_ID?: string;
  readonly HOSTING_AWS_SECRET_ACCESS_KEY?: string;
  readonly HOSTING_AWS_REGION?: string;
  readonly HOSTING_AWS_LAMBDA_ROLE_ARN?: string;
  readonly HOSTING_AWS_ECR_REGISTRY?: string;
  readonly HOSTING_PREVIEW_SIGNING_KEY?: string;
  readonly HOSTING_PREVIEW_DOMAIN?: string;
  readonly HOSTING_REGISTRY_HOST?: string;
}

export const DEFAULT_SITE_ORIGIN = "https://ombud.io";
export const DEFAULT_APP_ORIGIN = "https://app.infrawrench.com";

/**
 * Previous hosts attached to this Worker so browser traffic redirects to
 * {@link siteOrigin} while non-browser transports (Git smart HTTP, Terraform,
 * webhooks, MCP) keep working with saved host credentials (`http/router.ts`).
 */
export const LEGACY_SITE_HOSTS: readonly string[] = ["git.infrawrench.com"];
/** Previous SSH hosts kept pointing at this Worker via Spectrum so existing SSH remotes keep working. */
export const LEGACY_SSH_HOSTS: readonly string[] = ["ssh.git.infrawrench.com"];

export const siteOrigin = (env: Pick<Env, "SITE_ORIGIN">): string =>
  env.SITE_ORIGIN ?? DEFAULT_SITE_ORIGIN;

/**
 * Every hostname that belongs to this site: the canonical host, its `www.`
 * alias, previous hosts that redirect here, and optionally the incoming
 * request's host. Used to refuse self-fetches and open redirects.
 */
export const siteHosts = (
  env: Pick<Env, "SITE_ORIGIN">,
  request?: { readonly url: string },
): string[] => {
  const canonical = new URL(siteOrigin(env)).hostname.toLowerCase();
  const hosts = [canonical, `www.${canonical}`, ...LEGACY_SITE_HOSTS];
  if (request) hosts.push(new URL(request.url).hostname.toLowerCase());
  return [...new Set(hosts)];
};

/** The host (and port, when not 22) of SSH clone URLs: `SSH_HOST`, or the site's host. */
export const sshHost = (env: Pick<Env, "SSH_HOST" | "SITE_ORIGIN">): string =>
  env.SSH_HOST !== undefined && env.SSH_HOST !== ""
    ? env.SSH_HOST
    : new URL(siteOrigin(env)).hostname;

/** Whether this email is one of the app's platform admins (the app's `auth/platform-admin.ts`). */
export const isPlatformAdmin = (
  env: Pick<Env, "INFRAWRENCH_PLATFORM_ADMIN_EMAILS">,
  email: string | null | undefined,
): boolean =>
  email !== null &&
  email !== undefined &&
  (env.INFRAWRENCH_PLATFORM_ADMIN_EMAILS ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .includes(email.toLowerCase());

/** Whether Git over SSH is offered (`SSH_ENABLED`). */
export const sshEnabled = (env: Pick<Env, "SSH_ENABLED">): boolean => env.SSH_ENABLED !== "false";

export const appOrigin = (env: Pick<Env, "APP_ORIGIN">): string =>
  env.APP_ORIGIN ?? DEFAULT_APP_ORIGIN;
