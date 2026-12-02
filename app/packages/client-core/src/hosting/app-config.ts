/** `.infrawrench/app.yml`: parse, validate and serialise. */
import type {
  HostingAppConfig,
  HostingConfigProblem,
  HostingDatabase,
  HostingEnvironment,
  HostingProject,
  HostingRoute,
  HostingService,
} from "./types";

const TODO = (): never => {
  throw new Error("hosting: not implemented yet");
};

/** The path the forge and the CLI read it from. */
export const HOSTING_APP_CONFIG_PATH = ".infrawrench/app.yml";

/** Never throws: a broken document is `config: null` with its problems. */
export function parseHostingAppConfig(yaml: string): {
  config: HostingAppConfig | null;
  problems: HostingConfigProblem[];
} {
  return TODO();
}

export function serializeHostingAppConfig(config: HostingAppConfig): string {
  return TODO();
}

/** A project as it stands, as an app.yml (for export and for "edit as code"). */
export function hostingAppConfigFromProject(input: {
  project: HostingProject;
  services: readonly HostingService[];
  environment: HostingEnvironment;
  routes: readonly HostingRoute[];
  databases: readonly HostingDatabase[];
  /** Account id to the name a route's `on:` uses. */
  accountNames: Readonly<Record<string, string>>;
}): HostingAppConfig {
  return TODO();
}
