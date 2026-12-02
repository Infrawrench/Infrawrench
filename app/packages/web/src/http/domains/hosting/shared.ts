/**
 * What the hosting handlers share: the actor every store and engine call
 * takes, `HostingError` answered as its status, and the audit line.
 */
import { Effect } from "effect";
import { HostingError } from "@infrawrench/server-core/hosting/errors";
import type { HostingActor } from "@infrawrench/server-core/hosting/engine";
import { Forbidden } from "@infrawrench/api-contract";
import { logAudit } from "../../../services/audit";
import { fireAndForget } from "../../legacy";
import { OrgPrincipal } from "../../principal";
import {
  inputRefusals,
  refuse,
  refusalCall,
  type ReadRefusal,
  type Refusals,
} from "../../refusals";

const STATUS: Record<HostingError["kind"], number> = {
  "bad-request": 400,
  forbidden: 403,
  "not-found": 404,
  conflict: 409,
};

/** A `HostingError` as its status and sentence; anything else stays a defect (the 500). */
const readHostingRefusal: ReadRefusal = (error) =>
  error instanceof HostingError
    ? { status: STATUS[error.kind], message: error.message }
    : undefined;

/** The refusals of an endpoint that declares 400, 404 and 409. */
export const writeRefusals = inputRefusals;
/** ... and 403 (a plan limit). */
export const limitedRefusals = {
  ...inputRefusals,
  403: (error: string) => new Forbidden({ error }),
} as const;
/** An endpoint that declares no refusal (an org-wide read). */
export const noRefusals: Refusals<never> = {};
/** A read that declares 404 only. */
export const readRefusals = { 404: refuse[404] } as const;

/**
 * Call the store or the engine. A refusal whose status the endpoint declares
 * (`refusals`) is its typed error, an undeclared one is still sent with its
 * status, and anything else is a 500 with a correlation id.
 */
export const hostingCall = <A, E>(refusals: Refusals<E>, fn: () => PromiseLike<A>) =>
  refusalCall(readHostingRefusal, refusals, fn);

/** Who is acting: the organization, the person (or the key's owner), a name for releases. */
export const hostingActor = Effect.gen(function* () {
  const { organizationId, session, apiKey } = yield* OrgPrincipal;
  const actor: HostingActor = {
    organizationId,
    userId: session.userId,
    displayName: apiKey ? `${session.email} (API key)` : session.email,
  };
  return actor;
});

/**
 * Audit one write. Never a variable's value: secrets are write-only, and the
 * audit log is readable by every admin.
 */
export const hostingAudit = Effect.fn("hosting.audit")(function* (
  action: string,
  entityType:
    | "hosting_project"
    | "hosting_service"
    | "hosting_environment"
    | "hosting_routes"
    | "hosting_variable"
    | "hosting_database"
    | "hosting_domain"
    | "hosting_release",
  entityId: string,
  metadata: Record<string, unknown> = {},
) {
  const { organizationId, session } = yield* OrgPrincipal;
  yield* fireAndForget(() =>
    logAudit({ organizationId, userId: session.userId, action, entityType, entityId, metadata }),
  );
});
