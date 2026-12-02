/**
 * Hosting's deploy target in a connected AWS account: AWS Lambda
 * (`manifest.deployTarget`, plugin-base `deploy-target.ts`).
 *
 * Each hosted service is one function, named from the deterministic deploy
 * name, and each release is one published version of it whose description
 * carries the release id, so a repeated deploy finds what the first made. An
 * unmodified HTTP app runs through AWS's Lambda Web Adapter: a layer and an
 * exec wrapper for zip packages, an extra image layer for container images.
 * The router invokes a version by number with short-lived credentials from a
 * role that may only invoke hosted functions, narrowed further per call by a
 * session policy naming the one function.
 *
 * Everything AWS is reached through {@link AwsDeployCalls}, so tests run on a
 * fake with no network; `liveDeployCalls` binds it to a connection's keys.
 */
import { AWS_REGIONS } from "./constants.js";
import {
  DEPLOY_RELEASE_TAG,
  DEPLOY_TAG,
  bytesToBase64,
  type DeployInvokeDetails,
  type DeployPreflightResult,
  type DeployRouterCredentials,
  type DeploySpec,
  type DeployTaggedVersion,
  type DeployTargetDeclaration,
  type DeployedVersion,
} from "@infrawrench/plugin-base";

import type { AwsCredentials } from "./auth.js";
import { AwsRequestError, classifyAwsFailure, isRegionUnavailable } from "./aws-errors.js";
import { stsHost } from "./ci-credential.js";
import { ec2Call, jsonCall, queryPostCall } from "./client-transport.js";
import { appendZipFile, readZipEntries, readZipEntry, sha256Hex } from "./deploy-archive.js";
import { adapterLayer, pushImage, readOciLayout, withLayer } from "./deploy-image.js";
import { getCallerIdentity, simulateCallerActions } from "./preflight.js";
import { fetchSigned } from "./signed-request.js";
import { parseXml } from "./xml.js";

// ---------------------------------------------------------------------------
// The declaration
// ---------------------------------------------------------------------------

export const LAMBDA_TARGET = "lambda";

/** Lambda's memory sizes offered in a service's settings; 1769 MB is one full vCPU. */
const LAMBDA_MEMORY_OPTIONS_MB = [128, 256, 512, 1024, 1769, 2048, 3008, 4096, 6144, 8192, 10240];

/**
 * Limits from Lambda's quotas page
 * (https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html, read 2026-12-02):
 * a synchronous invocation carries at most 6 MB each way, and the router sends
 * the body inside that JSON event, base64 for binary bodies, so 4 MiB is what a
 * request body can be; a function runs at most 1,800 seconds. The router uses
 * the buffered Invoke API, so nothing streams, and Lambda has no WebSockets.
 */
export const AWS_DEPLOY_TARGET = {
  targets: [
    {
      id: LAMBDA_TARGET,
      label: "AWS Lambda",
      accepts: ["zip", "container-image"],
      invoke: "aws-lambda",
      limits: {
        websockets: false,
        streaming: false,
        maxRequestBodyBytes: 4 * 1024 * 1024,
        maxDurationSeconds: 1800,
      },
      typicalDeploySeconds: 60,
      memoryOptionsMb: LAMBDA_MEMORY_OPTIONS_MB,
      regions: AWS_REGIONS,
    },
  ],
  helpLink: {
    label: "Add these permissions to the IAM user",
    url: "https://console.aws.amazon.com/iam/home#/users",
  },
} as const satisfies DeployTargetDeclaration;

// ---------------------------------------------------------------------------
// What a deploy calls AWS through
// ---------------------------------------------------------------------------

export type LambdaMethod = "GET" | "POST" | "PUT" | "DELETE";

export interface AwsDeployCalls {
  /** The connection's home region: where STS is called. */
  homeRegion: string;
  /** Lambda's REST JSON API in `region`. An empty answer (204) is null. */
  lambda<T>(region: string, method: LambdaMethod, path: string, body?: object): Promise<T>;
  /** ECR's JSON 1.1 API in `region`. */
  ecr<T>(region: string, action: string, body: object): Promise<T>;
  /** IAM's Query API, parsed. */
  iam<T>(action: string, params?: Record<string, string>): Promise<T>;
  /** STS's Query API in the home region, parsed. */
  sts<T>(action: string, params: Record<string, string>): Promise<T>;
  /** EC2's Query API in `region`, parsed. */
  ec2<T>(region: string, action: string, params?: Record<string, string>): Promise<T>;
  /** Who the connection is. */
  identity(): Promise<{ arn: string; account: string }>;
  /** Whether the connection may call each action (IAM's simulator), or null without the simulator. */
  simulate(
    actions: readonly string[],
    resource?: (account: string) => string,
  ): Promise<Map<string, boolean> | null>;
  /** GET a URL that carries its own authority (the build artifact, a presigned layer). */
  download(url: string): Promise<Uint8Array>;
  /** Waits between polls; a test passes one that does not. */
  sleep?(ms: number): Promise<void>;
}

const lambdaHost = (region: string) =>
  `lambda.${region}.${region.startsWith("cn-") ? "amazonaws.com.cn" : "amazonaws.com"}`;

/** {@link AwsDeployCalls} bound to one connection's keys. */
export function liveDeployCalls(creds: AwsCredentials): AwsDeployCalls {
  const signedForm = async (host: string, service: string, region: string, form: string) => {
    const res = await fetchSigned({
      method: "POST",
      url: `https://${host}/`,
      headers: { Host: host, "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
      service,
      credentials: { ...creds, region },
    });
    return parseXml(await res.text());
  };
  return {
    homeRegion: creds.region,
    lambda: async <T>(region: string, method: LambdaMethod, path: string, body?: object) => {
      const host = lambdaHost(region);
      const text = body === undefined ? undefined : JSON.stringify(body);
      const res = await fetchSigned({
        method,
        url: `https://${host}${path}`,
        headers: {
          Host: host,
          ...(text !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(text !== undefined ? { body: text } : {}),
        service: "lambda",
        credentials: { ...creds, region },
      });
      const answer = await res.text();
      return (answer ? JSON.parse(answer) : null) as T;
    },
    ecr: <T>(region: string, action: string, body: object) =>
      jsonCall<T>(
        { ...creds, region },
        "ecr",
        `AmazonEC2ContainerRegistry_V20150921.${action}`,
        body as Record<string, unknown>,
      ),
    iam: <T>(action: string, params?: Record<string, string>) =>
      queryPostCall<T>(creds, "iam", action, "2010-05-08", params),
    sts: async <T>(action: string, params: Record<string, string>) =>
      (await signedForm(
        stsHost(creds.region),
        "sts",
        creds.region,
        new URLSearchParams({ Action: action, Version: "2011-06-15", ...params }).toString(),
      )) as T,
    ec2: <T>(region: string, action: string, params?: Record<string, string>) =>
      ec2Call<T>({ ...creds, region }, action, params),
    identity: () => getCallerIdentity(creds),
    simulate: (actions, resource) => simulateCallerActions(creds, actions, resource),
    download: async (url: string) => {
      // AWS's own presigned URLs go through the host transport like every other
      // AWS call (bastion routing); the build artifact is the host's own URL.
      const http = creds.http;
      if (http && new URL(url).hostname.endsWith(".amazonaws.com")) {
        const res = await http.request({
          url,
          method: "GET",
          headers: {},
          responseEncoding: "binary",
        });
        if (res.status < 200 || res.status >= 300) {
          throw new Error(`Downloading ${new URL(url).hostname} failed: ${res.status}`);
        }
        return res.rawBody ?? new TextEncoder().encode(res.body);
      }
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Downloading the artifact failed: ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

/** The alias every promoted version is served under, for clients that bypass the router. */
export const LIVE_ALIAS = "live";
/** The execution role every hosted function runs as: logs to CloudWatch, nothing else. */
export const EXEC_ROLE = "iw-hosting-lambda-exec";
const EXEC_POLICY = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole";
/** Marks the roles this plugin made, so teardown only removes its own. */
const ROLE_TAG = "infrawrench-hosting-role";
const INVOKE_POLICY = "invoke-hosted-functions";
const RELEASE_MARK = "release:";

/**
 * The Lambda Web Adapter's published layer: account 753240598075, version 30
 * for adapter 1.1.0, from the adapter's README
 * (https://github.com/awslabs/aws-lambda-web-adapter, read 2026-12-02).
 */
export const WEB_ADAPTER_LAYER_VERSION = 30;
export function webAdapterLayerArn(region: string, architecture: "x86_64" | "arm64"): string {
  const name = architecture === "arm64" ? "LambdaAdapterLayerArm64" : "LambdaAdapterLayerX86";
  return `arn:aws:lambda:${region}:753240598075:layer:${name}:${WEB_ADAPTER_LAYER_VERSION}`;
}

/**
 * Lambda function names are `[a-zA-Z0-9-_]{1,64}`. The host's deploy name
 * already fits; anything else is made to, deterministically, with a hash of
 * the whole name so two long names never meet.
 */
export async function lambdaFunctionName(name: string): Promise<string> {
  const clean = name.replace(/[^a-zA-Z0-9-_]/g, "-");
  if (clean.length <= 64 && clean === name) return clean;
  const hash = (await sha256Hex(new TextEncoder().encode(name))).slice(0, 8);
  return `${clean.slice(0, 55).replace(/-+$/, "")}-${hash}`;
}

/** ECR repository names are lowercase, with single separators. */
export function ecrRepositoryName(functionName: string): string {
  return functionName
    .toLowerCase()
    .replace(/_+/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
}

/** The router role, one per connection principal, so two IAM users never share a trust policy. */
export async function routerRoleName(principalArn: string): Promise<string> {
  return `iw-hosting-router-${(await sha256Hex(new TextEncoder().encode(principalArn))).slice(0, 12)}`;
}

const enc = encodeURIComponent;
const fnPath = (name: string) => `/2015-03-31/functions/${enc(name)}`;

const code = (err: unknown) => (err instanceof AwsRequestError ? err.code : undefined);
const isMissing = (err: unknown) =>
  ["ResourceNotFoundException", "NoSuchEntity", "RepositoryNotFoundException"].includes(
    code(err) ?? "",
  );

const pause = (calls: AwsDeployCalls, ms: number) =>
  calls.sleep ? calls.sleep(ms) : new Promise<void>((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------

type Need = { permission: string; label: string };

const need = (permission: string, label: string): Need => ({ permission, label });

/** Every action a hosted deploy takes, with what it is for. */
export const LAMBDA_DEPLOY_PERMISSIONS = {
  lambda: [
    need("lambda:CreateFunction", "Create the service's function"),
    need("lambda:GetFunction", "Find the function a deploy made"),
    need("lambda:GetFunctionConfiguration", "Wait for an update to finish"),
    need("lambda:UpdateFunctionCode", "Upload a release's code"),
    need("lambda:UpdateFunctionConfiguration", "Set memory, timeout and variables"),
    need("lambda:PublishVersion", "Publish one version per release"),
    need("lambda:ListVersionsByFunction", "Find a release's version again"),
    need("lambda:InvokeFunction", "Run the health check against a new version"),
    need("lambda:GetAlias", "Read the live alias"),
    need("lambda:CreateAlias", "Create the live alias"),
    need("lambda:UpdateAlias", "Point the live alias at a release"),
    need("lambda:DeleteFunction", "Prune old versions and tear down"),
    need("lambda:ListFunctions", "Find what hosting left behind"),
    need("lambda:ListTags", "Recognise hosting's functions"),
    need("lambda:TagResource", "Tag the function as hosting's"),
    need("lambda:GetLayerVersion", "Use AWS's Lambda Web Adapter layer"),
  ],
  iam: [
    need("iam:GetRole", "Find the roles hosting made"),
    need("iam:CreateRole", "Create the execution and router roles once"),
    need("iam:TagRole", "Tag those roles as hosting's"),
    need("iam:AttachRolePolicy", "Let functions write logs"),
    need("iam:PutRolePolicy", "Let the router invoke hosted functions"),
    need("iam:PassRole", "Give a function its execution role"),
    need("iam:ListRolePolicies", "Remove the roles on teardown"),
    need("iam:ListAttachedRolePolicies", "Remove the roles on teardown"),
    need("iam:DeleteRolePolicy", "Remove the roles on teardown"),
    need("iam:DetachRolePolicy", "Remove the roles on teardown"),
    need("iam:DeleteRole", "Remove the roles on teardown"),
    need("sts:AssumeRole", "Give the router short-lived invoke credentials"),
  ],
  ecr: [
    need("ecr:CreateRepository", "Create the service's image repository"),
    need("ecr:DescribeRepositories", "Find the repository"),
    need("ecr:ListTagsForResource", "Recognise hosting's repository"),
    need("ecr:TagResource", "Tag the repository as hosting's"),
    need("ecr:BatchCheckLayerAvailability", "Push only the layers it lacks"),
    need("ecr:InitiateLayerUpload", "Push the image"),
    need("ecr:UploadLayerPart", "Push the image"),
    need("ecr:CompleteLayerUpload", "Push the image"),
    need("ecr:PutImage", "Push the image"),
    need("ecr:BatchGetImage", "Let Lambda read the image"),
    need("ecr:GetDownloadUrlForLayer", "Let Lambda read the image"),
    need("ecr:SetRepositoryPolicy", "Let Lambda read the image"),
    need("ecr:GetRepositoryPolicy", "Let Lambda read the image"),
    need("ecr:BatchDeleteImage", "Remove a pruned release's image"),
    need("ecr:DeleteRepository", "Remove the repository on teardown"),
  ],
  regions: need("ec2:DescribeRegions", "List the regions the account has enabled"),
} as const;

const SIMULATE_PERMISSION = need(
  "iam:SimulatePrincipalPolicy",
  "Check the other permissions (Lambda and IAM writes have no dry run)",
);

/** The connection's enabled regions (opt-in ones only when opted in), or null when it may not list them. */
async function enabledRegions(calls: AwsDeployCalls): Promise<string[] | null> {
  try {
    const answer = await calls.ec2<{ regionInfo?: { item?: { regionName?: string }[] } }>(
      calls.homeRegion,
      "DescribeRegions",
    );
    const names = (answer.regionInfo?.item ?? []).flatMap((r) =>
      r.regionName ? [r.regionName] : [],
    );
    return names.length > 0 ? names : null;
  } catch (err) {
    if (classifyAwsFailure(err) === "refused") return null;
    throw err;
  }
}

/**
 * Whether this connection can deploy to Lambda in `region`, without side
 * effects: IAM's policy simulator for every action (scoped to a hosting-named
 * function, role and repository, as a least-privilege policy would be), the
 * enabled regions, and whether AWS publishes the adapter layer there.
 */
export async function lambdaPreflight(
  calls: AwsDeployCalls,
  target: string,
  region?: string,
): Promise<DeployPreflightResult> {
  if (target !== LAMBDA_TARGET) {
    return {
      ok: false,
      missing: [],
      problems: [`AWS has no deploy target "${target}"`],
      enabledRegions: [],
    };
  }
  const where = region ?? calls.homeRegion;
  const missing: Need[] = [];
  const problems: string[] = [];

  const regions = await enabledRegions(calls);
  if (regions === null) missing.push(LAMBDA_DEPLOY_PERMISSIONS.regions);
  else if (!regions.includes(where)) {
    problems.push(`The region ${where} is not enabled on this AWS account`);
  }

  const identity = await calls.identity();
  if (/:root$/.test(identity.arn)) {
    problems.push(
      "The connection uses the account's root user, which cannot assume the router's role; connect an IAM user instead",
    );
  }

  const groups: [readonly Need[], (account: string) => string][] = [
    [
      LAMBDA_DEPLOY_PERMISSIONS.lambda,
      (a) => `arn:aws:lambda:${where}:${a}:function:iw-hosting-preflight`,
    ],
    [LAMBDA_DEPLOY_PERMISSIONS.iam, (a) => `arn:aws:iam::${a}:role/iw-hosting-preflight`],
    [
      LAMBDA_DEPLOY_PERMISSIONS.ecr,
      (a) => `arn:aws:ecr:${where}:${a}:repository/iw-hosting-preflight`,
    ],
  ];
  for (const [needed, resource] of groups) {
    let verdicts: Map<string, boolean> | null;
    try {
      verdicts = await calls.simulate(
        needed.map((n) => n.permission),
        resource,
      );
    } catch (err) {
      problems.push(
        `AWS did not answer a permission check: ${err instanceof Error ? err.message : String(err)}`,
      );
      break;
    }
    if (verdicts === null) {
      missing.push(SIMULATE_PERMISSION);
      break;
    }
    for (const n of needed) if (verdicts.get(n.permission) !== true) missing.push(n);
  }

  // A read of AWS's public layer: answers whether it is published in the region.
  try {
    await calls.lambda(
      where,
      "GET",
      `/2018-10-31/layers?find=LayerVersion&Arn=${enc(webAdapterLayerArn(where, "x86_64"))}`,
    );
  } catch (err) {
    if (isMissing(err)) {
      problems.push(`AWS's Lambda Web Adapter is not published in ${where}; choose another region`);
    } else if (classifyAwsFailure(err) !== "refused") {
      throw err;
    } else if (!missing.some((m) => m.permission === "lambda:GetLayerVersion")) {
      missing.push(
        LAMBDA_DEPLOY_PERMISSIONS.lambda.find((m) => m.permission === "lambda:GetLayerVersion")!,
      );
    }
  }

  return {
    ok: missing.length === 0 && problems.length === 0,
    missing,
    problems,
    enabledRegions: regions ?? [],
  };
}

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

interface IamRole {
  Arn?: string;
  Tags?: { member?: { Key?: string; Value?: string }[] };
}

async function getRole(calls: AwsDeployCalls, name: string): Promise<IamRole | null> {
  try {
    const answer = await calls.iam<{ GetRoleResult?: { Role?: IamRole } }>("GetRole", {
      RoleName: name,
    });
    return answer.GetRoleResult?.Role ?? null;
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

const roleIsOurs = (role: IamRole) => (role.Tags?.member ?? []).some((t) => t.Key === ROLE_TAG);

async function createRole(
  calls: AwsDeployCalls,
  name: string,
  trust: object,
  kind: string,
): Promise<string> {
  try {
    const answer = await calls.iam<{ CreateRoleResult?: { Role?: IamRole } }>("CreateRole", {
      RoleName: name,
      AssumeRolePolicyDocument: JSON.stringify(trust),
      Description: `Infrawrench Hosting ${kind} role`,
      "Tags.member.1.Key": ROLE_TAG,
      "Tags.member.1.Value": kind,
    });
    const arn = answer.CreateRoleResult?.Role?.Arn;
    if (!arn) throw new Error(`IAM created ${name} without answering its ARN`);
    return arn;
  } catch (err) {
    if (code(err) !== "EntityAlreadyExists") throw err;
    const role = await getRole(calls, name);
    if (!role?.Arn) throw err;
    return role.Arn;
  }
}

/** The execution role hosted functions run as, made once per account. */
async function ensureExecRole(calls: AwsDeployCalls): Promise<{ arn: string; created: boolean }> {
  const existing = await getRole(calls, EXEC_ROLE);
  if (existing?.Arn) return { arn: existing.Arn, created: false };
  const arn = await createRole(
    calls,
    EXEC_ROLE,
    {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { Service: "lambda.amazonaws.com" },
          Action: "sts:AssumeRole",
        },
      ],
    },
    "execution",
  );
  await calls.iam("AttachRolePolicy", { RoleName: EXEC_ROLE, PolicyArn: EXEC_POLICY });
  return { arn, created: true };
}

/**
 * The IAM principal a trust policy names for the connection: the user, or for
 * an assumed-role session the role itself (with its path, which the session's
 * ARN leaves out).
 */
async function trustPrincipal(calls: AwsDeployCalls, callerArn: string): Promise<string> {
  if (/:root$/.test(callerArn)) {
    throw new Error(
      "The connection uses the account's root user, which cannot assume the router's role; connect an IAM user instead",
    );
  }
  const assumed = /^arn:aws[a-z-]*:sts::\d+:assumed-role\/([^/]+)\//.exec(callerArn);
  if (!assumed) return callerArn;
  const role = await getRole(calls, assumed[1]!);
  if (!role?.Arn) throw new Error(`The connection's role ${assumed[1]} could not be read`);
  return role.Arn;
}

/**
 * The router role: trusted by the connection's own principal, and allowed only
 * `lambda:InvokeFunction` on hosted functions (`function:iw-*`, any region).
 */
async function ensureRouterRole(calls: AwsDeployCalls): Promise<{ arn: string; created: boolean }> {
  const identity = await calls.identity();
  const principal = await trustPrincipal(calls, identity.arn);
  const name = await routerRoleName(principal);
  const existing = await getRole(calls, name);
  if (existing?.Arn) return { arn: existing.Arn, created: false };
  const arn = await createRole(
    calls,
    name,
    {
      Version: "2012-10-17",
      Statement: [{ Effect: "Allow", Principal: { AWS: principal }, Action: "sts:AssumeRole" }],
    },
    "router",
  );
  await calls.iam("PutRolePolicy", {
    RoleName: name,
    PolicyName: INVOKE_POLICY,
    PolicyDocument: JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Action: "lambda:InvokeFunction",
          Resource: `arn:aws:lambda:*:${identity.account}:function:iw-*`,
        },
      ],
    }),
  });
  return { arn, created: true };
}

/** Remove one of this plugin's roles with its policies. Nothing when it is gone or not ours. */
async function deleteRole(calls: AwsDeployCalls, name: string): Promise<void> {
  const role = await getRole(calls, name);
  if (!role || !roleIsOurs(role)) return;
  const inline = await calls.iam<{
    ListRolePoliciesResult?: { PolicyNames?: { member?: string[] } };
  }>("ListRolePolicies", { RoleName: name });
  for (const policy of inline.ListRolePoliciesResult?.PolicyNames?.member ?? []) {
    await calls.iam("DeleteRolePolicy", { RoleName: name, PolicyName: policy });
  }
  const attached = await calls.iam<{
    ListAttachedRolePoliciesResult?: { AttachedPolicies?: { member?: { PolicyArn?: string }[] } };
  }>("ListAttachedRolePolicies", { RoleName: name });
  for (const policy of attached.ListAttachedRolePoliciesResult?.AttachedPolicies?.member ?? []) {
    if (policy.PolicyArn) {
      await calls.iam("DetachRolePolicy", { RoleName: name, PolicyArn: policy.PolicyArn });
    }
  }
  try {
    await calls.iam("DeleteRole", { RoleName: name });
  } catch (err) {
    if (!isMissing(err)) throw err;
  }
}

// ---------------------------------------------------------------------------
// Functions and versions
// ---------------------------------------------------------------------------

interface FunctionConfiguration {
  FunctionName?: string;
  FunctionArn?: string;
  Version?: string;
  Description?: string;
  PackageType?: "Zip" | "Image";
  State?: string;
  StateReason?: string;
  LastUpdateStatus?: string;
  LastUpdateStatusReason?: string;
  CodeSha256?: string;
  RevisionId?: string;
  LastModified?: string;
}

async function getFunction(
  calls: AwsDeployCalls,
  region: string,
  name: string,
): Promise<{ Configuration?: FunctionConfiguration; Tags?: Record<string, string> } | null> {
  try {
    return await calls.lambda(region, "GET", fnPath(name));
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

async function listVersions(
  calls: AwsDeployCalls,
  region: string,
  name: string,
): Promise<FunctionConfiguration[]> {
  const versions: FunctionConfiguration[] = [];
  let marker: string | undefined;
  for (let page = 0; page < 100; page++) {
    const query = `MaxItems=50${marker ? `&Marker=${enc(marker)}` : ""}`;
    const answer = await calls.lambda<{ Versions?: FunctionConfiguration[]; NextMarker?: string }>(
      region,
      "GET",
      `${fnPath(name)}/versions?${query}`,
    );
    versions.push(...(answer?.Versions ?? []).filter((v) => v.Version !== "$LATEST"));
    marker = answer?.NextMarker;
    if (!marker) break;
  }
  return versions;
}

const releaseDescription = (releaseId: string) =>
  `Infrawrench Hosting ${RELEASE_MARK}${releaseId}`.slice(0, 256);
const releaseOf = (description: string | undefined) =>
  description?.includes(RELEASE_MARK) ? description.split(RELEASE_MARK)[1] : undefined;

/** Poll until `qualifier` (or the unpublished function) has settled; throw what it failed with. */
async function waitSettled(
  calls: AwsDeployCalls,
  region: string,
  name: string,
  qualifier?: string,
): Promise<FunctionConfiguration> {
  const path = `${fnPath(name)}/configuration${qualifier ? `?Qualifier=${enc(qualifier)}` : ""}`;
  // SnapStart initialises and snapshots on publish; ten minutes covers a slow init.
  for (let attempt = 0; attempt < 200; attempt++) {
    const config = await calls.lambda<FunctionConfiguration>(region, "GET", path);
    if (config.State === "Failed") {
      throw new Error(`Lambda could not start ${name}: ${config.StateReason ?? "no reason given"}`);
    }
    if (config.LastUpdateStatus === "Failed") {
      throw new Error(
        `Lambda could not update ${name}: ${config.LastUpdateStatusReason ?? "no reason given"}`,
      );
    }
    if (config.State !== "Pending" && config.LastUpdateStatus !== "InProgress") return config;
    await pause(calls, 3000);
  }
  throw new Error(`Lambda did not finish updating ${name} in time`);
}

/** Variables Lambda keeps for itself and refuses to set. https://docs.aws.amazon.com/lambda/latest/dg/configuration-envvars.html */
const RESERVED_VARIABLES = new Set([
  "_HANDLER",
  "_X_AMZN_TRACE_ID",
  "AWS_DEFAULT_REGION",
  "AWS_REGION",
  "AWS_EXECUTION_ENV",
  "AWS_LAMBDA_FUNCTION_NAME",
  "AWS_LAMBDA_FUNCTION_MEMORY_SIZE",
  "AWS_LAMBDA_FUNCTION_VERSION",
  "AWS_LAMBDA_INITIALIZATION_TYPE",
  "AWS_LAMBDA_LOG_GROUP_NAME",
  "AWS_LAMBDA_LOG_STREAM_NAME",
  "AWS_ACCESS_KEY",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_LAMBDA_RUNTIME_API",
  "LAMBDA_TASK_ROOT",
  "LAMBDA_RUNTIME_DIR",
]);

/**
 * The function's variables: the service's own plus the adapter's settings
 * (https://github.com/awslabs/aws-lambda-web-adapter, "Configurations"): the
 * app's port, the readiness check path, buffered invokes (the router uses
 * Invoke, not InvokeWithResponseStream) and, for zip packages, the exec
 * wrapper that hands the runtime to `run.sh`.
 */
export function functionVariables(spec: DeploySpec): Record<string, string> {
  const reserved = Object.keys(spec.env).filter((k) => RESERVED_VARIABLES.has(k));
  if (reserved.length > 0) {
    throw new Error(
      `Lambda sets ${reserved.join(", ")} itself; remove them from the service's variables`,
    );
  }
  const port = String(spec.port ?? 8080);
  const variables: Record<string, string> = {
    PORT: port,
    ...spec.env,
    AWS_LWA_PORT: port,
    AWS_LWA_READINESS_CHECK_PATH: spec.healthCheckPath ?? "/",
    AWS_LWA_INVOKE_MODE: "buffered",
    ...(spec.artifact.kind === "zip" ? { AWS_LAMBDA_EXEC_WRAPPER: "/opt/bootstrap" } : {}),
  };
  // Lambda's limit is 4 KB for all variables together.
  const size = Object.entries(variables).reduce((n, [k, v]) => n + k.length + v.length, 0);
  if (size > 4096) {
    throw new Error(
      `Lambda holds at most 4 KB of environment variables and this service has ${size} bytes; move large values to a secret store`,
    );
  }
  return variables;
}

/**
 * The managed runtime a zip runs on, from its start command: the adapter runs
 * any HTTP server, but the server's language has to be there. A native
 * binary (or a command we do not recognise) runs on the OS-only runtime.
 */
export function lambdaRuntime(start: string): string {
  const words = start
    .split(/[\s;&|]+/)
    .map((w) => w.split("/").pop() ?? w)
    .filter(Boolean);
  const has = (...names: string[]) => words.some((w) => names.includes(w));
  if (has("node", "npm", "npx", "next", "nuxt", "remix-serve")) return "nodejs24.x";
  if (has("python", "python3", "uvicorn", "gunicorn", "hypercorn", "daphne", "fastapi", "flask"))
    return "python3.14";
  if (has("java")) return "java25";
  if (has("dotnet")) return "dotnet10";
  if (has("ruby", "bundle", "rails", "puma", "rackup")) return "ruby4.0";
  return "provided.al2023";
}

/** SnapStart regions it is not offered in (https://docs.aws.amazon.com/lambda/latest/dg/snapstart.html). */
const NO_SNAPSTART_REGIONS = new Set(["ap-southeast-6", "ap-east-2"]);

/**
 * SnapStart for runtimes Lambda snapshots itself: Java 11+, Python 3.12+ and
 * .NET 8+. Node.js, Ruby and the OS-only runtime are not supported, and an
 * image needs its runtime to drive the snapshot itself, so those stay off.
 */
export function snapStartFor(runtime: string | null, region: string): boolean {
  if (!runtime || NO_SNAPSTART_REGIONS.has(region)) return false;
  return /^(java|python3\.(1[2-9])|dotnet)/.test(runtime);
}

const RUN_SCRIPT = "iw-run.sh";

/**
 * The zip as Lambda gets it, with its runtime and handler. The adapter's exec
 * wrapper runs `$LAMBDA_TASK_ROOT/$_HANDLER`, so the handler is a script: the
 * build's own `run.sh`, or one this adds that runs the service's start command.
 */
async function prepareZip(
  zip: Uint8Array,
  spec: DeploySpec,
): Promise<{ zip: Uint8Array; handler: string; runtime: string }> {
  const entries = readZipEntries(zip);
  if (spec.start) {
    const script = new TextEncoder().encode(`#!/bin/sh\nexec ${spec.start}\n`);
    return {
      zip: appendZipFile(zip, RUN_SCRIPT, script, 0o755),
      handler: RUN_SCRIPT,
      runtime: lambdaRuntime(spec.start),
    };
  }
  const run = entries.find((e) => e.name === "run.sh");
  if (!run) {
    throw new Error(
      "The service has no start command and its zip has no run.sh; set a start command for it",
    );
  }
  const text = new TextDecoder().decode(await readZipEntry(zip, run));
  return { zip, handler: "run.sh", runtime: lambdaRuntime(text) };
}

/** Lambda's limit for a zip uploaded through the API (larger ones need S3). */
const MAX_DIRECT_ZIP_BYTES = 50 * 1024 * 1024;

async function downloadArtifact(calls: AwsDeployCalls, spec: DeploySpec): Promise<Uint8Array> {
  const bytes = await calls.download(spec.artifact.url);
  if (bytes.length !== spec.artifact.sizeBytes) {
    throw new Error(
      `The artifact is ${bytes.length} bytes, not the ${spec.artifact.sizeBytes} the build recorded`,
    );
  }
  const digest = await sha256Hex(bytes);
  if (digest !== spec.artifact.sha256.replace(/^sha256:/, "").toLowerCase()) {
    throw new Error("The artifact does not match the build's SHA-256");
  }
  return bytes;
}

interface PreparedCode {
  packageType: "Zip" | "Image";
  code: Record<string, unknown>;
  architecture: "x86_64" | "arm64";
  runtime: string | null;
  handler: string | null;
  repository: string | null;
  imageTag: string | null;
}

/** ECR image tags: `[a-zA-Z0-9_.-]{1,128}`, not starting with `.` or `-`. */
const imageTagFor = (releaseId: string) =>
  `r-${releaseId.replace(/[^a-zA-Z0-9_.-]/g, "-")}`.slice(0, 128);

async function prepareCode(
  calls: AwsDeployCalls,
  spec: DeploySpec,
  functionName: string,
  account: string,
): Promise<PreparedCode> {
  const artifact = await downloadArtifact(calls, spec);
  if (spec.artifact.kind === "zip") {
    const { zip, handler, runtime } = await prepareZip(artifact, spec);
    if (zip.length > MAX_DIRECT_ZIP_BYTES) {
      throw new Error(
        "Lambda takes zips of at most 50 MB through its API; build the service as a container image instead",
      );
    }
    return {
      packageType: "Zip",
      code: { ZipFile: bytesToBase64(zip) },
      architecture: "x86_64",
      runtime,
      handler,
      repository: null,
      imageTag: null,
    };
  }
  if (spec.artifact.kind !== "container-image") {
    throw new Error(`Lambda does not run ${spec.artifact.kind} builds`);
  }
  const image = await readOciLayout(artifact);
  const repository = ecrRepositoryName(functionName);
  await ensureRepository(calls, spec.region, repository, spec.tags);
  const layer = await lambdaAdapterLayer(calls, spec.region, image.architecture);
  const pushed = await withLayer(image, layer, "infrawrench: AWS Lambda Web Adapter");
  const imageTag = imageTagFor(spec.releaseId);
  await pushImage(
    calls.ecr.bind(calls),
    spec.region,
    repository,
    pushed,
    image.manifestMediaType,
    imageTag,
  );
  return {
    packageType: "Image",
    code: {
      ImageUri: `${account}.dkr.ecr.${spec.region}.amazonaws.com/${repository}@${pushed.manifestDigest}`,
    },
    architecture: image.architecture,
    runtime: null,
    handler: null,
    repository,
    imageTag,
  };
}

/** The adapter's own layer zip, read through Lambda (GetLayerVersionByArn), as an image layer. */
async function lambdaAdapterLayer(
  calls: AwsDeployCalls,
  region: string,
  architecture: "x86_64" | "arm64",
) {
  const layer = await calls.lambda<{ Content?: { Location?: string } }>(
    region,
    "GET",
    `/2018-10-31/layers?find=LayerVersion&Arn=${enc(webAdapterLayerArn(region, architecture))}`,
  );
  const location = layer?.Content?.Location;
  if (!location) throw new Error("Lambda did not say where the Web Adapter layer is");
  return adapterLayer(await calls.download(location));
}

const ecrTags = (tags: Readonly<Record<string, string>>) =>
  Object.entries(tags).map(([Key, Value]) => ({ Key, Value }));

async function ensureRepository(
  calls: AwsDeployCalls,
  region: string,
  repositoryName: string,
  tags: Readonly<Record<string, string>>,
): Promise<void> {
  try {
    await calls.ecr(region, "CreateRepository", {
      repositoryName,
      imageTagMutability: "MUTABLE",
      tags: ecrTags(tags),
    });
  } catch (err) {
    if (code(err) !== "RepositoryAlreadyExistsException") throw err;
  }
}

/**
 * Lambda takes a moment to trust a role IAM just made, and answers
 * "cannot be assumed" until it does.
 */
async function withRoleRetry<T>(calls: AwsDeployCalls, fresh: boolean, run: () => Promise<T>) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      const assumable =
        code(err) === "InvalidParameterValueException" &&
        /cannot be assumed|role defined for the function/i.test(String(err));
      if (!fresh || !assumable || attempt >= 10) throw err;
      await pause(calls, 3000);
    }
  }
}

const versionHandle = (
  config: FunctionConfiguration,
  functionName: string,
  region: string,
  data: Record<string, string>,
): DeployedVersion => {
  const arn = (config.FunctionArn ?? "").replace(/:\d+$/, "");
  return {
    id: arn,
    version: config.Version ?? "",
    region,
    label: `lambda ${functionName}:${config.Version ?? "?"}`,
    data: { functionName, ...data },
  };
};

const dataOf = (
  prepared: Pick<PreparedCode, "packageType" | "repository" | "imageTag">,
  releaseId: string,
) => ({
  packageType: prepared.packageType,
  releaseId,
  ...(prepared.repository ? { repository: prepared.repository } : {}),
  ...(prepared.imageTag ? { imageTag: prepared.imageTag } : {}),
});

/** An API Gateway HTTP API (payload 2.0) GET, which the adapter turns into a plain request. */
function healthEvent(path: string): object {
  return {
    version: "2.0",
    routeKey: "$default",
    rawPath: path.split("?")[0],
    rawQueryString: path.includes("?") ? path.slice(path.indexOf("?") + 1) : "",
    headers: { host: "localhost", "user-agent": "infrawrench-hosting-health" },
    requestContext: {
      http: {
        method: "GET",
        path: path.split("?")[0],
        protocol: "HTTP/1.1",
        sourceIp: "127.0.0.1",
      },
      routeKey: "$default",
      stage: "$default",
    },
    isBase64Encoded: false,
  };
}

async function healthCheck(
  calls: AwsDeployCalls,
  region: string,
  name: string,
  version: string,
  path: string,
): Promise<void> {
  const answer = await calls.lambda<{ statusCode?: number; errorMessage?: string }>(
    region,
    "POST",
    `${fnPath(name)}/invocations?Qualifier=${enc(version)}`,
    healthEvent(path),
  );
  const status = answer?.statusCode;
  if (typeof status !== "number" || status < 200 || status >= 300) {
    throw new Error(
      `The new version did not pass its health check on ${path}: ${
        answer?.errorMessage ?? `status ${status ?? "unknown"}`
      }`,
    );
  }
}

/**
 * Deploy one release's build as a new published version, without serving it.
 * Idempotent: a version whose description names `spec.releaseId` is returned
 * as it is, with nothing written.
 */
export async function lambdaDeployVersion(
  calls: AwsDeployCalls,
  spec: DeploySpec,
): Promise<DeployedVersion> {
  if (spec.target !== LAMBDA_TARGET) throw new Error(`AWS has no deploy target "${spec.target}"`);
  if (!Number.isInteger(spec.memoryMb) || spec.memoryMb < 128 || spec.memoryMb > 10240) {
    throw new Error("Lambda functions have between 128 and 10240 MB of memory");
  }
  if (
    !Number.isInteger(spec.timeoutSeconds) ||
    spec.timeoutSeconds < 1 ||
    spec.timeoutSeconds > 1800
  ) {
    throw new Error("A Lambda function runs for at most 1800 seconds");
  }
  const name = await lambdaFunctionName(spec.name);
  const region = spec.region;
  const variables = functionVariables(spec);

  const existing = await getFunction(calls, region, name);
  if (existing) {
    if (existing.Tags?.[DEPLOY_TAG] === undefined) {
      throw new Error(
        `A Lambda function named ${name} already exists in ${region} and was not made by Infrawrench Hosting`,
      );
    }
    const done = (await listVersions(calls, region, name)).find(
      (v) => releaseOf(v.Description) === spec.releaseId,
    );
    if (done) {
      return versionHandle(done, name, region, {
        packageType: done.PackageType ?? existing.Configuration?.PackageType ?? "Zip",
        releaseId: spec.releaseId,
        ...(spec.artifact.kind === "container-image"
          ? { repository: ecrRepositoryName(name), imageTag: imageTagFor(spec.releaseId) }
          : {}),
      });
    }
  }

  const identity = await calls.identity();
  const exec = await ensureExecRole(calls);
  const prepared = await prepareCode(calls, spec, name, identity.account);
  const snapStart = snapStartFor(prepared.runtime, region);
  const configuration = {
    Role: exec.arn,
    MemorySize: spec.memoryMb,
    Timeout: spec.timeoutSeconds,
    Environment: { Variables: variables },
    Description: "Infrawrench Hosting",
    SnapStart: { ApplyOn: snapStart ? "PublishedVersions" : "None" },
    ...(prepared.packageType === "Zip"
      ? {
          Runtime: prepared.runtime,
          Handler: prepared.handler,
          Layers: [webAdapterLayerArn(region, prepared.architecture)],
        }
      : {}),
  };

  let codeSha: string | undefined;
  if (!existing) {
    const created = await withRoleRetry(calls, exec.created, () =>
      calls.lambda<FunctionConfiguration>(region, "POST", "/2015-03-31/functions", {
        FunctionName: name,
        PackageType: prepared.packageType,
        Code: prepared.code,
        Architectures: [prepared.architecture],
        Tags: spec.tags,
        Publish: false,
        ...configuration,
      }),
    );
    codeSha = created.CodeSha256;
  } else {
    if (
      existing.Configuration?.PackageType &&
      existing.Configuration.PackageType !== prepared.packageType
    ) {
      throw new Error(
        `${name} runs a ${existing.Configuration.PackageType === "Image" ? "container image" : "zip"}; Lambda cannot switch a function's package type, so tear the service down on this placement and deploy again`,
      );
    }
    await waitSettled(calls, region, name);
    const updated = await calls.lambda<FunctionConfiguration>(
      region,
      "PUT",
      `${fnPath(name)}/code`,
      {
        ...prepared.code,
        Architectures: [prepared.architecture],
      },
    );
    codeSha = updated.CodeSha256;
    await waitSettled(calls, region, name);
    await calls.lambda(region, "PUT", `${fnPath(name)}/configuration`, configuration);
    if (existing.Configuration?.FunctionArn) {
      await calls.lambda(
        region,
        "POST",
        `/2017-03-31/tags/${enc(existing.Configuration.FunctionArn)}`,
        {
          Tags: spec.tags,
        },
      );
    }
  }
  await waitSettled(calls, region, name);

  const published = await calls.lambda<FunctionConfiguration>(
    region,
    "POST",
    `${fnPath(name)}/versions`,
    {
      Description: releaseDescription(spec.releaseId),
      ...(codeSha ? { CodeSha256: codeSha } : {}),
    },
  );
  if (!published.Version) throw new Error(`Lambda published ${name} without a version number`);
  const ready = await waitSettled(calls, region, name, published.Version);
  if (spec.healthCheckPath)
    await healthCheck(calls, region, name, published.Version, spec.healthCheckPath);
  return versionHandle(
    { ...published, ...ready, Version: published.Version },
    name,
    region,
    dataOf(prepared, spec.releaseId),
  );
}

const functionNameOf = (version: DeployedVersion) =>
  version.data?.["functionName"] ?? version.id.split(":function:")[1]?.split(":")[0] ?? version.id;

export function lambdaInvokeDetails(version: DeployedVersion): DeployInvokeDetails {
  return {
    protocol: "aws-lambda",
    endpoint: `https://${lambdaHost(version.region)}`,
    region: version.region,
    resource: functionNameOf(version),
    qualifier: version.version,
  };
}

async function getAlias(
  calls: AwsDeployCalls,
  region: string,
  name: string,
): Promise<{
  FunctionVersion?: string;
  RoutingConfig?: { AdditionalVersionWeights?: Record<string, number> };
} | null> {
  try {
    return await calls.lambda(region, "GET", `${fnPath(name)}/aliases/${LIVE_ALIAS}`);
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

/** Point the `live` alias at `version`, creating it the first time. */
export async function lambdaPromote(
  calls: AwsDeployCalls,
  version: DeployedVersion,
): Promise<void> {
  const name = functionNameOf(version);
  const alias = await getAlias(calls, version.region, name);
  if (!alias) {
    await calls.lambda(version.region, "POST", `${fnPath(name)}/aliases`, {
      Name: LIVE_ALIAS,
      FunctionVersion: version.version,
      Description: "Infrawrench Hosting: the promoted release",
    });
    return;
  }
  if (alias.FunctionVersion === version.version && !alias.RoutingConfig?.AdditionalVersionWeights)
    return;
  await calls.lambda(version.region, "PUT", `${fnPath(name)}/aliases/${LIVE_ALIAS}`, {
    FunctionVersion: version.version,
    RoutingConfig: { AdditionalVersionWeights: {} },
  });
}

/**
 * Delete one version (and its image tag). Refuses the version the `live`
 * alias serves; succeeds when it is already gone.
 */
export async function lambdaPrune(calls: AwsDeployCalls, version: DeployedVersion): Promise<void> {
  const name = functionNameOf(version);
  const alias = await getAlias(calls, version.region, name);
  if (
    alias &&
    (alias.FunctionVersion === version.version ||
      Object.keys(alias.RoutingConfig?.AdditionalVersionWeights ?? {}).includes(version.version))
  ) {
    throw new Error(
      `${name}:${version.version} is what the live alias serves; promote another release first`,
    );
  }
  try {
    await calls.lambda(
      version.region,
      "DELETE",
      `${fnPath(name)}?Qualifier=${enc(version.version)}`,
    );
  } catch (err) {
    if (!isMissing(err)) throw err;
  }
  const repository = version.data?.["repository"];
  const imageTag = version.data?.["imageTag"];
  if (repository && imageTag) {
    try {
      await calls.ecr(version.region, "BatchDeleteImage", {
        repositoryName: repository,
        imageIds: [{ imageTag }],
      });
    } catch (err) {
      if (!isMissing(err)) throw err;
    }
  }
}

async function listHostedFunctions(
  calls: AwsDeployCalls,
  region: string,
  tagKey: string,
): Promise<{ config: FunctionConfiguration; tags: Record<string, string> }[]> {
  const found: { config: FunctionConfiguration; tags: Record<string, string> }[] = [];
  let marker: string | undefined;
  for (let page = 0; page < 100; page++) {
    const query = `MaxItems=50${marker ? `&Marker=${enc(marker)}` : ""}`;
    const answer = await calls.lambda<{ Functions?: FunctionConfiguration[]; NextMarker?: string }>(
      region,
      "GET",
      `/2015-03-31/functions/?${query}`,
    );
    // Every hosted function's name starts `iw-`; only those are worth a tag read.
    for (const config of answer?.Functions ?? []) {
      if (!config.FunctionName?.startsWith("iw-") || !config.FunctionArn) continue;
      const tags = await calls.lambda<{ Tags?: Record<string, string> }>(
        region,
        "GET",
        `/2017-03-31/tags/${enc(config.FunctionArn)}`,
      );
      if (tags?.Tags?.[tagKey] !== undefined) found.push({ config, tags: tags.Tags });
    }
    marker = answer?.NextMarker;
    if (!marker) break;
  }
  return found;
}

/** Every published version of every function carrying `tagKey`, in `regions`, for the reaper. */
export async function lambdaListTagged(
  calls: AwsDeployCalls,
  tagKey: string,
  regions: readonly string[],
): Promise<DeployTaggedVersion[]> {
  const out: DeployTaggedVersion[] = [];
  for (const region of regions) {
    let functions: Awaited<ReturnType<typeof listHostedFunctions>>;
    try {
      functions = await listHostedFunctions(calls, region, tagKey);
    } catch (err) {
      if (isRegionUnavailable(err)) continue;
      throw err;
    }
    for (const { config, tags } of functions) {
      const name = config.FunctionName!;
      for (const version of await listVersions(calls, region, name)) {
        const releaseId = releaseOf(version.Description);
        const image = config.PackageType === "Image";
        out.push({
          handle: versionHandle(version, name, region, {
            packageType: config.PackageType ?? "Zip",
            ...(releaseId ? { releaseId } : {}),
            ...(image && releaseId
              ? { repository: ecrRepositoryName(name), imageTag: imageTagFor(releaseId) }
              : {}),
          }),
          tags: { ...tags, ...(releaseId ? { [DEPLOY_RELEASE_TAG]: releaseId } : {}) },
          ...(version.LastModified ? { createdAt: version.LastModified } : {}),
        });
      }
    }
  }
  return out;
}

/**
 * Remove a service from `region`: the function with every version, its image
 * repository, and the execution and router roles once no hosted function is
 * left in any enabled region. Succeeds when it is all gone already.
 */
export async function lambdaTeardown(
  calls: AwsDeployCalls,
  target: string,
  region: string,
  deployName: string,
): Promise<void> {
  if (target !== LAMBDA_TARGET) throw new Error(`AWS has no deploy target "${target}"`);
  const name = await lambdaFunctionName(deployName);
  const existing = await getFunction(calls, region, name);
  if (existing) {
    if (existing.Tags?.[DEPLOY_TAG] === undefined) {
      throw new Error(
        `${name} in ${region} was not made by Infrawrench Hosting; it is left as it is`,
      );
    }
    try {
      await calls.lambda(region, "DELETE", fnPath(name));
    } catch (err) {
      if (!isMissing(err)) throw err;
    }
  }

  const repository = ecrRepositoryName(name);
  try {
    const repos = await calls.ecr<{ repositories?: { repositoryArn?: string }[] }>(
      region,
      "DescribeRepositories",
      { repositoryNames: [repository] },
    );
    const arn = repos.repositories?.[0]?.repositoryArn;
    const tags = arn
      ? await calls.ecr<{ tags?: { Key?: string }[] }>(region, "ListTagsForResource", {
          resourceArn: arn,
        })
      : { tags: [] };
    if ((tags.tags ?? []).some((t) => t.Key === DEPLOY_TAG)) {
      await calls.ecr(region, "DeleteRepository", { repositoryName: repository, force: true });
    }
  } catch (err) {
    if (!isMissing(err)) throw err;
  }

  const regions = (await enabledRegions(calls)) ?? [region];
  for (const r of regions) {
    try {
      if ((await listHostedFunctions(calls, r, DEPLOY_TAG)).length > 0) return;
    } catch (err) {
      if (!isRegionUnavailable(err)) throw err;
    }
  }
  const identity = await calls.identity();
  if (!/:root$/.test(identity.arn)) {
    await deleteRole(calls, await routerRoleName(await trustPrincipal(calls, identity.arn)));
  }
  await deleteRole(calls, EXEC_ROLE);
}

/** One function's invoke rights, as a session policy: what the router's credentials can do. */
export function invokeSessionPolicy(functionArn: string): string {
  return JSON.stringify({
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Action: "lambda:InvokeFunction",
        Resource: [functionArn, `${functionArn}:*`],
      },
    ],
  });
}

/**
 * Short-lived credentials that can invoke only `version`'s function: the
 * router role (made once per connection), assumed for one hour with a session
 * policy naming the function. One hour is also the most a chained role
 * session may last, should the connection itself be a role session.
 * https://docs.aws.amazon.com/STS/latest/APIReference/API_AssumeRole.html
 */
export async function lambdaRouterCredentials(
  calls: AwsDeployCalls,
  version: DeployedVersion,
): Promise<DeployRouterCredentials> {
  const role = await ensureRouterRole(calls);
  const functionArn = version.id.replace(/:\d+$/, "");
  const session = `iw-router-${functionNameOf(version)}`.slice(0, 64).replace(/[^\w+=,.@-]/g, "-");
  // IAM's trust in a role it just made takes a few seconds to reach STS.
  for (let attempt = 0; ; attempt++) {
    try {
      const answer = await calls.sts<{
        AssumeRoleResult?: {
          Credentials?: {
            AccessKeyId?: string;
            SecretAccessKey?: string;
            SessionToken?: string;
            Expiration?: string;
          };
        };
      }>("AssumeRole", {
        RoleArn: role.arn,
        RoleSessionName: session,
        DurationSeconds: "3600",
        Policy: invokeSessionPolicy(functionArn),
      });
      const c = answer.AssumeRoleResult?.Credentials;
      if (!c?.AccessKeyId || !c.SecretAccessKey || !c.Expiration) {
        throw new Error("STS answered AssumeRole without credentials");
      }
      return {
        accessKeyId: c.AccessKeyId,
        secretAccessKey: c.SecretAccessKey,
        sessionToken: c.SessionToken ?? null,
        expiresAt: new Date(c.Expiration).toISOString(),
      };
    } catch (err) {
      if (!role.created || code(err) !== "AccessDenied" || attempt >= 10) throw err;
      await pause(calls, 3000);
    }
  }
}
