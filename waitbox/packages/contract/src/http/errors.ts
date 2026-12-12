/**
 * Waitbox HTTP API error responses. One `Schema.Error` class per HTTP status,
 * matching the monorepo wire shape (`{ error, code? }`).
 */
import { Schema } from "effect";

const fields = {
  error: Schema.String.annotate({ description: "Human-readable error message" }),
  code: Schema.optionalKey(
    Schema.String.annotate({
      description: "Machine-readable reason code for programmatic handling.",
    }),
  ),
} as const;

const errorAnnotations = (status: number) =>
  ({ httpApiStatus: status, identifier: "Error" }) as const;

export class BadRequest extends Schema.Error<BadRequest>("infrawrench/waitbox/BadRequest")(
  fields,
  errorAnnotations(400),
) {}

export class Unauthorized extends Schema.Error<Unauthorized>("infrawrench/waitbox/Unauthorized")(
  fields,
  errorAnnotations(401),
) {}

export class PaymentRequired extends Schema.Error<PaymentRequired>(
  "infrawrench/waitbox/PaymentRequired",
)(fields, errorAnnotations(402)) {}

export class Forbidden extends Schema.Error<Forbidden>("infrawrench/waitbox/Forbidden")(
  fields,
  errorAnnotations(403),
) {}

export class NotFound extends Schema.Error<NotFound>("infrawrench/waitbox/NotFound")(
  fields,
  errorAnnotations(404),
) {}

export class Conflict extends Schema.Error<Conflict>("infrawrench/waitbox/Conflict")(
  fields,
  errorAnnotations(409),
) {}

export class UnprocessableEntity extends Schema.Error<UnprocessableEntity>(
  "infrawrench/waitbox/UnprocessableEntity",
)(fields, errorAnnotations(422)) {}

export class TooManyRequests extends Schema.Error<TooManyRequests>(
  "infrawrench/waitbox/TooManyRequests",
)(fields, errorAnnotations(429)) {}

export class InternalServerError extends Schema.Error<InternalServerError>(
  "infrawrench/waitbox/InternalServerError",
)(fields, errorAnnotations(500)) {}

export class ServiceUnavailable extends Schema.Error<ServiceUnavailable>(
  "infrawrench/waitbox/ServiceUnavailable",
)(fields, errorAnnotations(503)) {}

export const WAITBOX_ERROR_CODES = [
  "sign_in_required",
  "invalid_api_key",
  "org_required",
  "plan_required",
  "agent_not_found",
  "agent_paused_budget",
  "budget_exceeded",
  "loop_breaker_tripped",
  "model_unsupported",
  "provider_key_missing",
  "schedule_locked",
  "schedule_limit_exceeded",
  "schedule_interval_too_short",
  "memory_locked",
  "memory_read_only",
  "memory_limit_exceeded",
  "secret_not_found",
  "ssrf_blocked",
  "git_read_only",
  "git_ref_forbidden",
  "connect_session_expired",
  "stripe_not_configured",
  "stripe_verification_failed",
  "runner_offline",
  "checkpoint_not_found",
  "conflict",
] as const;

export type WaitboxErrorCode = (typeof WAITBOX_ERROR_CODES)[number];

export const badRequest = (error: string, code?: WaitboxErrorCode) =>
  new BadRequest(code === undefined ? { error } : { error, code });
export const unauthorized = (error = "Authentication required", code?: WaitboxErrorCode) =>
  new Unauthorized(code === undefined ? { error, code: "sign_in_required" } : { error, code });
export const paymentRequired = (error: string, code: WaitboxErrorCode = "budget_exceeded") =>
  new PaymentRequired({ error, code });
export const forbidden = (error = "Forbidden", code?: WaitboxErrorCode) =>
  new Forbidden(code === undefined ? { error } : { error, code });
export const notFound = (error = "Not found", code?: WaitboxErrorCode) =>
  new NotFound(code === undefined ? { error } : { error, code });
export const conflict = (error: string, code?: WaitboxErrorCode) =>
  new Conflict(code === undefined ? { error } : { error, code });
export const unprocessable = (error: string, code?: WaitboxErrorCode) =>
  new UnprocessableEntity(code === undefined ? { error } : { error, code });
export const tooManyRequests = (error: string, code?: WaitboxErrorCode) =>
  new TooManyRequests(code === undefined ? { error } : { error, code });
export const serviceUnavailable = (error: string, code?: WaitboxErrorCode) =>
  new ServiceUnavailable(code === undefined ? { error } : { error, code });

export const StandardErrors = [
  BadRequest,
  Unauthorized,
  Forbidden,
  NotFound,
  Conflict,
  UnprocessableEntity,
  TooManyRequests,
  ServiceUnavailable,
] as const;
