/**
 * Authentication service & middleware tags for `@infrawrench/waitbox-contract`.
 */
import { Context } from "effect";
import { HttpApi, type HttpApiGroup, HttpApiMiddleware } from "effect/http-api";
import { Forbidden, Unauthorized } from "./errors";

export interface WaitboxCallerValue {
  readonly userId: string | null;
  readonly orgId: string | null;
  readonly email: string | null;
  readonly via: "anonymous" | "session" | "api-key";
  readonly apiKeyId: string | null;
}

export class WaitboxCaller extends Context.Service<WaitboxCaller, WaitboxCallerValue>()(
  "infrawrench/waitbox/Caller",
) {}

export class WaitboxAuth extends HttpApiMiddleware.Service<
  WaitboxAuth,
  { provides: WaitboxCaller }
>()("infrawrench/waitbox/Authentication", { error: [Unauthorized, Forbidden] }) {}

export class WaitboxRequestErrors extends HttpApiMiddleware.Service<WaitboxRequestErrors>()(
  "infrawrench/waitbox/RequestErrors",
) {}

export const withWaitboxApiDefaults = <Id extends string, Groups extends HttpApiGroup.Constraint>(
  api: HttpApi.HttpApi<Id, Groups>,
) =>
  api
    .annotate(HttpApi.PayloadParseOptions, { errors: "all" })
    .annotate(HttpApi.QueryParseOptions, { errors: "all" })
    .middleware(WaitboxRequestErrors);
