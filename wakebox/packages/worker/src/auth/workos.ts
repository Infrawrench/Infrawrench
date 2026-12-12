/**
 * WorkOS AuthKit REST integration for Wakebox (`wakebox.io`), mirroring
 * `git/packages/worker/src/auth/workos.ts` (zero external SDK in bundle).
 */
import type { Env } from "../env";
import { siteOrigin } from "../env";

export interface WorkosConfig {
  readonly baseUrl: string;
  readonly clientId: string;
  readonly apiKey: string;
  readonly redirectUri: string;
}

export const CALLBACK_PATH = "/auth/callback";

export function workosConfig(
  env: Pick<Env, "WORKOS_API_KEY" | "WORKOS_CLIENT_ID" | "WORKOS_API_HOSTNAME" | "SITE_ORIGIN">,
): WorkosConfig {
  const hostname = env.WORKOS_API_HOSTNAME?.trim() || "api.workos.com";
  return {
    baseUrl: /:\d+$/.test(hostname) ? `http://${hostname}` : `https://${hostname}`,
    clientId: env.WORKOS_CLIENT_ID,
    apiKey: env.WORKOS_API_KEY,
    redirectUri: `${siteOrigin(env)}${CALLBACK_PATH}`,
  };
}

export function authorizationUrl(config: WorkosConfig, state: string): string {
  const url = new URL("/user_management/authorize", config.baseUrl);
  url.searchParams.set("provider", "authkit");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", state);
  return url.toString();
}

export function logoutUrl(config: WorkosConfig, sessionId: string, returnTo?: string): string {
  const url = new URL("/user_management/sessions/logout", config.baseUrl);
  url.searchParams.set("session_id", sessionId);
  if (returnTo) url.searchParams.set("return_to", returnTo);
  return url.toString();
}

export interface WorkosAuthResult {
  readonly user: {
    readonly id: string;
    readonly email: string;
    readonly firstName: string | null;
    readonly lastName: string | null;
  };
  readonly organizationId: string | null;
  readonly accessToken: string;
  readonly refreshToken: string;
}

export async function exchangeCode(
  config: WorkosConfig,
  code: string,
  fetcher: typeof fetch = fetch,
): Promise<WorkosAuthResult> {
  const res = await fetcher(new URL("/user_management/authenticate", config.baseUrl), {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      code,
      client_id: config.clientId,
      client_secret: config.apiKey,
    }),
  });
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !body || typeof body["user"] !== "object" || body["user"] === null) {
    throw new Error(`WorkOS code exchange failed (${res.status})`);
  }
  const u = body["user"] as Record<string, unknown>;
  return {
    user: {
      id: String(u["id"] ?? ""),
      email: String(u["email"] ?? ""),
      firstName: typeof u["first_name"] === "string" ? u["first_name"] : null,
      lastName: typeof u["last_name"] === "string" ? u["last_name"] : null,
    },
    organizationId: typeof body["organization_id"] === "string" ? body["organization_id"] : null,
    accessToken: String(body["access_token"] ?? ""),
    refreshToken: String(body["refresh_token"] ?? ""),
  };
}
