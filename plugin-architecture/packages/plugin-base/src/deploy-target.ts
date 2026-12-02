import type { RegionOption } from "./create.js";
/**
 * Deploy targets: a plugin can run a hosted service in the connected account
 * (`manifest.deployTarget`), on the pattern of `ciExecutor`.
 *
 * The host owns everything about the service: which project, which release,
 * the route table, variables, the router. The plugin only puts one build's
 * artifact into the provider as a new version beside the old ones, promotes,
 * keeps and prunes versions, tells the router how to reach a version, tears
 * everything down, and lists what it tagged so the host can reap what no
 * release owns.
 *
 * Nothing in the host knows a provider: the targets, their limits, regions,
 * permissions and how the router reaches them all come from the plugin.
 */

/** What a build produced, as `@infrawrench/client-core`'s hosting model names it. */
export type DeployArtifactKind = "worker-bundle" | "static-assets" | "container-image" | "zip";

/** What one target can and cannot carry; the route table is checked against it before anything deploys. */
export interface DeployTargetLimits {
  websockets: boolean;
  /** Responses can stream (server-sent events, chunked bodies). */
  streaming: boolean;
  /** Null: no limit worth stating. */
  maxRequestBodyBytes: number | null;
  /** The longest a request may run, in seconds. Null: no limit worth stating. */
  maxDurationSeconds: number | null;
}

/** One kind of compute a plugin can deploy a hosted service to. */
export interface DeployTargetKindDeclaration {
  /** Stable id, unique in the plugin, e.g. `lambda`. */
  id: string;
  /** The provider's name for it, e.g. "AWS Lambda". */
  label: string;
  /** Which build outputs it accepts. */
  accepts: readonly DeployArtifactKind[];
  limits: DeployTargetLimits;
  /**
   * How the router reaches a version: `http` (an HTTPS origin), or an invoke
   * protocol the router implements (`aws-lambda`, `bearer-http`). See
   * {@link DeployInvokeDetails}.
   */
  invoke: "http" | "aws-lambda" | "bearer-http";
  /** Roughly how long a deploy takes, for the plan. */
  typicalDeploySeconds?: number;
  /** Sizes offered in the service's settings, smallest first. Free text is not allowed. */
  memoryOptionsMb?: readonly number[];
  /**
   * Where it runs, each with its `place`, so a hosting location resolves to
   * the nearest one (`DeploySpec.region` is the chosen `id`). Leave it out for
   * a target that runs in one place the connection decides (a Kubernetes
   * cluster, a global network): such a target resolves to no region,
   * without a refusal, and gets an empty `DeploySpec.region`.
   */
  regions?: readonly RegionOption[];
}

/** `manifest.deployTarget`: the kinds of compute this plugin can host services on. */
export interface DeployTargetDeclaration {
  targets: readonly DeployTargetKindDeclaration[];
  /** Where the user grants what {@link DeployPreflightResult.missing} names. */
  helpLink?: { label: string; url: string };
}

/** Whether a connection can deploy to a target, checked without side effects. */
export interface DeployPreflightResult {
  ok: boolean;
  /** The provider's own permission strings the credential lacks. */
  missing: { permission: string; label: string }[];
  /** Anything else that stops it, in a sentence the user can act on. */
  problems: string[];
  /**
   * The regions this account can deploy to (enabled opt-in regions, an
   * organization policy). Empty when the provider has no such notion.
   */
  enabledRegions: string[];
}

/** One service's build, to put into the provider as a new version. */
export interface DeploySpec {
  target: string;
  region: string;
  /**
   * Deterministic and stable across deploys of the same service, so a
   * repeated deploy finds what an earlier one created: `iw-<project>-<env>-<service>`.
   * The plugin may shorten it to fit the provider, deterministically.
   */
  name: string;
  /** Unique per release, for the version's description or alias. */
  releaseId: string;
  artifact: {
    kind: DeployArtifactKind;
    /** A short-lived HTTPS URL the plugin downloads the artifact from. */
    url: string;
    sha256: string;
    sizeBytes: number;
  };
  /** The port an HTTP app listens on inside the artifact. */
  port: number | null;
  /** The command that starts the app, when the artifact does not say. */
  start: string | null;
  /** The health check path, answered 2xx before the version counts as ready. */
  healthCheckPath: string | null;
  memoryMb: number;
  /** The longest one request may run. */
  timeoutSeconds: number;
  /** Plain values and resolved secrets, delivered to the provider's own secret or env store. */
  env: Readonly<Record<string, string>>;
  /** Put on everything the plugin creates. Always includes {@link DEPLOY_TAG}. */
  tags: Readonly<Record<string, string>>;
}

/**
 * What a deploy made, as the host keeps it: opaque apart from `label`. The
 * plugin puts whatever it needs to find the version again in `id` and `data`.
 */
export interface DeployedVersion {
  /** The provider's id for the deployed thing (a function ARN, a service name). */
  id: string;
  /** The version within it (a Lambda version number, a revision name). */
  version: string;
  region: string;
  /** Shown on the release, e.g. `lambda iw-shop-main-web:14`. */
  label: string;
  data?: Readonly<Record<string, string>>;
}

/** How the router reaches one version. Nothing secret. */
export type DeployInvokeDetails =
  | { protocol: "http"; origin: string; hostHeader: string | null }
  | {
      protocol: "aws-lambda";
      /** The regional endpoint, e.g. `https://lambda.eu-west-2.amazonaws.com`. */
      endpoint: string;
      region: string;
      /** The function name or ARN. */
      resource: string;
      /** The published version the router passes as the qualifier. */
      qualifier: string;
    }
  | {
      /**
       * An HTTPS origin that wants a short-lived bearer token on every request
       * (Cloud Run without public access): the router sends
       * `${endpoint}${path}${search}` with the token from
       * {@link DeployBearerCredentials} in `tokenHeader`.
       */
      protocol: "bearer-http";
      /** An HTTPS origin, no path, e.g. `https://r-1a2b---web-abc123-nw.a.run.app`. */
      endpoint: string;
      /** Constant headers the router adds to every request. Nothing secret. */
      headers?: Readonly<Record<string, string>>;
      /**
       * The header the token goes in as `Bearer <token>`, lowercase;
       * `authorization` when absent. A provider that reads the token from a
       * header of its own (Cloud Run's `x-serverless-authorization`) leaves the
       * app's own `Authorization` header to the app.
       */
      tokenHeader?: string;
    };

/**
 * Short-lived credentials the router signs invocations with, from a role that
 * can invoke only what this connection deployed. Refreshed by the host before
 * `expiresAt`; nothing long-lived ever reaches the router. Keys to sign with
 * (`aws-lambda`), or a bearer token (`bearer-http`).
 */
export type DeployRouterCredentials = DeploySigningCredentials | DeployBearerCredentials;

/** Keys the router signs requests with (SigV4 for `aws-lambda`). */
export interface DeploySigningCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string | null;
  expiresAt: string;
  bearerToken?: never;
}

/**
 * A token the router sends as it is (`bearer-http`): an OpenID Connect ID
 * token for one service, say. It must stop working by `expiresAt`.
 */
export interface DeployBearerCredentials {
  bearerToken: string;
  expiresAt: string;
  accessKeyId?: never;
  secretAccessKey?: never;
  sessionToken?: never;
}

/** Something a plugin finds tagged for hosting, for the reaper. */
export interface DeployTaggedVersion {
  handle: DeployedVersion;
  tags: Readonly<Record<string, string>>;
  createdAt?: string;
}

/** The tag every hosted deploy carries. Its value is the organization id. */
export const DEPLOY_TAG = "infrawrench-hosting";
/** The project id, on everything a hosted deploy creates. */
export const DEPLOY_PROJECT_TAG = "infrawrench-hosting-project";
/** The environment id. */
export const DEPLOY_ENVIRONMENT_TAG = "infrawrench-hosting-environment";
/** The release id that created a version. */
export const DEPLOY_RELEASE_TAG = "infrawrench-hosting-release";
