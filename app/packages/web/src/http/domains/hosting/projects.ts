/**
 * Hosting handlers for configuration: projects, `app.yml`, services,
 * environments, routes and variables. Every one is a store call.
 */
import { Effect, Schema } from "effect";
import {
  applyHostingAppConfig,
  createHostingEnvironment,
  createHostingProject,
  createHostingService,
  deleteHostingEnvironment,
  deleteHostingProject,
  deleteHostingService,
  deleteHostingVariable,
  exportHostingAppConfig,
  getHostingProjectDetail,
  listHostingProjects,
  replaceHostingRoutes,
  updateHostingEnvironment,
  updateHostingProject,
  updateHostingService,
  upsertHostingVariable,
} from "@infrawrench/server-core/hosting/store";
import {
  HostingAppConfigDocument,
  HostingConfigApplyResult,
  HostingEnvironmentWire,
  HostingProjectDetail,
  HostingProjectList,
  HostingProjectWire,
  HostingRouteWire,
  HostingServiceWire,
  HostingVariableWire,
  type HostingConfigApply,
  type HostingEnvironmentCreate,
  type HostingEnvironmentUpdate,
  type HostingProjectCreate,
  type HostingProjectUpdate,
  type HostingRoutesReplace,
  type HostingServiceInput,
  type HostingVariableUpsert,
} from "@infrawrench/api-contract";
import { OrgPrincipal } from "../../principal";
import { respond } from "../../response";
import {
  hostingActor,
  hostingAudit,
  hostingCall,
  limitedRefusals,
  noRefusals,
  readRefusals,
  writeRefusals,
} from "./shared";

interface ProjectParams {
  readonly projectId: string;
}
interface ServiceParams extends ProjectParams {
  readonly serviceId: string;
}
interface EnvParams extends ProjectParams {
  readonly environmentId: string;
}
interface VariableParams extends ProjectParams {
  readonly variableId: string;
}

const RoutesAnswer = Schema.Struct({ routes: Schema.Array(HostingRouteWire) });

export const listProjects = Effect.gen(function* () {
  const { organizationId } = yield* OrgPrincipal;
  const projects = yield* hostingCall(noRefusals, () => listHostingProjects(organizationId));
  return yield* respond(HostingProjectList)({ projects });
});

export const createProject = ({ payload }: { payload: typeof HostingProjectCreate.Type }) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const detail = yield* hostingCall(limitedRefusals, () => createHostingProject(actor, payload));
    yield* hostingAudit("hosting_project.create", "hosting_project", detail.project.id, {
      name: detail.project.name,
      slug: detail.project.slug,
      repository: detail.project.repository,
    });
    return yield* respond(HostingProjectDetail, { status: 201 })(detail);
  });

export const getProject = ({ params }: { params: ProjectParams }) =>
  Effect.gen(function* () {
    const { organizationId } = yield* OrgPrincipal;
    const detail = yield* hostingCall(readRefusals, () =>
      getHostingProjectDetail(organizationId, params.projectId),
    );
    return yield* respond(HostingProjectDetail)(detail);
  });

export const updateProject = ({
  params,
  payload,
}: {
  params: ProjectParams;
  payload: typeof HostingProjectUpdate.Type;
}) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const project = yield* hostingCall(writeRefusals, () =>
      updateHostingProject(actor, params.projectId, payload),
    );
    // Moving a node on the canvas is not worth an audit line; anything else is.
    const changed = Object.keys(payload).filter((k) => k !== "canvas");
    if (changed.length > 0) {
      yield* hostingAudit("hosting_project.update", "hosting_project", project.id, {
        name: project.name,
        changed,
        ...(payload.repository !== undefined ? { repository: project.repository } : {}),
        ...(payload.productionBranch !== undefined
          ? { productionBranch: project.productionBranch }
          : {}),
      });
    }
    return yield* respond(HostingProjectWire)(project);
  });

export const deleteProject = ({ params }: { params: ProjectParams }) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    yield* hostingCall(writeRefusals, () => deleteHostingProject(actor, params.projectId));
    yield* hostingAudit("hosting_project.delete", "hosting_project", params.projectId);
  });

export const exportConfig = ({ params }: { params: ProjectParams }) =>
  Effect.gen(function* () {
    const { organizationId } = yield* OrgPrincipal;
    const yaml = yield* hostingCall(readRefusals, () =>
      exportHostingAppConfig(organizationId, params.projectId),
    );
    return yield* respond(HostingAppConfigDocument)({ yaml });
  });

export const applyConfig = ({
  params,
  payload,
}: {
  params: ProjectParams;
  payload: typeof HostingConfigApply.Type;
}) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const result = yield* hostingCall(writeRefusals, () =>
      applyHostingAppConfig(actor, params.projectId, payload.yaml, payload.dryRun === true),
    );
    if (result.applied) {
      yield* hostingAudit("hosting_project.apply_config", "hosting_project", params.projectId, {
        summary: result.summary,
      });
    }
    return yield* respond(HostingConfigApplyResult)(result);
  });

export const createService = ({
  params,
  payload,
}: {
  params: ProjectParams;
  payload: typeof HostingServiceInput.Type;
}) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const service = yield* hostingCall(limitedRefusals, () =>
      createHostingService(actor, params.projectId, payload),
    );
    yield* hostingAudit("hosting_service.create", "hosting_service", service.id, {
      projectId: params.projectId,
      name: service.name,
      shape: service.shape,
      placement: service.placement,
    });
    return yield* respond(HostingServiceWire, { status: 201 })(service);
  });

export const updateService = ({
  params,
  payload,
}: {
  params: ServiceParams;
  payload: typeof HostingServiceInput.Type;
}) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const service = yield* hostingCall(limitedRefusals, () =>
      updateHostingService(actor, params.projectId, params.serviceId, payload),
    );
    yield* hostingAudit("hosting_service.update", "hosting_service", service.id, {
      projectId: params.projectId,
      name: service.name,
      changed: Object.keys(payload),
    });
    return yield* respond(HostingServiceWire)(service);
  });

export const deleteService = ({ params }: { params: ServiceParams }) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const service = yield* hostingCall(writeRefusals, () =>
      deleteHostingService(actor, params.projectId, params.serviceId),
    );
    yield* hostingAudit("hosting_service.delete", "hosting_service", service.id, {
      projectId: params.projectId,
      name: service.name,
    });
  });

export const createEnvironment = ({
  params,
  payload,
}: {
  params: ProjectParams;
  payload: typeof HostingEnvironmentCreate.Type;
}) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const environment = yield* hostingCall(limitedRefusals, () =>
      createHostingEnvironment(actor, params.projectId, payload),
    );
    yield* hostingAudit("hosting_environment.create", "hosting_environment", environment.id, {
      projectId: params.projectId,
      name: environment.name,
      branch: environment.branch,
    });
    return yield* respond(HostingEnvironmentWire, { status: 201 })(environment);
  });

export const updateEnvironment = ({
  params,
  payload,
}: {
  params: EnvParams;
  payload: typeof HostingEnvironmentUpdate.Type;
}) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const environment = yield* hostingCall(writeRefusals, () =>
      updateHostingEnvironment(actor, params.projectId, params.environmentId, payload),
    );
    yield* hostingAudit("hosting_environment.update", "hosting_environment", environment.id, {
      projectId: params.projectId,
      name: environment.name,
      ...payload,
    });
    return yield* respond(HostingEnvironmentWire)(environment);
  });

export const deleteEnvironment = ({ params }: { params: EnvParams }) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const environment = yield* hostingCall(writeRefusals, () =>
      deleteHostingEnvironment(actor, params.projectId, params.environmentId),
    );
    yield* hostingAudit("hosting_environment.delete", "hosting_environment", environment.id, {
      projectId: params.projectId,
      name: environment.name,
    });
  });

export const replaceRoutes = ({
  params,
  payload,
}: {
  params: EnvParams;
  payload: typeof HostingRoutesReplace.Type;
}) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const routes = yield* hostingCall(writeRefusals, () =>
      replaceHostingRoutes(actor, params.projectId, params.environmentId, payload.routes),
    );
    yield* hostingAudit("hosting_routes.replace", "hosting_routes", params.environmentId, {
      projectId: params.projectId,
      routes: routes.length,
    });
    return yield* respond(RoutesAnswer)({ routes });
  });

export const upsertVariable = ({
  params,
  payload,
}: {
  params: ProjectParams;
  payload: typeof HostingVariableUpsert.Type;
}) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const variable = yield* hostingCall(writeRefusals, () =>
      upsertHostingVariable(actor, params.projectId, payload),
    );
    // The name, scope and kind; never the value, which may be a secret.
    yield* hostingAudit("hosting_variable.set", "hosting_variable", variable.id, {
      projectId: params.projectId,
      name: variable.name,
      kind: variable.value.kind,
      environmentId: variable.environmentId,
      serviceId: variable.serviceId,
    });
    return yield* respond(HostingVariableWire)(variable);
  });

export const deleteVariable = ({ params }: { params: VariableParams }) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const variable = yield* hostingCall(writeRefusals, () =>
      deleteHostingVariable(actor, params.projectId, params.variableId),
    );
    yield* hostingAudit("hosting_variable.delete", "hosting_variable", variable.id, {
      projectId: params.projectId,
      name: variable.name,
    });
  });
