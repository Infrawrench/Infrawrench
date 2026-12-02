/**
 * `.infrawrench/app.yml`: parsing it, writing it and building one from a
 * project (`./hosting/app-config`). A subpath of client-core
 * (`@infrawrench/client-core/hosting-app-config`) rather than the barrel, like
 * `tunnel-form` and `git-secret-files`, because it reads YAML: only the hosts
 * that read a commit's document (server-core's deploy engine) should load the
 * `yaml` parser, and Metro, which bundles everything behind the barrel, would
 * otherwise ship it in the mobile app.
 */
export * from "./hosting/app-config";
