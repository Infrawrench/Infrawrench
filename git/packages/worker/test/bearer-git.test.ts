/**
 * Git over HTTPS with `Authorization: Bearer`, as an agent machine does it.
 *
 * A machine's sandbox cannot use Basic auth: its credential is a placeholder
 * its host swaps for the real token in request headers as they leave, which
 * base64 would hide. So it runs
 *
 *   git config --global http.<forge origin>/.extraHeader "Authorization: Bearer $INFRAWRENCH_GIT_TOKEN"
 *
 * and then `git clone` and `git push`. The token is a job token bound to
 * one branch (`ref`). This drives the real `git` against the real smart
 * HTTP routes (`gitHttp`), the real authentication (`authenticateRequest`,
 * as `databaseDirectory` calls it) and the real push policy, with the
 * repository's storage on Node stand-ins in place of its Durable Object.
 */
import { type Server, createServer } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { infoRefsPreamble, newServeStats, serve } from "@infrawrench/git-protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decideRepoAccess } from "../src/auth/access";
import { authenticateRequest } from "../src/auth/authenticate";
import { JOB_TOKEN_MAX_TTL_SECONDS, mintJobToken } from "../src/auth/job-token";
import type { Env } from "../src/env";
import { CALL_HEADER, type GitCall, SERVE_URL } from "../src/repo/do/call";
import { onlyRefOf } from "../src/repo/do/policy";
import type { GitDirectory } from "../src/transport/directory";
import { gitHttp } from "../src/transport/http/routes";
import { cleanupTempDirs, commitFile, git, gitOut, hasGit, initRepo, tempDir } from "./support/git";
import { type NodeRepo, startNodeRepo } from "./support/node-server";

const KEY = "a-job-token-key-of-at-least-thirty-two-characters";
const REPO_ID = "repo-1";
const BRANCH = "work/fix";
const REF = `refs/heads/${BRANCH}`;

describe.skipIf(!hasGit)("git over HTTPS with a Bearer header", () => {
  let repo: NodeRepo;
  let server: Server;
  let origin: string;
  let remote: string;
  let seed: string;
  let main: string;
  let token: string;

  const authEnv = { SITE_ORIGIN: "https://git.example.test", GIT_JOB_TOKEN_KEY: KEY } as Env;

  /** What `databaseDirectory` is, with the one repository answered here instead of from Postgres. */
  const directory: GitDirectory = {
    authenticate: async (request, options) => {
      const { principal, refused } = await authenticateRequest(request as Request, authEnv, {
        refTokens: options?.refTokens === true,
      });
      return { principal, refused };
    },
    authenticateArchiveToken: async () => null,
    authenticateKey: async () => null,
    describe: async () => "there",
    resolveRepository: async (owner, name, principal) => {
      if (owner !== "acme" || name !== "infra") return null;
      const { access } = decideRepoAccess(
        principal,
        {
          id: REPO_ID,
          visibility: "private",
          archived: false,
          owner: { kind: "user", userId: "owner" },
        },
        { orgPermissions: [], collaboratorRole: null },
      );
      return {
        id: REPO_ID,
        owner,
        name,
        archived: false,
        access,
        pushPolicy: async () => ({
          rules: [],
          userId: null,
          admin: false,
          onlyRef: onlyRefOf(principal),
        }),
      };
    },
  };

  /** The repository's Durable Object, as far as `repoClient(...).serve` goes (`RepoDO.handle`). */
  const env = {
    REPO: {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async (url: string, init: RequestInit): Promise<Response> => {
          const header = new Headers(init.headers).get(CALL_HEADER);
          if (url !== SERVE_URL || header === null)
            return new Response("not found", { status: 404 });
          const call = JSON.parse(header) as GitCall;
          const output = serve({
            backend: repo.repository.backend(),
            request: call.request,
            input: (init.body as ReadableStream<Uint8Array> | null | undefined) ?? [],
            hooks: repo.repository.hooks(call.actor, call.policy),
            stats: newServeStats(),
            onError: (error) => void repo.errors.push(error),
          });
          if (!call.httpPreamble || !call.request.advertiseOnly) return new Response(output);
          const preamble = infoRefsPreamble(call.request);
          const reader = output.getReader();
          let sent = false;
          return new Response(
            new ReadableStream<Uint8Array>({
              async pull(controller) {
                if (!sent) {
                  sent = true;
                  controller.enqueue(preamble);
                  return;
                }
                const { done, value } = await reader.read();
                if (done) controller.close();
                else controller.enqueue(value);
              },
            }),
          );
        },
      }),
    },
  } as unknown as Pick<Env, "REPO">;

  /** What each request to the forge carried in `Authorization`, by scheme: never the credential. */
  const schemes: string[] = [];

  beforeAll(async () => {
    repo = await startNodeRepo(REPO_ID);
    server = createServer((req, res) => {
      void (async () => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(req.headers)) {
          if (typeof value === "string") headers.set(name, value);
        }
        schemes.push((headers.get("authorization") ?? "none").split(" ")[0]!);
        const hasBody = req.method !== "GET" && req.method !== "HEAD";
        const request = new Request(`${origin}${req.url ?? "/"}`, {
          method: req.method ?? "GET",
          headers,
          ...(hasBody
            ? { body: Readable.toWeb(req) as unknown as ReadableStream<Uint8Array>, duplex: "half" }
            : {}),
        } as RequestInit);
        const response = await gitHttp(request, env, directory);
        if (!response) {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(response.status, Object.fromEntries(response.headers));
        if (response.body === null) res.end();
        else Readable.fromWeb(response.body as never).pipe(res);
      })().catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });
    const port = await new Promise<number>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        resolve(typeof address === "object" && address ? address.port : 0);
      });
    });
    origin = `http://127.0.0.1:${port}`;
    remote = `${origin}/acme/infra.git`;

    // The repository as it stands when a machine is made: `main`, and the page's branch at it.
    seed = await initRepo("bearer-seed");
    main = await commitFile(seed, "README.md", "# infra\n", "first");
    await git(["push", "-q", repo.url, "main", `main:${REF}`], { cwd: seed });

    token = await mintJobToken(KEY, {
      repositoryId: REPO_ID,
      write: true,
      runId: "agent-machine",
      ttlSeconds: JOB_TOKEN_MAX_TTL_SECONDS,
      ref: REF,
    });
  });

  afterAll(async () => {
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
    await repo?.close();
    cleanupTempDirs();
  });

  /**
   * A sandbox's Git, set up the way the machine's first message says: the
   * header goes in the global configuration, for the forge's origin only.
   */
  const sandbox = async (credential: string | null): Promise<Record<string, string>> => {
    const home = tempDir("bearer-home");
    const gitEnv = { GIT_CONFIG_GLOBAL: join(home, "gitconfig") };
    if (credential !== null) {
      await git(
        [
          "config",
          "--global",
          `http.${origin}/.extraHeader`,
          `Authorization: Bearer ${credential}`,
        ],
        { env: gitEnv },
      );
    }
    return gitEnv;
  };

  it("clones the branch and pushes it, and nothing else, with the machine's token", async () => {
    const gitEnv = await sandbox(token);
    schemes.length = 0;
    const clone = join(tempDir("bearer-clone"), "repo");
    await git(["clone", "-q", "--branch", BRANCH, remote, clone], { env: gitEnv });
    expect(await gitOut(["rev-parse", "HEAD"], { cwd: clone })).toBe(main);
    // Reading is the whole repository's: the default branch came too.
    expect(await gitOut(["rev-parse", "origin/main"], { cwd: clone })).toBe(main);

    const pushed = await commitFile(clone, "fix.txt", "fixed\n", "Fix it");
    await git(["push", "-q", "origin", BRANCH], { cwd: clone, env: gitEnv });
    expect(await gitOut(["ls-remote", repo.url, REF], { cwd: clone })).toContain(pushed);
    // A forced update of its own branch is still its own branch.
    await git(["commit", "-q", "--amend", "-m", "Fix it properly"], { cwd: clone });
    const amended = await gitOut(["rev-parse", "HEAD"], { cwd: clone });
    await git(["push", "-q", "--force", "origin", BRANCH], { cwd: clone, env: gitEnv });
    expect(await gitOut(["ls-remote", repo.url, REF], { cwd: clone })).toContain(amended);

    // Every request carried the Bearer header: info/refs, upload-pack and receive-pack.
    expect(schemes.length).toBeGreaterThanOrEqual(5);
    expect(new Set(schemes)).toEqual(new Set(["Bearer"]));

    const refused = async (...refspec: string[]) => {
      const result = await git(["push", "origin", ...refspec], {
        cwd: clone,
        env: gitEnv,
        allowFailure: true,
      });
      expect(result.status, refspec.join(" ")).not.toBe(0);
      return result.stderr;
    };
    const OWN_ONLY = "this credential may only push to its own branch";
    // Another branch, new or existing, the default branch above all.
    expect(await refused(`${BRANCH}:refs/heads/work/other`)).toContain(OWN_ONLY);
    expect(await refused(`${BRANCH}:refs/heads/main`)).toContain(OWN_ONLY);
    // A tag.
    await git(["tag", "v1"], { cwd: clone });
    expect(await refused("v1")).toContain(OWN_ONLY);
    // Its own branch together with another: the whole push is refused for the other.
    expect(await refused(BRANCH, `${BRANCH}:refs/heads/work/other`)).toContain(OWN_ONLY);
    // Deleting its own branch.
    expect(await refused(`:${REF}`)).toContain("this credential may not delete its branch");
    // A ref that is nobody's to push.
    expect(await refused(`${BRANCH}:refs/infrawrench/versions/x`)).toContain(
      "this ref is managed by the server",
    );

    // Nothing but the branch moved.
    const refs = await gitOut(["ls-remote", repo.url], { cwd: clone });
    expect(
      refs
        .split("\n")
        .map((line) => line.split("\t")[1])
        .sort(),
    ).toEqual(["HEAD", "refs/heads/main", REF].sort());
    expect(refs).toContain(`${main}\trefs/heads/main`);
    expect(refs).toContain(`${amended}\t${REF}`);
  });

  it("asks for credentials without the header, and refuses what is not a branch's push token", async () => {
    const clone = (gitEnv: Record<string, string>) =>
      git(["clone", "-q", remote, join(tempDir("bearer-refused"), "repo")], {
        env: gitEnv,
        allowFailure: true,
      });
    // Nothing: the private repository asks, as it would for one that is not there.
    const bare = await fetch(`${remote}/info/refs?service=git-upload-pack`);
    expect(bare.status).toBe(401);
    expect(bare.headers.get("www-authenticate")).toContain("Basic");
    expect((await clone(await sandbox(null))).status).not.toBe(0);

    // A Bearer header that is not a token of ours.
    expect((await clone(await sandbox("not-a-token"))).status).not.toBe(0);
    // Signed with another key.
    const forged = await mintJobToken("another-key-of-at-least-thirty-two-characters!", {
      repositoryId: REPO_ID,
      write: true,
      ref: REF,
    });
    expect((await clone(await sandbox(forged))).status).not.toBe(0);
    // An agent's marker token is no Git credential at all.
    const marker = await mintJobToken(KEY, { repositoryId: REPO_ID, write: true, agent: REF });
    expect((await clone(await sandbox(marker))).status).not.toBe(0);
    for (const refusedToken of [forged, marker]) {
      const answer = await fetch(`${remote}/info/refs?service=git-receive-pack`, {
        headers: { authorization: `Bearer ${refusedToken}` },
      });
      expect(answer.status).toBe(401);
    }
    // Another repository's branch token: authenticated, and this repository is not there for it.
    const elsewhere = await mintJobToken(KEY, { repositoryId: "repo-2", write: true, ref: REF });
    const hidden = await fetch(`${remote}/info/refs?service=git-upload-pack`, {
      headers: { authorization: `Bearer ${elsewhere}` },
    });
    expect(hidden.status).toBe(404);

    // A read-only branch token clones and does not push.
    const readOnly = await mintJobToken(KEY, { repositoryId: REPO_ID, write: false, ref: REF });
    const gitEnv = await sandbox(readOnly);
    const read = join(tempDir("bearer-read"), "repo");
    await git(["clone", "-q", "--branch", BRANCH, remote, read], { env: gitEnv });
    await commitFile(read, "more.txt", "more\n", "More");
    const push = await git(["push", "origin", BRANCH], {
      cwd: read,
      env: gitEnv,
      allowFailure: true,
    });
    expect(push.status).not.toBe(0);
    expect(push.stderr).toContain("You do not have permission to push to acme/infra.");
  });

  it("takes the same token as Basic, with the same limits", async () => {
    const basic = [
      "-c",
      `http.extraHeader=Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
    ];
    const clone = join(tempDir("bearer-basic"), "repo");
    await git([...basic, "clone", "-q", "--branch", BRANCH, remote, clone]);
    await commitFile(clone, "basic.txt", "basic\n", "Over Basic");
    await git([...basic, "push", "-q", "origin", BRANCH], { cwd: clone });
    const other = await git([...basic, "push", "origin", `${BRANCH}:refs/heads/work/other`], {
      cwd: clone,
      allowFailure: true,
    });
    expect(other.status).not.toBe(0);
    expect(other.stderr).toContain("this credential may only push to its own branch");
  });
});
