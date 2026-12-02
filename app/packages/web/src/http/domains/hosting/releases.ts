/**
 * Hosting handlers for releases (deploy, apply, cancel, roll back, promote,
 * canary, revoke pins) and what an environment reports (logs, metrics, route
 * costs). The engine does the work; the store reads releases and checks the
 * ids are the caller's first.
 */
import { Effect } from "effect";
import {
  applyRelease,
  cancelRelease,
  promoteRelease,
  readHostingLogs,
  readHostingMetrics,
  readRouteCosts,
  requestDeploy,
  revokePins,
  rollbackToRelease,
  setCanary,
} from "@infrawrench/server-core/hosting/engine";
import { HostingError } from "@infrawrench/server-core/hosting/errors";
import {
  getHostingEnvironment,
  getHostingRelease,
  listHostingReleases,
  requireRelease,
} from "@infrawrench/server-core/hosting/store";
import {
  HostingEnvironmentWire,
  HostingLogPage,
  HostingMetrics,
  HostingReleaseList,
  HostingReleaseWire,
  HostingRouteCosts,
  type HostingCanaryRequest,
  type HostingDeployRequest,
} from "@infrawrench/api-contract";
import type { HostingRelease } from "@infrawrench/client-core";
import { OrgPrincipal } from "../../principal";
import { respond } from "../../response";
import {
  hostingActor,
  hostingAudit,
  hostingCall,
  limitedRefusals,
  readRefusals,
  writeRefusals,
} from "./shared";

interface ProjectParams {
  readonly projectId: string;
}
interface EnvParams extends ProjectParams {
  readonly environmentId: string;
}
interface ReleaseParams extends ProjectParams {
  readonly releaseId: string;
}

export const listReleases = ({
  params,
  query,
}: {
  params: EnvParams;
  query: { readonly limit?: number };
}) =>
  Effect.gen(function* () {
    const { organizationId } = yield* OrgPrincipal;
    const releases = yield* hostingCall(readRefusals, () =>
      listHostingReleases(organizationId, params.projectId, params.environmentId, query.limit),
    );
    return yield* respond(HostingReleaseList)({ releases });
  });

export const getRelease = ({ params }: { params: ReleaseParams }) =>
  Effect.gen(function* () {
    const { organizationId } = yield* OrgPrincipal;
    const release = yield* hostingCall(readRefusals, () =>
      getHostingRelease(organizationId, params.projectId, params.releaseId),
    );
    return yield* respond(HostingReleaseWire)(release);
  });

export const deploy = ({
  params,
  payload,
}: {
  params: EnvParams;
  payload: typeof HostingDeployRequest.Type;
}) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const release = yield* hostingCall(limitedRefusals, async () => {
      const environment = await getHostingEnvironment(
        actor.organizationId,
        params.projectId,
        params.environmentId,
      );
      return requestDeploy(actor, {
        projectId: params.projectId,
        environmentId: params.environmentId,
        trigger: "manual",
        commitSha: payload.commitSha ?? null,
        branch: environment.branch,
        planOnly: payload.planOnly === true,
        revokePins: payload.revokePins === true,
      });
    });
    yield* hostingAudit("hosting_release.deploy", "hosting_release", release.id, {
      projectId: params.projectId,
      environmentId: params.environmentId,
      number: release.number,
      commitSha: release.commitSha,
      planOnly: payload.planOnly === true,
      revokePins: payload.revokePins === true,
    });
    return yield* respond(HostingReleaseWire, { status: 201 })(release);
  });

/** A release-level action: check the release is the project's, call the engine, audit. */
const releaseAction =
  (
    action: "apply" | "cancel" | "rollback" | "promote",
    run: (
      actor: Effect.Success<typeof hostingActor>,
      projectId: string,
      releaseId: string,
    ) => Promise<HostingRelease>,
  ) =>
  ({ params }: { params: ReleaseParams }) =>
    Effect.gen(function* () {
      const actor = yield* hostingActor;
      const release = yield* hostingCall(writeRefusals, async () => {
        await requireRelease(actor.organizationId, params.projectId, params.releaseId);
        return run(actor, params.projectId, params.releaseId);
      });
      yield* hostingAudit(`hosting_release.${action}`, "hosting_release", release.id, {
        projectId: params.projectId,
        environmentId: release.environmentId,
        number: release.number,
        ...(release.id !== params.releaseId ? { fromReleaseId: params.releaseId } : {}),
      });
      return yield* respond(HostingReleaseWire)(release);
    });

export const applyReleaseHandler = releaseAction("apply", applyRelease);
export const cancelReleaseHandler = releaseAction("cancel", cancelRelease);
export const rollbackHandler = releaseAction("rollback", rollbackToRelease);
export const promoteHandler = releaseAction("promote", promoteRelease);

export const canary = ({
  params,
  payload,
}: {
  params: EnvParams;
  payload: typeof HostingCanaryRequest.Type;
}) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const environment = yield* hostingCall(writeRefusals, async () => {
      if (!Number.isInteger(payload.weight) || payload.weight < 0 || payload.weight > 100) {
        throw new HostingError("bad-request", "weight is a percentage from 0 to 100");
      }
      await getHostingEnvironment(actor.organizationId, params.projectId, params.environmentId);
      const release = await requireRelease(
        actor.organizationId,
        params.projectId,
        payload.releaseId,
      );
      if (release.environmentId !== params.environmentId) {
        throw new HostingError("bad-request", "That release is another environment's");
      }
      await setCanary(
        actor,
        params.projectId,
        params.environmentId,
        payload.releaseId,
        payload.weight,
      );
      return getHostingEnvironment(actor.organizationId, params.projectId, params.environmentId);
    });
    yield* hostingAudit("hosting_environment.canary", "hosting_environment", environment.id, {
      projectId: params.projectId,
      releaseId: payload.releaseId,
      weight: payload.weight,
    });
    return yield* respond(HostingEnvironmentWire)(environment);
  });

export const revokePinsHandler = ({ params }: { params: EnvParams }) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const environment = yield* hostingCall(writeRefusals, async () => {
      await getHostingEnvironment(actor.organizationId, params.projectId, params.environmentId);
      await revokePins(actor, params.projectId, params.environmentId);
      return getHostingEnvironment(actor.organizationId, params.projectId, params.environmentId);
    });
    yield* hostingAudit("hosting_environment.revoke_pins", "hosting_environment", environment.id, {
      projectId: params.projectId,
      name: environment.name,
    });
    return yield* respond(HostingEnvironmentWire)(environment);
  });

export const logs = ({
  params,
  query,
}: {
  params: EnvParams;
  query: {
    readonly after?: string;
    readonly serviceId?: string;
    readonly releaseId?: string;
    readonly source?: "request" | "app" | "build" | "deploy";
    readonly level?: "debug" | "info" | "warn" | "error";
    readonly q?: string;
    readonly limit?: number;
  };
}) =>
  Effect.gen(function* () {
    const { organizationId } = yield* OrgPrincipal;
    const page = yield* hostingCall(readRefusals, async () => {
      await getHostingEnvironment(organizationId, params.projectId, params.environmentId);
      return readHostingLogs(organizationId, params.projectId, params.environmentId, {
        ...query,
      });
    });
    return yield* respond(HostingLogPage)(page);
  });

export const metrics = ({
  params,
  query,
}: {
  params: EnvParams;
  query: { readonly window?: "1h" | "24h" | "7d" | "30d" };
}) =>
  Effect.gen(function* () {
    const { organizationId } = yield* OrgPrincipal;
    const result = yield* hostingCall(readRefusals, async () => {
      await getHostingEnvironment(organizationId, params.projectId, params.environmentId);
      return readHostingMetrics(
        organizationId,
        params.projectId,
        params.environmentId,
        query.window ?? "24h",
      );
    });
    return yield* respond(HostingMetrics)(result);
  });

export const routeCosts = ({ params }: { params: EnvParams }) =>
  Effect.gen(function* () {
    const { organizationId } = yield* OrgPrincipal;
    const result = yield* hostingCall(readRefusals, async () => {
      await getHostingEnvironment(organizationId, params.projectId, params.environmentId);
      return readRouteCosts(organizationId, params.projectId, params.environmentId);
    });
    return yield* respond(HostingRouteCosts)(result);
  });
