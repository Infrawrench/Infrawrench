/**
 * ombud.io (Ombud by Infrawrench): the composition root. Routing, auth, the API, the
 * queue consumer and (when they exist) the Durable Objects live in their own
 * modules; this file only wires them together.
 *
 * The server code is loaded on first use, not at start-up: evaluating the
 * API's layers and server-core's schema is not work a Worker's start-up
 * budget covers (KNOWLEDGE.md "Edge/gateway split").
 */
import type {
  ExecutionContext,
  MessageBatch,
  ScheduledController,
  Socket,
} from "@cloudflare/workers-types/index";
import {
  type Env,
  type GitEvent,
  type GitJobMessage,
  type GitReviewMessage,
  type GitStaticMessage,
  siteHosts,
  sshEnabled,
} from "./env";
import { type Ctx, type Routes, serve } from "./http/router";

/** The review queue's name (`wrangler.jsonc`). Spelled here so nothing is imported to route a batch. */
const REVIEW_QUEUE = "infrawrench-git-reviews";
/** The queue of push mirrors and issue imports (`wrangler.jsonc`), spelled here for the same reason. */
const JOBS_QUEUE = "infrawrench-git-jobs";

/** The queue of static checks and cryptography scans (`wrangler.jsonc`), spelled here for the same reason. */
const STATIC_QUEUE = "infrawrench-git-static";

const lazy = <T>(load: () => Promise<T>): (() => Promise<T>) => {
  let loaded: Promise<T> | undefined;
  return () => (loaded ??= load());
};

const api = lazy(async () => (await import("./api/server")).makeGitApi());
const transport = lazy(() => import("./transport/mount"));

/** Smart HTTP and the raw and archive routes: `transport/http/routes.ts` matches them again itself. */
const git = async (request: Request, env: Env, ctx: Ctx): Promise<Response> =>
  (await (await transport()).gitFetch(request, env, ctx)) ??
  new Response("Not Found", { status: 404 });
const database = lazy(() => import("./db/client"));
const terraform = lazy(() => import("./terraform/mount"));
const mcp = lazy(() => import("./mcp/mount"));
const og = lazy(() => import("./og/mount"));
const ci = lazy(() => import("./ci/mount"));

/** How long after a page's shell the API starts loading on its isolate (`routes.page`). */
const WARM_AFTER_SHELL_MS = 20;

/** The cron expression of the instruction sweep, as `wrangler.jsonc` spells it. */
const INSTRUCTIONS_CRON = "*/2 * * * *";

const routes: Routes = {
  api: async (request, env, ctx) => {
    const [{ withDb }, handler] = await Promise.all([database(), api()]);
    return withDb(env, ctx, () => handler.handle(request, env, ctx));
  },

  auth: async (request, env, ctx, route) => {
    const signIn = await import("./auth/sign-in");
    if (route.action === "sign-in") return signIn.handleSignIn(request, env);
    if (route.action === "sign-out") return signIn.handleSignOut(request, env);
    const [{ withDb }, { provisionSignedInUser }] = await Promise.all([
      database(),
      import("./db/users"),
    ]);
    if (route.action === "preview") {
      const { handlePreviewAuth } = await import("./hosting/preview-auth");
      return withDb(env, ctx, () => handlePreviewAuth(request, env));
    }
    // GitHub's redirect after a person authorizes the forge's GitHub App (`github/callback.ts`).
    if (route.action === "github-callback") {
      const [{ handleGithubCallback }, { authenticateRequest }] = await Promise.all([
        import("./github/callback"),
        import("./auth/authenticate"),
      ]);
      return withDb(env, ctx, () =>
        handleGithubCallback(request, env, { authenticate: authenticateRequest }),
      );
    }
    // A T3 Code environment's OAuth redirect (`t3/callback.ts`): the session says whose sign-in it is.
    if (route.action === "t3-callback") {
      const [{ handleT3Callback }, { authenticateRequest }] = await Promise.all([
        import("./t3/callback"),
        import("./auth/authenticate"),
      ]);
      return withDb(env, ctx, () =>
        handleT3Callback(request, env, { authenticate: authenticateRequest }),
      );
    }
    return withDb(env, ctx, () =>
      signIn.handleCallback(request, env, { provision: provisionSignedInUser }),
    );
  },

  smartHttp: git,
  raw: git,
  archive: git,

  // Terraform's `http` backend and a run's plan (`terraform/mount.ts`).
  terraformState: async (request, env, ctx, route) =>
    (await terraform()).stateFetch(request, env, ctx, route),
  terraformPlan: async (request, env, ctx, route) =>
    (await terraform()).planFetch(request, env, ctx, route),

  // A CI run's secret files, read by the app at the run's dispatch (`ci/secret-files.ts`).
  ciSecretFiles: async (request, env, ctx, route) =>
    (await ci()).ciSecretFilesFetch(request, env, ctx, route),

  // One turn of a chat with a repository, streamed; its tools call the API in this process (`chat/route.ts`).
  chatTurn: async (request, env, ctx, route) =>
    (await import("./chat/route")).chatTurnFetch(request, env, ctx, route),

  // The forge's GitHub App's webhooks: a linked repository is owed a run (`github/webhook.ts`).
  githubWebhook: async (request, env, ctx) => {
    const [{ withDb }, { handleGithubWebhook }] = await Promise.all([
      database(),
      import("./github/webhook"),
    ]);
    return withDb(env, ctx, () => handleGithubWebhook(request, env));
  },

  // `/auth.md`: agent guide for temporary orgs, temporary users and migrations (`auth/auth-md.ts`).
  authMd: async (request, env) => (await import("./auth/auth-md")).handleAuthMd(request, env),

  // The MCP server agents connect to. Its tools call the API above, in this process (`mcp/mount.ts`).
  mcp: async (request, env, ctx) => {
    const [{ mcpFetch }, handler] = await Promise.all([mcp(), api()]);
    return mcpFetch(request, env, ctx, handler);
  },
  // The authorization server MCP clients sign in through, and where they find it (`mcp/oauth/`).
  oauth: async (request, env, ctx, route) =>
    (await mcp()).oauthFetch(request, env, ctx, route.action),
  wellKnown: async (request, env) => (await mcp()).wellKnownFetch(request, env),

  // An image from another site, fetched so its host never sees the reader (`images/proxy.ts`).
  imageProxy: async (request, env) => {
    const { proxyImage } = await import("./images/proxy");
    return proxyImage(request, {
      fetch: (input, init) => fetch(input, init),
      siteHosts: siteHosts(env, request),
    });
  },

  // An organisation's uploaded picture, from the bucket (`images/avatar.ts`).
  avatar: async (request, env) => {
    const { serveAvatar } = await import("./images/avatar");
    return serveAvatar(request, env.OBJECTS);
  },

  // Images and videos attached to text, and the files themselves (`uploads/route.ts`).
  upload: async (request, env, ctx, route) =>
    (await import("./uploads/mount")).uploadFetch(request, env, ctx, route),
  uploadFile: async (request, env, ctx) =>
    (await import("./uploads/mount")).uploadFileFetch(request, env, ctx),
  // An HTML preview, into a sandboxed frame on a branch page (`previews/route.ts`).
  previewFile: async (request, env, ctx) =>
    (await import("./previews/mount")).previewFileFetch(request, env, ctx),

  // Link previews, as a signed-out visitor sees the page: the tags in a page's
  // shell, and the image they name (`og/mount.ts`).
  page: async (request, env, ctx, shell) => {
    const page = await (await og()).pageFetch(request, env, ctx, shell);
    // A page's shell is the first request of a visit, and the page's API
    // calls follow it once its script has loaded. An isolate that has not
    // served the API yet spends 100 ms and more of CPU loading it (the module
    // graph and the router), so that starts once the shell is on its way
    // (the wait keeps it off the shell's own CPU), rather than on the first
    // API call that lands here. Once loaded, `api()` answers from memory.
    ctx.waitUntil(
      new Promise((resolve) => setTimeout(resolve, WARM_AFTER_SHELL_MS))
        .then(api)
        .then((handler) => handler.warm())
        .catch(() => undefined),
    );
    return page;
  },
  ogImage: async (request, env, ctx) => (await og()).ogImageFetch(request, env, ctx),
};

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return serve(request, env, ctx, routes);
  },

  /**
   * `infrawrench-git-events`: what a push leaves behind (`events/consumer.ts`).
   * `infrawrench-git-reviews`: a review run (`review/queue.ts`).
   * `infrawrench-git-jobs`: a push mirror's run or a step of an issue import (`jobs/consumer.ts`).
   * `infrawrench-git-static`: a version's static checks or an inventory scan (`static-checks/queue.ts`).
   */
  async queue(
    batch: MessageBatch<GitEvent | GitReviewMessage | GitJobMessage | GitStaticMessage>,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    if (batch.queue === STATIC_QUEUE) {
      const { consumeStatic } = await import("./static-checks/queue");
      await consumeStatic(batch as MessageBatch<GitStaticMessage>, env, ctx);
      return;
    }
    if (batch.queue === JOBS_QUEUE) {
      const { consumeJobs } = await import("./jobs/consumer");
      await consumeJobs(batch as MessageBatch<GitJobMessage>, env, ctx);
      return;
    }
    if (batch.queue === REVIEW_QUEUE) {
      const { consumeReviewRuns } = await import("./review/queue");
      await consumeReviewRuns(batch as MessageBatch<GitReviewMessage>, env, ctx);
      return;
    }
    const { consumeGitEvents } = await import("./events/consumer");
    await consumeGitEvents(batch as MessageBatch<GitEvent>, env, ctx);
  },

  /**
   * The cron triggers (`wrangler.jsonc`). Hourly: the refs of versions whose thirty days
   * are up and traces no push claimed (`review/prune.ts`), and review runs nothing finished
   * (`review/queue.ts`), and every push mirror is checked against its target
   * (`jobs/sweep.ts`). Every two minutes: instructions still waiting for an
   * agent the forge can tell itself (`review/instructions.ts`), the
   * mirrors and issue imports that are owed a run (`jobs/sweep.ts`), and the
   * static runs and cryptography scans nothing finished (`static-checks/queue.ts`).
   */
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const { withDb } = await database();
    if (event.cron === INSTRUCTIONS_CRON) {
      const { sweepInstructions } = await import("./review/instructions");
      const { sweepJobs } = await import("./jobs/sweep");
      const { sweepStatic } = await import("./static-checks/queue");
      await withDb(env, ctx, async () => {
        await sweepInstructions(env);
        await sweepJobs(env, { reconcile: false }, ctx);
        await sweepStatic(env);
      });
      return;
    }
    const [
      { pruneVersions, pruneStaleTraces },
      { sweepReviewRuns },
      { pruneExpiredTemporaryAccounts },
    ] = await Promise.all([
      import("./review/prune"),
      import("./review/queue"),
      import("./db/temporary"),
    ]);
    await withDb(env, ctx, async () => {
      await pruneVersions(env);
      await sweepReviewRuns(env);
      await pruneStaleTraces();
      await pruneExpiredTemporaryAccounts(env);
      await (await import("./jobs/sweep")).sweepJobs(env, { reconcile: true }, ctx);
    });
  },

  /** Git over SSH: inbound TCP, through Spectrum in production (git/README.md "Transports"). */
  async connect(socket: Socket, env: Env, ctx: ExecutionContext): Promise<void> {
    // Turned off (`SSH_ENABLED`): nothing is read from the connection.
    if (!sshEnabled(env)) {
      await socket.close();
      return;
    }
    await (await transport()).gitConnect(socket, env, ctx);
  },
};

// One Durable Object per repository (refs, the pack catalogue, and the git
// protocol itself), one per Terraform workspace (the state's lock, its
// current version and its catalogue), and one per chat (the container the
// chat runs commands in). The first two load their code on first use
// (`durable-objects.ts`).
export { ChatSandboxDO, RepoDO, RepoShardDO, TerraformStateDO } from "./durable-objects";
