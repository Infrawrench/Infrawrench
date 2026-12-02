// `invoke` backend, protocol `aws-lambda`: the router calls Lambda's Invoke
// API itself, signed with SigV4 under the short-lived credentials the control
// plane published for the backend's `credentialKey`, and speaks API
// Gateway's HTTP API payload format 2.0 both ways, which is what web
// frameworks' Lambda adapters already read.
//
// Invoke: POST /2015-03-31/functions/{FunctionName}/invocations?Qualifier=
// https://docs.aws.amazon.com/lambda/latest/api/API_Invoke.html
// Payload 2.0 (event and response):
// https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-develop-integrations-lambda.html
//
// Limits that follow from Invoke: a synchronous payload is at most 6 MB, so
// a request body over 4.4 MB (base64 grows it by a third) answers 413
// without calling; responses are buffered, so there is no streaming and no
// WebSocket (426).

import { isBearerCredentials, type RouterCredentials } from "../credentials";
import { signAwsRequest } from "../sigv4";
import { BackendError, isUpgrade, type BackendCall, type BackendDeps } from "./types";

export const MAX_LAMBDA_BODY_BYTES = 4_400_000;

const TEXT_TYPES =
  /^(text\/|application\/(json|xml|javascript|x-www-form-urlencoded|[a-z.+-]*\+(json|xml)))/i;

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

function fromBase64(text: string): Uint8Array {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** API Gateway's `requestContext.time`: `12/Mar/2020:19:03:58 +0000`. */
function gatewayTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${p(d.getUTCDate())}/${MONTHS[d.getUTCMonth()]}/${d.getUTCFullYear()}:` +
    `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`
  );
}

export interface LambdaEvent {
  version: "2.0";
  routeKey: "$default";
  rawPath: string;
  rawQueryString: string;
  cookies?: string[];
  headers: Record<string, string>;
  queryStringParameters?: Record<string, string>;
  requestContext: {
    accountId: string;
    apiId: string;
    domainName: string;
    domainPrefix: string;
    http: { method: string; path: string; protocol: string; sourceIp: string; userAgent: string };
    requestId: string;
    routeKey: "$default";
    stage: "$default";
    time: string;
    timeEpoch: number;
  };
  body?: string;
  isBase64Encoded: boolean;
}

/** The HTTP API 2.0 event for a request whose body has been read. */
export function lambdaEvent(
  request: Request,
  url: URL,
  body: Uint8Array,
  requestId: string,
  now: number,
): LambdaEvent {
  const headers: Record<string, string> = {};
  let cookies: string[] | undefined;
  request.headers.forEach((value, name) => {
    const key = name.toLowerCase();
    if (key === "cookie") {
      cookies = value
        .split(";")
        .map((c) => c.trim())
        .filter((c) => c !== "");
      return;
    }
    headers[key] = headers[key] === undefined ? value : `${headers[key]},${value}`;
  });
  const query: Record<string, string> = {};
  for (const [k, v] of url.searchParams) {
    query[k] = query[k] === undefined ? v : `${query[k]},${v}`;
  }
  const host = url.hostname;
  const event: LambdaEvent = {
    version: "2.0",
    routeKey: "$default",
    rawPath: url.pathname,
    rawQueryString: url.search.startsWith("?") ? url.search.slice(1) : url.search,
    headers,
    requestContext: {
      accountId: "anonymous",
      apiId: "infrawrench",
      domainName: host,
      domainPrefix: host.split(".")[0] ?? host,
      http: {
        method: request.method.toUpperCase(),
        path: url.pathname,
        protocol: "HTTP/1.1",
        sourceIp: request.headers.get("cf-connecting-ip") ?? "",
        userAgent: request.headers.get("user-agent") ?? "",
      },
      requestId,
      routeKey: "$default",
      stage: "$default",
      time: gatewayTime(now),
      timeEpoch: now,
    },
    isBase64Encoded: false,
  };
  if (cookies && cookies.length > 0) event.cookies = cookies;
  if (Object.keys(query).length > 0) event.queryStringParameters = query;
  if (body.length > 0) {
    const type = request.headers.get("content-type") ?? "";
    let text: string | null = null;
    if (TEXT_TYPES.test(type)) {
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(body);
      } catch {
        text = null;
      }
    }
    if (text !== null) {
      event.body = text;
    } else {
      event.body = toBase64(body);
      event.isBase64Encoded = true;
    }
  }
  return event;
}

/** A function's answer as an HTTP response (payload 2.0 rules). */
export function lambdaResponse(payloadText: string): Response {
  let payload: unknown;
  try {
    payload = JSON.parse(payloadText);
  } catch {
    throw new BackendError(502, "the function's answer is not JSON");
  }
  const structured =
    typeof payload === "object" &&
    payload !== null &&
    !Array.isArray(payload) &&
    typeof (payload as { statusCode?: unknown }).statusCode === "number";
  if (!structured) {
    // No statusCode: API Gateway answers 200 with the payload as a JSON body.
    return new Response(payloadText, {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  const p = payload as {
    statusCode: number;
    headers?: Record<string, unknown>;
    multiValueHeaders?: Record<string, unknown>;
    cookies?: unknown;
    body?: unknown;
    isBase64Encoded?: unknown;
  };
  const status = Math.trunc(p.statusCode);
  if (status < 200 || status > 599)
    throw new BackendError(502, "the function's statusCode is invalid");
  const headers = new Headers();
  for (const [name, value] of Object.entries(p.headers ?? {})) {
    if (value === null || value === undefined) continue;
    headers.set(name, String(value));
  }
  for (const [name, values] of Object.entries(p.multiValueHeaders ?? {})) {
    if (!Array.isArray(values)) continue;
    headers.delete(name);
    for (const v of values) headers.append(name, String(v));
  }
  if (Array.isArray(p.cookies)) {
    for (const cookie of p.cookies) {
      if (typeof cookie === "string") headers.append("set-cookie", cookie);
    }
  }
  const nullBody = status === 204 || status === 304;
  let body: Uint8Array | string | null = null;
  if (!nullBody && typeof p.body === "string" && p.body !== "") {
    body = p.isBase64Encoded === true ? fromBase64(p.body) : p.body;
  }
  return new Response(body, { status, headers });
}

export function lambdaInvokeUrl(
  endpoint: string,
  resource: string,
  qualifier: string | null,
): string {
  const base = endpoint.endsWith("/") ? endpoint.slice(0, -1) : endpoint;
  const q = qualifier ? `?Qualifier=${encodeURIComponent(qualifier)}` : "";
  return `${base}/2015-03-31/functions/${encodeURIComponent(resource)}/invocations${q}`;
}

export async function callLambda(call: BackendCall, deps: BackendDeps): Promise<Response> {
  const backend = call.target.backend;
  if (backend.kind !== "invoke" || backend.protocol !== "aws-lambda") {
    throw new Error("not an aws-lambda backend");
  }
  if (isUpgrade(call.request))
    throw new BackendError(426, "this route's function does not take WebSockets");
  const declared = Number(call.request.headers.get("content-length") ?? "0");
  if (declared > MAX_LAMBDA_BODY_BYTES)
    throw new BackendError(413, "the request body is too large");
  const body = new Uint8Array(await call.request.arrayBuffer());
  if (body.length > MAX_LAMBDA_BODY_BYTES)
    throw new BackendError(413, "the request body is too large");

  const credentials: RouterCredentials | null = await deps.credentials(backend.credentialKey);
  if (credentials === null || isBearerCredentials(credentials))
    throw new BackendError(503, "the function's credentials are not available");

  const now = deps.now();
  const event = lambdaEvent(call.request, call.url, body, call.traceId, now);
  const payload = JSON.stringify(event);
  const url = lambdaInvokeUrl(backend.endpoint, backend.resource, backend.qualifier);
  const signed = await signAwsRequest({
    method: "POST",
    url,
    headers: { "content-type": "application/json" },
    body: payload,
    region: backend.region,
    service: "lambda",
    credentials,
    date: new Date(now),
  });
  const res = await deps.fetch(url, { method: "POST", headers: signed, body: payload });
  const text = await res.text();
  if (res.status === 429) throw new BackendError(503, "the function is throttled");
  if (res.status === 413) throw new BackendError(413, "the request is too large for the function");
  if (res.status !== 200)
    throw new BackendError(502, `the function could not be invoked (${res.status})`);
  if (res.headers.has("x-amz-function-error")) throw new BackendError(502, "the function failed");
  return lambdaResponse(text);
}
