/**
 * Hosting: `/api/org/:orgId/hosting`, the handlers. Configuration rows are
 * the store's (`server-core/src/hosting/store`); deploys, releases, databases,
 * domains, logs, metrics and usage are the engine's (`.../hosting/engine`).
 * Every call runs as promise code inside the request's scopes (`legacy`), and
 * a `HostingError` is answered as its status (`./shared`).
 *
 * The bodies live in three modules by topic (`./projects`, `./resources`,
 * `./releases`); this file is the one chain `HttpApiBuilder.group` wants.
 *
 * Routes that reach plugins or the provider APIs (placements, database
 * options and nodes, routes, domains, deploys) run on Node
 * (`edge/gateway-routes.ts`); the rest are Postgres and run on the edge.
 *
 * The ingest callback from our router and VM fleet is its own domain
 * (`./ingest.ts`, imported by `domains.ts` on its own line so the edge loads
 * it alone): no org, a bearer of its own.
 */
import { HttpApiBuilder } from "effect/http-api";
import { HOSTING_AREAS, HOSTING_JURISDICTIONS, HOSTING_METROS } from "@infrawrench/client-core";
import { HostingApi, HostingLocations } from "@infrawrench/api-contract";
import { makeDomain } from "../../domain";
import { respond } from "../../response";
import * as projects from "./projects";
import * as releases from "./releases";
import * as resources from "./resources";

const locations = () =>
  respond(HostingLocations)({
    metros: [...HOSTING_METROS],
    areas: [...HOSTING_AREAS],
    jurisdictions: [...HOSTING_JURISDICTIONS],
  });

const HostingHandlers = HttpApiBuilder.group(HostingApi, "hosting", (h) =>
  h
    .handle("locations", locations)
    .handle("placements", resources.placements)
    .handle("usage", resources.usage)
    .handle("listProjects", () => projects.listProjects)
    .handle("createProject", projects.createProject)
    .handle("getProject", projects.getProject)
    .handle("updateProject", projects.updateProject)
    .handle("deleteProject", projects.deleteProject)
    .handle("exportConfig", projects.exportConfig)
    .handle("applyConfig", projects.applyConfig)
    .handle("createService", projects.createService)
    .handle("updateService", projects.updateService)
    .handle("deleteService", projects.deleteService)
    .handle("createEnvironment", projects.createEnvironment)
    .handle("updateEnvironment", projects.updateEnvironment)
    .handle("deleteEnvironment", projects.deleteEnvironment)
    .handle("resolveLocation", resources.resolveLocation)
    .handle("replaceRoutes", projects.replaceRoutes)
    .handle("upsertVariable", projects.upsertVariable)
    .handle("deleteVariable", projects.deleteVariable)
    .handle("databaseOptions", resources.databaseOptions)
    .handle("createDatabase", resources.createDatabase)
    .handle("updateDatabase", resources.updateDatabase)
    .handle("deleteDatabase", resources.deleteDatabase)
    .handle("moveDatabase", resources.moveDatabase)
    .handle("addDomain", resources.addDomain)
    .handle("verifyDomain", resources.verifyDomain)
    .handle("removeDomain", resources.removeDomain)
    .handle("listReleases", releases.listReleases)
    .handle("deploy", releases.deploy)
    .handle("getRelease", releases.getRelease)
    .handle("applyRelease", releases.applyReleaseHandler)
    .handle("cancelRelease", releases.cancelReleaseHandler)
    .handle("rollback", releases.rollbackHandler)
    .handle("promote", releases.promoteHandler)
    .handle("canary", releases.canary)
    .handle("revokePins", releases.revokePinsHandler)
    .handle("logs", releases.logs)
    .handle("metrics", releases.metrics)
    .handle("routeCosts", releases.routeCosts),
);

export const hostingDomain = makeDomain("hosting", HostingApi, HostingHandlers);
