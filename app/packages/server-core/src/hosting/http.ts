/**
 * The one way the engine calls an upstream of its own (Cloudflare, the
 * router's admin API, the VM fleet): a bounded request with a bearer token,
 * no redirect followed, and a typed error that says whether trying again can
 * help. Nothing here logs a token, a body or a header.
 */

export type Fetcher = typeof fetch;

/** An upstream answered with an error, or could not be reached. */
export class HostingUpstreamError extends Error {
  constructor(
    readonly upstream: string,
    /** The HTTP status, or 0 when nothing answered. */
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "HostingUpstreamError";
  }

  /** A timeout, a refused connection, 408, 429 or a 5xx: worth another attempt later. */
  get retryable(): boolean {
    return this.status === 0 || this.status === 408 || this.status === 429 || this.status >= 500;
  }
}

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_ERROR_TEXT = 300;

export interface UpstreamRequest {
  upstream: string;
  url: string;
  token: string;
  method?: string;
  body?: RequestInit["body"];
  contentType?: string;
  timeoutMs?: number;
  fetcher?: Fetcher;
}

/** Send one request; a non-2xx answer or a network failure is a `HostingUpstreamError`. */
export async function upstream(req: UpstreamRequest): Promise<Response> {
  const headers: Record<string, string> = { Authorization: `Bearer ${req.token}` };
  if (req.contentType) headers["Content-Type"] = req.contentType;
  let res: Response;
  try {
    res = await (req.fetcher ?? fetch)(req.url, {
      method: req.method ?? "GET",
      headers,
      body: req.body ?? null,
      redirect: "error",
      signal: AbortSignal.timeout(req.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch (err) {
    const why = err instanceof Error ? err.name : "error";
    throw new HostingUpstreamError(
      req.upstream,
      0,
      `${req.upstream} could not be reached (${why})`,
    );
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new HostingUpstreamError(
      req.upstream,
      res.status,
      `${req.upstream} answered ${res.status}${text ? `: ${clip(errorText(text))}` : ""}`,
    );
  }
  return res;
}

/** The same, reading a JSON answer (null for an empty one). */
export async function upstreamJson<T>(req: UpstreamRequest): Promise<T> {
  const res = await upstream(req);
  const text = await res.text();
  if (!text) return null as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HostingUpstreamError(
      req.upstream,
      res.status,
      `${req.upstream} answered with no JSON`,
    );
  }
}

/** A JSON body's `error`, `message` or Cloudflare `errors[].message`, else the text. */
function errorText(text: string): string {
  try {
    const body = JSON.parse(text) as Record<string, unknown>;
    if (Array.isArray(body["errors"]) && body["errors"].length > 0) {
      return (body["errors"] as { message?: unknown }[])
        .map((e) => (typeof e.message === "string" ? e.message : ""))
        .filter(Boolean)
        .join("; ");
    }
    for (const key of ["error", "message"]) {
      if (typeof body[key] === "string") return body[key] as string;
    }
  } catch {
    // not JSON: the text itself
  }
  return text;
}

function clip(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= MAX_ERROR_TEXT ? line : `${line.slice(0, MAX_ERROR_TEXT - 1)}…`;
}

/** Whether an error is worth retrying: an upstream's retryable answer, or anything not ours. */
export function retryableError(err: unknown): boolean {
  if (err instanceof HostingUpstreamError) return err.retryable;
  return true;
}

/** An error as one line for a row's message: never a stack, never a body. */
export function describeError(err: unknown): string {
  if (err instanceof Error) return clip(err.message || err.name);
  return clip(String(err));
}
