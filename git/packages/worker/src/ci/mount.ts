/**
 * What `src/index.ts` wires for the internal CI route (`secret-files.ts`):
 * job tokens, Postgres and the repository's Durable Object.
 */
import { verifyJobToken } from "../auth/job-token";
import { keepAlive, withDb } from "../db/client";
import { getRepositoryById } from "../db/repositories";
import { secretCiLendOn } from "../db/secret-ci-lends";
import { recordSecretEvents } from "../db/secret-readers";
import type { Env } from "../env";
import { describeError } from "../http/log";
import type { Ctx, Route } from "../http/router";
import { repoReaderFor } from "../repo/select";
import { type CiSecretFilesDeps, ciSecretFiles, listCiSecretFiles } from "./secret-files";

const deps = (env: Env): CiSecretFilesDeps => ({
  verify: (token, expect) =>
    verifyJobToken(
      env.GIT_JOB_TOKEN_KEY,
      token,
      undefined,
      expect.secretFiles !== undefined ? { secretFiles: expect.secretFiles } : {},
    ),
  repository: getRepositoryById,
  lendOn: secretCiLendOn,
  // The locator as the API makes it (`api/context.ts` `locatorOf`), without loading the API.
  reader: ({ repository, owner }) =>
    repoReaderFor(env, { id: repository.id, owner: owner.slug, name: repository.name }),
  record: (events) => {
    void keepAlive(
      recordSecretEvents(events).catch((error: unknown) =>
        console.error(`[git] could not record a CI secret file reveal: ${describeError(error)}`),
      ),
    );
  },
});

export const ciSecretFilesFetch = (
  request: Request,
  env: Env,
  ctx: Ctx,
  route: Extract<Route, { kind: "ci-secret-files" }>,
): Promise<Response> =>
  withDb(env, ctx, () =>
    route.action === "list"
      ? listCiSecretFiles(request, deps(env))
      : ciSecretFiles(request, deps(env)),
  );
