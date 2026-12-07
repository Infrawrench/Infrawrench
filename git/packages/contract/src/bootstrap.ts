/**
 * Starting a repository with an agent: what the new-repository page offers
 * (the licences and the places a project can be deployed to) and what the
 * chat it starts is told. Plain data, so the page, the worker's prompt and
 * the request's schema read one list.
 */

/** The licences a repository can be started with, by SPDX id (the worker's `templates.ts` holds the texts). */
export const REPOSITORY_LICENSES = [
  { id: "MIT", name: "MIT License" },
  { id: "ISC", name: "ISC License" },
  { id: "Apache-2.0", name: "Apache License 2.0" },
] as const;
export const REPOSITORY_LICENSE_IDS = ["MIT", "ISC", "Apache-2.0"] as const;
export type RepositoryLicenseId = (typeof REPOSITORY_LICENSE_IDS)[number];

export const DEPLOY_TARGET_IDS = [
  "cloudflare",
  "vercel",
  "netlify",
  "fly",
  "aws",
  "gcp",
  "azure",
  "railway",
  "render",
  "neon",
  "supabase",
  "planetscale",
] as const;
export type DeployTargetId = (typeof DEPLOY_TARGET_IDS)[number];

/** Somewhere a project can be deployed to, and what its CI usually needs to get there. */
export interface DeployTarget {
  readonly id: DeployTargetId;
  readonly name: string;
  /**
   * The CI secrets a deploy to it usually reads, by the names its own tools
   * look for. Names only: a value is the person's to set, never the chat's.
   */
  readonly secrets: ReadonlyArray<string>;
}

/** The targets the new-repository page offers, in the order it shows them. */
export const DEPLOY_TARGETS: ReadonlyArray<DeployTarget> = [
  {
    id: "cloudflare",
    name: "Cloudflare Workers and Pages",
    secrets: ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"],
  },
  { id: "vercel", name: "Vercel", secrets: ["VERCEL_TOKEN", "VERCEL_ORG_ID", "VERCEL_PROJECT_ID"] },
  { id: "netlify", name: "Netlify", secrets: ["NETLIFY_AUTH_TOKEN", "NETLIFY_SITE_ID"] },
  { id: "fly", name: "Fly.io", secrets: ["FLY_API_TOKEN"] },
  {
    id: "aws",
    name: "AWS",
    secrets: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_REGION"],
  },
  { id: "gcp", name: "Google Cloud", secrets: ["GOOGLE_CREDENTIALS", "GOOGLE_CLOUD_PROJECT"] },
  {
    id: "azure",
    name: "Azure",
    secrets: ["AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET", "AZURE_TENANT_ID", "AZURE_SUBSCRIPTION_ID"],
  },
  { id: "railway", name: "Railway", secrets: ["RAILWAY_TOKEN"] },
  { id: "render", name: "Render", secrets: ["RENDER_API_KEY", "RENDER_SERVICE_ID"] },
  { id: "neon", name: "Neon", secrets: ["NEON_API_KEY", "NEON_PROJECT_ID", "DATABASE_URL"] },
  {
    id: "supabase",
    name: "Supabase",
    secrets: ["SUPABASE_ACCESS_TOKEN", "SUPABASE_DB_PASSWORD", "SUPABASE_PROJECT_ID"],
  },
  {
    id: "planetscale",
    name: "PlanetScale",
    secrets: ["PLANETSCALE_SERVICE_TOKEN_ID", "PLANETSCALE_SERVICE_TOKEN"],
  },
];

/** The target with that id, or undefined for one this list does not have. */
export const deployTarget = (id: string): DeployTarget | undefined =>
  DEPLOY_TARGETS.find((target) => target.id === id);

/** The most a description of what to build may be, in characters. */
export const BOOTSTRAP_BRIEF_MAX_CHARS = 8000;
export const BOOTSTRAP_STACK_MAX_CHARS = 200;
