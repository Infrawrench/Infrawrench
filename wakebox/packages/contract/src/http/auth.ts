/**
 * Authentication service & middleware tags for `@infrawrench/wakebox-contract`.
 */
import { Context } from "effect";
import { HttpApi, type HttpApiGroup, HttpApiMiddleware } from "effect/http-api";
import { Forbidden, Unauthorized } from "./errors";

export interface WakeboxCallerValue {
  readonly userId: string | null;
  readonly orgId: string | null;
  readonly email: string | null;
  readonly via: "anonymous" | "session" | "api-key";
  readonly apiKeyId: string | null;
}

export class WakeboxCaller extends Context.Service<WakeboxCaller, WakeboxCallerValue>()(
  "infrawrench/wakebox/Caller",
) {}

export class WakeboxAuth extends HttpApiMiddleware.Service<
  WakeboxAuth,
  { provides: WakeboxCaller }
>()("infrawrench/wakebox/Authentication", { error: [Unauthorized, Forbidden] }) {}

export class WakeboxRequestErrors extends HttpApiMiddleware.Service<WakeboxRequestErrors>()(
  "infrawrench/wakebox/RequestErrors",
) {}

export const withWakeboxApiDefaults = <Id extends string, Groups extends HttpApiGroup.Constraint>(
  api: HttpApi.HttpApi<Id, Groups>,
) =>
  api
    .annotate(HttpApi.PayloadParseOptions, { errors: "all" })
    .annotate(HttpApi.QueryParseOptions, { errors: "all" })
    .middleware(WakeboxRequestErrors);
