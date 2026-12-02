/**
 * `AUTH_PATHS.githubCallback` (`/auth/github/callback`): where GitHub sends
 * the browser back, with `code` and `state`, after the person authorizes
 * the forge's GitHub App (`github.connect` began it). A redirect, not an
 * endpoint: it exchanges the code (`accounts.ts`) and sends the browser on
 * to the page it came from, with one word saying how it went.
 *
 * **The `state` has to come back in the session that started it**, as a T3
 * Code sign-in's does (`t3/callback.ts`): it names the person's own row, so
 * a link with somebody else's `code` and `state` connects nothing to
 * whoever follows it. Nothing from the query reaches the answer or a log.
 */
import { AUTH_PATHS } from "@infrawrench/git-contract";
import type { Authenticated } from "../auth/authenticate";
import { type Env, siteOrigin } from "../env";
import { githubAppConfig, githubAppDeps } from "./app";
import { completeGithubSignIn } from "./accounts";

/** Where the browser lands when there is no sign-in to go back to. */
export const GITHUB_SETTINGS_PATH = "/settings/github";

export const githubRedirectUri = (env: Env): string =>
  `${siteOrigin(env)}${AUTH_PATHS.githubCallback}`;

const redirect = (location: string, cookies: readonly string[] = []): Response => {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
};

/** `path` with `github=<outcome>` added, for the page to say how the sign-in went. */
const withOutcome = (path: string, outcome: "connected" | "failed" | "taken"): string => {
  const [before, hash = ""] = path.split("#", 2) as [string, string?];
  const joined = `${before}${before.includes("?") ? "&" : "?"}github=${outcome}`;
  return hash === "" ? joined : `${joined}#${hash}`;
};

export interface GithubCallbackDeps {
  readonly authenticate: (request: Request, env: Env) => Promise<Authenticated>;
}

/** Call inside `withDb`. */
export const handleGithubCallback = async (
  request: Request,
  env: Env,
  deps: GithubCallbackDeps,
): Promise<Response> => {
  if (request.method !== "GET") {
    return new Response("Method Not Allowed\n", {
      status: 405,
      headers: { allow: "GET", "cache-control": "no-store" },
    });
  }
  const config = githubAppConfig(env);
  const failed = withOutcome(GITHUB_SETTINGS_PATH, "failed");
  if (config === null) return redirect(failed);
  const authenticated = await deps.authenticate(request, env);
  const principal = authenticated.principal;
  // Signed out, or not a browser's session: the state is left for its owner.
  if (principal.kind !== "user" || principal.via !== "session") return redirect(failed);
  const query = new URL(request.url).searchParams;
  const error = query.get("error");
  const outcome = await completeGithubSignIn(
    config,
    githubAppDeps(),
    principal.userId,
    query.get("state") ?? "",
    error === null ? query.get("code") : null,
    githubRedirectUri(env),
    GITHUB_SETTINGS_PATH,
  );
  if (outcome === null) return redirect(failed, authenticated.setCookies);
  return redirect(withOutcome(outcome.returnTo, outcome.kind), authenticated.setCookies);
};
