/**
 * Pure request router for `*.ombudpreviews.com` and Cloudflare for SaaS custom
 * domains.
 *
 * Responsibilities:
 * 1. Resolve hostname to project + branch/deployment + retained skew versions.
 * 2. Enforce preview protection (`auto` = public for public repos, repo_members
 *    for private repos; plus explicit `public`, `repo_members`, or `password`).
 * 3. Enforce skew protection across BOTH Cloudflare Workers and AWS Lambda
 *    SnapStart aliases using `resolveSkewTarget`.
 * 4. Route native routes (or `X-Ombud-Fallback: lambda` responses) seamlessly
 *    to the pinned deployment's AWS Lambda SnapStart Function URL.
 */
import {
  DEFAULT_HOSTING_PREVIEW_DOMAIN,
  type HostingPreviewProtection,
} from "@infrawrench/client-core";
import {
  DEFAULT_SKEW_PROTECTION,
  PREVIEW_AUTH_COOKIE,
  buildSkewCookieHeader,
  matchesNativeRoute,
  parseHostingHost,
  readCookie,
  resolveEffectiveProtection,
  resolveSkewTarget,
  signPreviewAuthToken,
  verifyPreviewAuthToken,
  verifyPreviewPassword,
  type DeploySkewProtectionConfig,
  type ParsedHostingHost,
  type SkewDeploymentVersion,
} from "@infrawrench/git-hosting";

export interface ResolvedHostingTarget {
  readonly projectId: string;
  readonly projectSlug: string;
  readonly organizationId: string | null;
  readonly repoOwner: string;
  readonly repoName: string;
  readonly repoVisibility: "public" | "private";
  readonly previewProtection: HostingPreviewProtection;
  readonly previewPasswordHash: string | null;
  readonly skewConfig: DeploySkewProtectionConfig;
  readonly active: SkewDeploymentVersion;
  readonly retained: ReadonlyArray<SkewDeploymentVersion>;
}

export interface HostingRouterDeps {
  readonly previewDomain?: string | undefined;
  readonly ombudOrigin: string;
  readonly previewSigningSecret: string;
  readonly lookupTarget: (parsed: ParsedHostingHost) => Promise<ResolvedHostingTarget | null>;
  readonly dispatchWorker: (scriptName: string, request: Request) => Promise<Response>;
  readonly invokeLambda: (
    deployment: SkewDeploymentVersion,
    request: Request,
    projectId: string,
  ) => Promise<Response>;
  readonly onUsage?: (event: {
    readonly organizationId: string | null;
    readonly projectId: string;
    readonly runtime: "worker" | "lambda";
    readonly durationMs: number;
  }) => void;
}

const PREVIEW_AUTH_CALLBACK_PATH = "/.ombud-preview-auth";
const PREVIEW_PASSWORD_PATH = "/.ombud-preview-password";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderPasswordGateHtml(params: {
  readonly projectSlug: string;
  readonly nextPath: string;
  readonly error?: string | undefined;
}): string {
  const errBlock = params.error
    ? `<p style="color:#ef4444;font-size:13px;margin:0 0 12px">${escapeHtml(params.error)}</p>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Preview Protected - ${escapeHtml(params.projectSlug)}</title>
</head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0a0c;color:#f4f4f5;font-family:system-ui,-apple-system,sans-serif">
  <form method="POST" action="${PREVIEW_PASSWORD_PATH}" style="width:100%;max-width:360px;padding:28px;border:1px solid #27272a;border-radius:12px;background:#111114">
    <h1 style="margin:0 0 6px;font-size:18px;font-weight:600">Protected Preview</h1>
    <p style="margin:0 0 18px;font-size:13px;color:#a1a1aa">Enter the preview password for <strong>${escapeHtml(params.projectSlug)}</strong> to continue.</p>
    ${errBlock}
    <input type="hidden" name="next" value="${escapeHtml(params.nextPath)}" />
    <input type="password" name="password" placeholder="Preview password" required autofocus
      style="width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1px solid #3f3f46;background:#09090b;color:#f4f4f5;font-size:14px;margin-bottom:12px" />
    <button type="submit"
      style="width:100%;padding:10px 14px;border-radius:8px;border:none;background:#f4f4f5;color:#09090b;font-weight:600;font-size:14px;cursor:pointer">
      Unlock preview
    </button>
  </form>
</body>
</html>`;
}

function buildPreviewAuthCookie(token: string, secure: boolean): string {
  const parts = [
    `${PREVIEW_AUTH_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "Max-Age=28800",
    "SameSite=Lax",
    "HttpOnly",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

/** Main Hosting Router handler for `*.ombudpreviews.com` and custom domains. */
export async function handleHostingRouterRequest(
  request: Request,
  deps: HostingRouterDeps,
): Promise<Response> {
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  const parsed = parseHostingHost(host, deps.previewDomain ?? DEFAULT_HOSTING_PREVIEW_DOMAIN);
  const target = await deps.lookupTarget(parsed);
  if (!target) {
    return new Response("Deployment not found", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  const secure = url.protocol === "https:";
  const effectiveProtection = resolveEffectiveProtection(
    target.previewProtection,
    target.repoVisibility,
  );

  // Handle Ombud SSO preview auth callback (`/.ombud-preview-auth?token=...&next=...`)
  if (url.pathname === PREVIEW_AUTH_CALLBACK_PATH && request.method === "GET") {
    const token = url.searchParams.get("token") ?? "";
    const next = url.searchParams.get("next") ?? "/";
    const safeNext = next.startsWith("/") && !next.startsWith("//") ? next : "/";
    const verified = await verifyPreviewAuthToken(
      token,
      deps.previewSigningSecret,
      target.projectId,
    );
    if (!verified) {
      return new Response("Invalid or expired preview authorization token", { status: 403 });
    }
    return new Response(null, {
      status: 302,
      headers: {
        Location: safeNext,
        "Set-Cookie": buildPreviewAuthCookie(token, secure),
        "Cache-Control": "no-store",
      },
    });
  }

  // Handle password submission (`POST /.ombud-preview-password`)
  if (url.pathname === PREVIEW_PASSWORD_PATH && request.method === "POST") {
    const form = await request.formData();
    const password = String(form.get("password") ?? "");
    const nextRaw = String(form.get("next") ?? "/");
    const safeNext = nextRaw.startsWith("/") && !nextRaw.startsWith("//") ? nextRaw : "/";
    if (
      !target.previewPasswordHash ||
      !(await verifyPreviewPassword(password, target.previewPasswordHash))
    ) {
      return new Response(
        renderPasswordGateHtml({
          projectSlug: target.projectSlug,
          nextPath: safeNext,
          error: "Incorrect preview password.",
        }),
        {
          status: 401,
          headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
        },
      );
    }
    const token = await signPreviewAuthToken(
      {
        pid: target.projectId,
        mode: "password",
        exp: Math.floor(Date.now() / 1000) + 28_800,
      },
      deps.previewSigningSecret,
    );
    return new Response(null, {
      status: 302,
      headers: {
        Location: safeNext,
        "Set-Cookie": buildPreviewAuthCookie(token, secure),
        "Cache-Control": "no-store",
      },
    });
  }

  // Enforce preview protection when not public
  if (effectiveProtection !== "public") {
    const cookieToken = readCookie(request.headers.get("cookie"), PREVIEW_AUTH_COOKIE);
    const claims = cookieToken
      ? await verifyPreviewAuthToken(cookieToken, deps.previewSigningSecret, target.projectId)
      : null;

    const authorized =
      claims !== null &&
      (effectiveProtection === "password"
        ? claims.mode === "password"
        : claims.mode === "repo_members");

    if (!authorized) {
      if (effectiveProtection === "password") {
        return new Response(
          renderPasswordGateHtml({
            projectSlug: target.projectSlug,
            nextPath: `${url.pathname}${url.search}`,
          }),
          {
            status: 401,
            headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
          },
        );
      }
      // `repo_members`: redirect browser to Ombud auth handoff which checks `repoAccess >= read`
      const callbackUrl = new URL(PREVIEW_AUTH_CALLBACK_PATH, url.origin);
      callbackUrl.searchParams.set("next", `${url.pathname}${url.search}`);
      const authUrl = new URL("/auth/preview", deps.ombudOrigin);
      authUrl.searchParams.set("projectId", target.projectId);
      authUrl.searchParams.set("redirect", callbackUrl.toString());
      return new Response(null, {
        status: 302,
        headers: {
          Location: authUrl.toString(),
          "Cache-Control": "no-store",
        },
      });
    }
  }

  // Resolve skew-protected deployment target (immutable Worker script + Lambda SnapStart alias!)
  const skewConfig = target.skewConfig ?? DEFAULT_SKEW_PROTECTION;
  const resolution = resolveSkewTarget({
    request,
    active: target.active,
    retained: target.retained,
    config: skewConfig,
  });

  const deploy = resolution.target;
  const startedAt = Date.now();
  const forwardedHeaders = new Headers(request.headers);
  forwardedHeaders.set("x-ombud-deployment-id", deploy.shortId);
  forwardedHeaders.set("x-ombud-project-slug", target.projectSlug);
  forwardedHeaders.set("x-ombud-skew-pinned", resolution.pinned ? "1" : "0");
  if (deploy.awsLambdaAlias) {
    forwardedHeaders.set("x-ombud-lambda-alias", deploy.awsLambdaAlias);
  }

  const forwardedReq = new Request(request.url, {
    method: request.method,
    headers: forwardedHeaders,
    body: request.method === "GET" || request.method === "HEAD" ? null : request.body,
    redirect: "manual",
  });

  // Route to AWS Lambda SnapStart directly when pathname matches `nativeRoutes`
  let upstream: Response;
  let servedBy: "worker" | "lambda" = "worker";

  if (deploy.awsLambdaUrl && matchesNativeRoute(url.pathname, deploy.nativeRoutes)) {
    servedBy = "lambda";
    upstream = await deps.invokeLambda(deploy, forwardedReq, target.projectId);
  } else if (deploy.cfWorkerScript) {
    upstream = await deps.dispatchWorker(deploy.cfWorkerScript, forwardedReq);
    // Support dynamic runtime fallback when the edge Worker encounters a native-only code path
    if (deploy.awsLambdaUrl && upstream.headers.get("x-ombud-fallback") === "lambda") {
      servedBy = "lambda";
      upstream = await deps.invokeLambda(deploy, forwardedReq, target.projectId);
    }
  } else if (deploy.awsLambdaUrl) {
    servedBy = "lambda";
    upstream = await deps.invokeLambda(deploy, forwardedReq, target.projectId);
  } else {
    return new Response("Deployment has no active compute target", { status: 503 });
  }

  deps.onUsage?.({
    organizationId: target.organizationId,
    projectId: target.projectId,
    runtime: servedBy,
    durationMs: Math.max(1, Date.now() - startedAt),
  });

  // Preserve WebSocket upgrades (status 101 / `webSocket` attached by workerd) verbatim;
  // re-wrapping in `new Response(...)` drops the WebSocket handle or throws RangeError.
  if (
    upstream.status === 101 ||
    ("webSocket" in upstream && Boolean((upstream as { webSocket?: unknown }).webSocket))
  ) {
    return upstream;
  }

  // Stamp skew protection headers and cookie on the response
  const outHeaders = new Headers(upstream.headers);
  outHeaders.set("x-ombud-deployment-id", deploy.shortId);
  outHeaders.set(
    "x-ombud-runtime",
    servedBy === "lambda" ? "aws-lambda-snapstart" : "cloudflare-workers",
  );
  if (resolution.stampCookie && skewConfig.enabled) {
    outHeaders.append("set-cookie", buildSkewCookieHeader(deploy.shortId, skewConfig, secure));
  }
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: outHeaders,
  });
}
