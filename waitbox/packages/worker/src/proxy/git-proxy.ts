/**
 * `proxy.waitbox.io/git/:bindingId.git/*` Git Smart HTTP Credential Proxy.
 *
 * Zero Git tokens ever enter containers:
 *  - Verifies wake-epoch `PROXY_TOKEN` (`wbt_...`)
 *  - Enforces the single explicitly bound repository allowlist
 *  - Enforces `read` (403 on `git-receive-pack`), `write_branch` (pkt-line
 *    ref-prefix check blocking `main`, tags, and deletes), and `write`
 *  - Injects single-repo GitHub Installation Token or Ombud OAuth token just
 *    in time, streams the packfile, and strips credentials from any errors.
 */
import {
  parseReceivePackRefUpdates,
  validateGitPushPolicy,
  verifyProxyToken,
  type GitPermission,
} from "@infrawrench/waitbox-core";

export interface GitProxyBinding {
  readonly id: string;
  readonly agentId: string;
  readonly activeWakeEpoch: number;
  readonly provider: "github" | "ombud";
  readonly repoOwner: string;
  readonly repoName: string;
  readonly permissions: GitPermission;
  readonly allowedPushRefPrefix: string | null;
  readonly revoked: boolean;
  /** Upstream HTTPS base (`https://github.com` or `https://ombud.io`). */
  readonly upstreamOrigin: string;
  /** Freshly minted single-repo GitHub installation token or Ombud OAuth token. */
  readonly upstreamBearerToken: string;
}

export interface GitProxyDeps {
  readonly signingKey: string;
  readonly resolveBinding: (bindingId: string) => Promise<GitProxyBinding | null>;
  readonly fetcher?: typeof fetch;
}

function extractGitProxyToken(request: Request): string | null {
  const auth = request.headers.get("authorization");
  if (!auth) return null;
  if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
  if (auth.startsWith("Basic ")) {
    try {
      const decoded = atob(auth.slice(6).trim());
      const colon = decoded.indexOf(":");
      return colon >= 0 ? decoded.slice(colon + 1) : decoded;
    } catch {
      return null;
    }
  }
  return null;
}

export async function handleGitProxyRequest(
  request: Request,
  bindingId: string,
  gitSubPath: string,
  deps: GitProxyDeps,
): Promise<Response> {
  const token = extractGitProxyToken(request);
  if (!token) {
    return new Response("Authentication required", {
      status: 401,
      headers: { "www-authenticate": 'Basic realm="waitbox-git-proxy"' },
    });
  }

  const verified = await verifyProxyToken(token, deps.signingKey);
  if (!verified.valid) {
    return Response.json({ error: verified.reason }, { status: 401 });
  }

  const binding = await deps.resolveBinding(bindingId);
  if (
    !binding ||
    binding.revoked ||
    binding.agentId !== verified.claims.agentId ||
    binding.activeWakeEpoch !== verified.claims.wakeEpoch
  ) {
    return Response.json({ error: "Repository binding not found or revoked" }, { status: 404 });
  }

  const url = new URL(request.url);
  const serviceParam = url.searchParams.get("service");
  const isReceivePack =
    gitSubPath === "/git-receive-pack" ||
    (gitSubPath === "/info/refs" && serviceParam === "git-receive-pack");

  if (isReceivePack && binding.permissions === "read") {
    return Response.json(
      { error: "Push rejected: repository binding is read-only", code: "git_read_only" },
      { status: 403 },
    );
  }

  let bodyToForward: ArrayBuffer | null = null;
  if (gitSubPath === "/git-receive-pack" && request.method === "POST") {
    bodyToForward = await request.arrayBuffer();
    let updates;
    try {
      updates = parseReceivePackRefUpdates(new Uint8Array(bodyToForward));
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : "Malformed receive-pack body" },
        { status: 400 },
      );
    }

    const policy = validateGitPushPolicy(
      updates,
      binding.permissions,
      binding.allowedPushRefPrefix,
    );
    if (!policy.allowed) {
      return Response.json(
        { error: policy.reason, code: "git_ref_forbidden", refName: policy.refName },
        { status: 403 },
      );
    }
  } else if (request.method !== "GET" && request.method !== "HEAD") {
    bodyToForward = await request.arrayBuffer();
  }

  const safeOwner = encodeURIComponent(binding.repoOwner);
  const safeRepo = encodeURIComponent(binding.repoName);
  const upstreamUrl = `${binding.upstreamOrigin.replace(/\/+$/, "")}/${safeOwner}/${safeRepo}.git${gitSubPath}${url.search}`;

  const headers = new Headers();
  const forwardContentType = request.headers.get("content-type");
  if (forwardContentType) headers.set("content-type", forwardContentType);
  const accept = request.headers.get("accept");
  if (accept) headers.set("accept", accept);
  const gitProtocol = request.headers.get("git-protocol");
  if (gitProtocol) headers.set("git-protocol", gitProtocol);

  const basicUser = binding.provider === "github" ? "x-access-token" : "x-ombud-token";
  headers.set("authorization", `Basic ${btoa(`${basicUser}:${binding.upstreamBearerToken}`)}`);

  const fetcher = deps.fetcher ?? fetch;
  try {
    const upstreamRes = await fetcher(upstreamUrl, {
      method: request.method,
      headers,
      body: bodyToForward,
      redirect: "manual",
    });

    const resHeaders = new Headers();
    const upstreamCt = upstreamRes.headers.get("content-type");
    if (upstreamCt) resHeaders.set("content-type", upstreamCt);
    resHeaders.set("cache-control", "no-store");

    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      headers: resHeaders,
    });
  } catch {
    // Strip upstream error details so credentials can never leak into logs or container stderr.
    return Response.json({ error: "Upstream Git host request failed" }, { status: 502 });
  }
}
