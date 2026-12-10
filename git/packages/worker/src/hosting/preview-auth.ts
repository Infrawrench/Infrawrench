/**
 * Preview authentication handoff (`GET /auth/preview`) for private
 * `*.ombudpreviews.com` deployments and custom domains with `repo_members`
 * protection.
 *
 * Verifies the caller's Ombud session + `repoAccess >= read`, verifies the
 * redirect target belongs to that project's preview domain or an active custom
 * domain (preventing open redirects), and redirects back with a short-lived
 * HMAC-signed token that the hosting edge router exchanges for an HttpOnly
 * cookie.
 */
import { eq } from "drizzle-orm";
import { signPreviewAuthToken } from "@infrawrench/git-hosting";
import { gitHostingCustomDomains } from "@infrawrench/server-core/db/schema";
import { authenticateRequest } from "../auth/authenticate";
import { repoAccess } from "../auth/repo-access";
import { db } from "../db/client";
import { getRepositoryById, toRepoForAccess } from "../db/repositories";
import type { Env } from "../env";
import { getHostingProjectById, previewDomainOf } from "./store";

export async function handlePreviewAuth(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const projectId = url.searchParams.get("projectId") ?? "";
  const redirectRaw = url.searchParams.get("redirect") ?? "";
  if (!projectId || !redirectRaw) {
    return new Response("Missing projectId or redirect parameter", { status: 400 });
  }

  let redirectUrl: URL;
  try {
    redirectUrl = new URL(redirectRaw);
  } catch {
    return new Response("Invalid redirect URL", { status: 400 });
  }
  if (redirectUrl.protocol !== "https:" && redirectUrl.protocol !== "http:") {
    return new Response("Invalid redirect protocol", { status: 400 });
  }

  const project = await getHostingProjectById(projectId);
  if (!project) return new Response("Not found", { status: 404 });

  // Validate redirect host belongs to this project (either *.ombudpreviews.com or an attached custom domain)
  const previewDomain = previewDomainOf(env).toLowerCase();
  const hostLower = redirectUrl.hostname.toLowerCase();
  let hostAllowed =
    hostLower === `${project.slugLower}.${previewDomain}` ||
    hostLower.endsWith(`--${project.slugLower}.${previewDomain}`);
  if (!hostAllowed) {
    const [domain] = await db
      .select({ id: gitHostingCustomDomains.id })
      .from(gitHostingCustomDomains)
      .where(eq(gitHostingCustomDomains.hostnameLower, hostLower))
      .limit(1);
    hostAllowed = domain !== undefined;
  }
  if (!hostAllowed) {
    return new Response("Redirect host does not belong to this project", { status: 403 });
  }

  // Require signed-in Ombud session; redirect to sign-in if unauthenticated
  const auth = await authenticateRequest(request, env);
  if (auth.principal.kind === "anonymous") {
    const signIn = new URL("/auth/sign-in", url.origin);
    signIn.searchParams.set("returnTo", `${url.pathname}${url.search}`);
    return Response.redirect(signIn.toString(), 302);
  }

  const repo = await getRepositoryById(project.repositoryId);
  if (!repo) return new Response("Not found", { status: 404 });
  const level = await repoAccess(auth.principal, toRepoForAccess(repo));
  if (level === "none") {
    return new Response("You do not have read access to this private repository preview.", {
      status: 403,
    });
  }

  const signingSecret =
    env.HOSTING_PREVIEW_SIGNING_KEY ?? env.GIT_JOB_TOKEN_KEY ?? "dev-preview-secret";
  const token = await signPreviewAuthToken(
    {
      pid: project.id,
      mode: "repo_members",
      ...(auth.principal.kind === "user" ? { uid: auth.principal.userId } : {}),
      exp: Math.floor(Date.now() / 1000) + 28_800,
    },
    signingSecret,
  );
  redirectUrl.searchParams.set("token", token);
  return Response.redirect(redirectUrl.toString(), 302);
}
