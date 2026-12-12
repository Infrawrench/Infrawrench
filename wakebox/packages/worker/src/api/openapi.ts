/**
 * Lazy-loaded OpenAPI 3.1 document builder for the Wakebox Control Plane API.
 *
 * Served without hitting Postgres at `GET /v1/openapi.json` (and `/openapi.json`
 * on `api.wakebox.io`) so external SDK generators, Postman, and the `/docs`
 * reference UI always stay in sync with `@infrawrench/wakebox-contract`.
 */
import { OpenApi } from "effect/http-api";
import { WakeboxApi } from "@infrawrench/wakebox-contract";

let cachedSpecJson: string | undefined;

export function buildWakeboxOpenApiDocument(): Record<string, unknown> {
  const base = OpenApi.fromApi(WakeboxApi) as unknown as Record<string, unknown>;
  const existingComponents =
    base.components && typeof base.components === "object"
      ? (base.components as Record<string, unknown>)
      : {};
  const existingSecuritySchemes =
    existingComponents.securitySchemes && typeof existingComponents.securitySchemes === "object"
      ? (existingComponents.securitySchemes as Record<string, unknown>)
      : {};

  return {
    ...base,
    components: {
      ...existingComponents,
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "wbk_...",
          description:
            "Organization-scoped Wakebox API key (`Authorization: Bearer wbk_...`) or WorkOS session cookie.",
        },
        ...existingSecuritySchemes,
      },
    },
    security: [{ bearerAuth: [] }],
  };
}

export function getWakeboxOpenApiJson(): string {
  cachedSpecJson ??= JSON.stringify(buildWakeboxOpenApiDocument(), null, 2);
  return cachedSpecJson;
}

export function serveOpenApiResponse(request: Request): Response {
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "public, max-age=300",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, HEAD, OPTIONS",
    "access-control-allow-headers": "content-type, authorization",
  };

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers });
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...headers, allow: "GET, HEAD, OPTIONS" },
    });
  }

  const body = getWakeboxOpenApiJson();
  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }
  return new Response(body, { status: 200, headers });
}
