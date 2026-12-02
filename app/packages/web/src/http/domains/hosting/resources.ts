/**
 * Hosting handlers that reach the engine for placements, locations,
 * databases, domains and usage. Each checks the project (and environment or
 * node) is the caller's through the store first, so a foreign id is a 404
 * before the engine is asked anything.
 */
import { Effect } from "effect";
import {
  addCustomDomain,
  createDatabaseNode,
  deleteDatabaseNode,
  listDatabaseOptions,
  listPlacementOptions,
  markRouterDirty,
  moveDatabaseNode,
  readHostingUsage,
  removeCustomDomain,
  resolveEnvironmentLocation,
  verifyCustomDomain,
} from "@infrawrench/server-core/hosting/engine";
import {
  getHostingEnvironment,
  requireDatabase,
  requireProject,
  updateHostingDatabase,
} from "@infrawrench/server-core/hosting/store";
import {
  HostingDatabaseOptions,
  HostingDatabaseWire,
  HostingDomainWire,
  HostingLocationResolutionWire,
  HostingPlacementOptions,
  HostingUsage,
  type HostingDatabaseCreate,
  type HostingDatabaseMove,
  type HostingDatabaseUpdate,
  type HostingDomainCreate,
  type HostingResolveLocation,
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
interface EnvParams extends ProjectParams {
  readonly environmentId: string;
}
interface DomainParams extends EnvParams {
  readonly domainId: string;
}
interface DatabaseParams extends ProjectParams {
  readonly databaseId: string;
}

export const placements = ({ query }: { query: { readonly location?: string } }) =>
  Effect.gen(function* () {
    const { organizationId } = yield* OrgPrincipal;
    const options = yield* hostingCall(noRefusals, () =>
      listPlacementOptions(organizationId, query.location ?? null),
    );
    return yield* respond(HostingPlacementOptions)({ placements: options });
  });

export const usage = ({ query }: { query: { readonly month?: string } }) =>
  Effect.gen(function* () {
    const { organizationId } = yield* OrgPrincipal;
    const result = yield* hostingCall(noRefusals, () =>
      readHostingUsage(organizationId, query.month ?? null),
    );
    return yield* respond(HostingUsage)(result);
  });

export const resolveLocation = ({
  params,
  payload,
}: {
  params: EnvParams;
  payload: typeof HostingResolveLocation.Type;
}) =>
  Effect.gen(function* () {
    const { organizationId } = yield* OrgPrincipal;
    const resolution = yield* hostingCall(writeRefusals, async () => {
      await getHostingEnvironment(organizationId, params.projectId, params.environmentId);
      return resolveEnvironmentLocation(
        organizationId,
        params.projectId,
        params.environmentId,
        payload.location,
      );
    });
    return yield* respond(HostingLocationResolutionWire)(resolution);
  });

export const databaseOptions = ({ params }: { params: ProjectParams }) =>
  Effect.gen(function* () {
    const { organizationId } = yield* OrgPrincipal;
    const options = yield* hostingCall(readRefusals, async () => {
      await requireProject(organizationId, params.projectId);
      return listDatabaseOptions(organizationId, params.projectId);
    });
    return yield* respond(HostingDatabaseOptions)({ options });
  });

export const createDatabase = ({
  params,
  payload,
}: {
  params: ProjectParams;
  payload: typeof HostingDatabaseCreate.Type;
}) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const database = yield* hostingCall(limitedRefusals, async () => {
      await requireProject(actor.organizationId, params.projectId);
      return createDatabaseNode(actor, params.projectId, payload);
    });
    // The create form's values can hold anything the plugin asks for, so
    // they stay out of the audit log; the node's identity is enough.
    yield* hostingAudit("hosting_database.create", "hosting_database", database.id, {
      projectId: params.projectId,
      name: database.name,
      kind: database.kind,
      source: database.source,
      pluginId: database.pluginId,
      accountId: database.accountId,
    });
    return yield* respond(HostingDatabaseWire, { status: 201 })(database);
  });

export const updateDatabase = ({
  params,
  payload,
}: {
  params: DatabaseParams;
  payload: typeof HostingDatabaseUpdate.Type;
}) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const database = yield* hostingCall(writeRefusals, () =>
      updateHostingDatabase(actor, params.projectId, params.databaseId, payload),
    );
    yield* hostingAudit("hosting_database.update", "hosting_database", database.id, {
      projectId: params.projectId,
      name: database.name,
      ...payload,
    });
    return yield* respond(HostingDatabaseWire)(database);
  });

export const deleteDatabase = ({ params }: { params: DatabaseParams }) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const database = yield* hostingCall(writeRefusals, async () => {
      const node = await requireDatabase(actor.organizationId, params.projectId, params.databaseId);
      await deleteDatabaseNode(actor, params.projectId, params.databaseId);
      return node;
    });
    yield* hostingAudit("hosting_database.delete", "hosting_database", database.id, {
      projectId: params.projectId,
      name: database.name,
      source: database.source,
    });
  });

export const moveDatabase = ({
  params,
  payload,
}: {
  params: DatabaseParams;
  payload: typeof HostingDatabaseMove.Type;
}) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const database = yield* hostingCall(writeRefusals, async () => {
      await requireDatabase(actor.organizationId, params.projectId, params.databaseId);
      return moveDatabaseNode(actor, params.projectId, params.databaseId, payload.accountId);
    });
    yield* hostingAudit("hosting_database.move", "hosting_database", database.id, {
      projectId: params.projectId,
      name: database.name,
      accountId: payload.accountId,
    });
    return yield* respond(HostingDatabaseWire)(database);
  });

export const addDomain = ({
  params,
  payload,
}: {
  params: EnvParams;
  payload: typeof HostingDomainCreate.Type;
}) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const domain = yield* hostingCall(limitedRefusals, async () => {
      await getHostingEnvironment(actor.organizationId, params.projectId, params.environmentId);
      return addCustomDomain(actor, params.projectId, params.environmentId, payload.hostname);
    });
    yield* hostingAudit("hosting_domain.add", "hosting_domain", domain.id, {
      projectId: params.projectId,
      environmentId: params.environmentId,
      hostname: domain.hostname,
    });
    return yield* respond(HostingDomainWire, { status: 201 })(domain);
  });

export const verifyDomain = ({ params }: { params: DomainParams }) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    const domain = yield* hostingCall(writeRefusals, async () => {
      await getHostingEnvironment(actor.organizationId, params.projectId, params.environmentId);
      const verified = await verifyCustomDomain(
        actor,
        params.projectId,
        params.environmentId,
        params.domainId,
      );
      // An active hostname serves at once: the router learns of it now, not
      // at the next deploy.
      if (verified.status === "active") await markRouterDirty(params.environmentId);
      return verified;
    });
    yield* hostingAudit("hosting_domain.verify", "hosting_domain", domain.id, {
      projectId: params.projectId,
      hostname: domain.hostname,
      status: domain.status,
    });
    return yield* respond(HostingDomainWire)(domain);
  });

export const removeDomain = ({ params }: { params: DomainParams }) =>
  Effect.gen(function* () {
    const actor = yield* hostingActor;
    yield* hostingCall(writeRefusals, async () => {
      await getHostingEnvironment(actor.organizationId, params.projectId, params.environmentId);
      await removeCustomDomain(actor, params.projectId, params.environmentId, params.domainId);
      await markRouterDirty(params.environmentId);
    });
    yield* hostingAudit("hosting_domain.remove", "hosting_domain", params.domainId, {
      projectId: params.projectId,
      environmentId: params.environmentId,
    });
  });
