/**
 * Hosting: the configuration half of the control plane. Reads and writes of
 * projects, services, environments, routes and variables, and `app.yml`,
 * converted to client-core's hosting model. Deploys, releases, databases,
 * domains, logs and usage are the engine's (`./engine`); the store calls it
 * where configuration meets the lifecycle (teardown, `markRouterDirty`,
 * database nodes from `app.yml`).
 *
 * Every refusal a caller can act on is a `HostingError` (`./errors`). Split by
 * object into `store-*.ts`; this module is what `@infrawrench/server-core/hosting/store`
 * exports.
 */
export * from "./store-shared.js";
export * from "./store-placements.js";
export * from "./store-projects.js";
export * from "./store-services.js";
export * from "./store-environments.js";
export * from "./store-routes.js";
export * from "./store-variables.js";
export * from "./store-releases.js";
export * from "./store-config.js";
