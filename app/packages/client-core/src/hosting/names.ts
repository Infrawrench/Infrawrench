/** Hosting names: slugs, hostnames, deterministic deploy and script names. */

const TODO = (): never => {
  throw new Error("hosting: not implemented yet");
};

/** `My Shop!` → `my-shop`. Lowercase letters, digits and single dashes, at most 40. */
export function hostingSlug(name: string): string {
  return TODO();
}

/** Null when valid, otherwise why not. */
export function validateHostingSlug(slug: string): string | null {
  return TODO();
}

/** Null when `[A-Z_][A-Z0-9_]*` and not reserved, otherwise why not. */
export function validateHostingVariableName(name: string): string | null {
  return TODO();
}

/**
 * The platform hostname of an environment: production is `<project>.<domain>`,
 * a preview `<project>-<branch slug>.<domain>`, each label at most 63
 * characters (shortened with a stable hash).
 */
export function hostingEnvironmentHostname(input: {
  projectSlug: string;
  environmentName: string;
  kind: "production" | "preview";
  appDomain: string;
}): string {
  return TODO();
}

/** The user Worker script for one service in one release: unique, at most 63 characters. */
export function hostingWorkerScriptName(input: {
  projectSlug: string;
  releaseId: string;
  serviceName: string;
}): string {
  return TODO();
}

/**
 * The deterministic name a deploy target deploys a service under, stable
 * across releases: `iw-<project>-<env>-<service>`, shortened with a stable
 * hash to `maxLength` (default 64).
 */
export function hostingDeployName(input: {
  projectSlug: string;
  environmentName: string;
  serviceName: string;
  maxLength?: number;
}): string {
  return TODO();
}
