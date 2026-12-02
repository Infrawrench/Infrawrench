import { createContext, useContext } from "react";
import type { HostingEnvironment, HostingPlanLimits } from "@infrawrench/client-core";
import type {
  HostingClient,
  HostingLocationCatalog,
  HostingPlacementOption,
  HostingProjectDetail,
} from "./client.js";

/** A resource the app can open in its own resource view. */
export interface HostingResourceRef {
  accountId: string;
  resourceId: string;
  pluginId: string;
  resourceTypeId: string;
}

/** What every part of an open project reads: the data and what the reader may do. */
export interface ProjectScope {
  client: HostingClient;
  projectId: string;
  detail: HostingProjectDetail;
  environment: HostingEnvironment | null;
  placements: HostingPlacementOption[] | null;
  catalog: HostingLocationCatalog | null;
  logos: Readonly<Record<string, string>>;
  limits: HostingPlanLimits | null;
  canWrite: boolean;
  canDeploy: boolean;
  /** Read the project again (after a change, without waiting for the live topic). */
  reload: () => Promise<void>;
  openUrl: (url: string) => void;
  /** Show a release's plan. */
  openPlan: (releaseId: string) => void;
  openResource?: ((ref: HostingResourceRef) => void) | undefined;
}

const ProjectScopeContext = createContext<ProjectScope | null>(null);

export const ProjectScopeProvider = ProjectScopeContext.Provider;

export function useProjectScope(): ProjectScope {
  const scope = useContext(ProjectScopeContext);
  if (!scope) throw new Error("useProjectScope outside a hosting project");
  return scope;
}
