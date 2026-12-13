/**
 * `proxy.wakebox.io/http/:alias/*` host-bound `http_header` secret proxy.
 *
 * Lets agents call third-party APIs while Wakebox injects the decrypted
 * credential header at the proxy edge so the container never sees the secret.
 */
import {
  createSecretMasker,
  validatePublicHttpsUrl,
  verifyProxyToken,
} from "@infrawrench/wakebox-core";

export interface HttpHeaderSecretBinding {
  readonly agentId: string;
  readonly activeWakeEpoch: number;
  readonly allowedHost: string;
  readonly headerName: string;
  readonly decryptedHeaderValue: string;
}

export interface HttpHeaderProxyDeps {
  readonly signingKey: string;
  readonly resolveAlias: (
    agentId: string,
    alias: string,
  ) => Promise<HttpHeaderSecretBinding | null>;
  readonly fetcher?: typeof fetch;
}

export async function handleHttpHeaderProxyRequest(
  request: Request,
  alias: string,
  subPath: string,
  deps: HttpHeaderProxyDeps,
): Promise<Response> {
  const auth = request.headers.get("authorization");
  const token = auth?.startsWith("Bearer ") ? auth.slice(7).trim() : null;
  if (!token) return Response.json({ error: "Missing PROXY_TOKEN" }, { status: 401 });

  const verified = await verifyProxyToken(token, deps.signingKey);
  if (!verified.valid) return Response.json({ error: verified.reason }, { status: 401 });

  const binding = await deps.resolveAlias(verified.claims.agentId, alias);
  if (!binding || binding.activeWakeEpoch !== verified.claims.wakeEpoch) {
    return Response.json({ error: "Secret alias not found" }, { status: 404 });
  }

  const incomingUrl = new URL(request.url);
  const targetUrl = `https://${binding.allowedHost}${subPath}${incomingUrl.search}`;
  const ssrf = validatePublicHttpsUrl(targetUrl);
  if (!ssrf.ok) {
    return Response.json({ error: ssrf.reason, code: "ssrf_blocked" }, { status: 403 });
  }

  const outHeaders = new Headers();
  const ct = request.headers.get("content-type");
  if (ct) outHeaders.set("content-type", ct);
  const accept = request.headers.get("accept");
  if (accept) outHeaders.set("accept", accept);
  outHeaders.set(binding.headerName, binding.decryptedHeaderValue);

  const fetcher = deps.fetcher ?? fetch;
  const upstreamRes = await fetcher(ssrf.url.toString(), {
    method: request.method,
    headers: outHeaders,
    body:
      request.method === "GET" || request.method === "HEAD" ? null : await request.arrayBuffer(),
    redirect: "error",
  });

  const MAX_RESPONSE_BYTES = 512 * 1024;
  const masker = createSecretMasker([binding.decryptedHeaderValue]);
  const buf = await upstreamRes.arrayBuffer();
  const sliced = buf.byteLength > MAX_RESPONSE_BYTES ? buf.slice(0, MAX_RESPONSE_BYTES) : buf;
  const ctHeader = upstreamRes.headers.get("content-type") ?? "application/json";
  const isTextLike =
    ctHeader.includes("json") ||
    ctHeader.includes("text/") ||
    ctHeader.includes("xml") ||
    ctHeader.includes("javascript");
  if (!isTextLike) {
    return new Response(sliced, {
      status: upstreamRes.status,
      headers: {
        "content-type": ctHeader,
        "cache-control": "no-store",
      },
    });
  }
  const text = new TextDecoder().decode(sliced);
  return new Response(masker.mask(text), {
    status: upstreamRes.status,
    headers: {
      "content-type": ctHeader,
      "cache-control": "no-store",
    },
  });
}
